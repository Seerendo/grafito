import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Sql } from "../../src/lib/db.ts";
import {
  addMembers,
  audienceOf,
  changeMessage,
  ChatError,
  createGroup,
  forgetPerson,
  listConversations,
  markRead,
  marksOf,
  KeyError,
  membersOf,
  noteMentions,
  openDirect,
  othersIn,
  peersOf,
  react,
  readLater,
  readMessages,
  removeMember,
  renameGroup,
  searchMessages,
  sendMessage,
  setAdmin,
  setMuted,
  sweepMessages,
  writeKeep,
} from "../../src/server/chat.ts";
import { readPosting, setPosting } from "../../src/server/chat-posting.ts";
import { answerBackup, askBackup, backupPage, backupState } from "../../src/server/chat-backup.ts";
import {
  createIdentity,
  keysOf,
  putKeys,
  resetIdentity,
  sealedMessages,
  vaultOf,
} from "../../src/server/chat-keys.ts";
import {
  dropFiles,
  fileOf,
  filesToSend,
  keepFile,
  mayUploadChat,
  newChatKey,
  sweepFiles,
} from "../../src/server/chat-files.ts";
import {
  clearNotices,
  listNotices,
  notice,
  readNotices,
  sweepNotices,
  targetOf,
  unreadNotices,
} from "../../src/server/notices.ts";
import { hangUp, membersAmong, openStream, tell } from "../../src/server/live-hub.ts";
import { peopleAllowed } from "../../src/server/people.ts";
import { moduleTables } from "./module-tables.ts";

const db = new PGlite({ extensions: { pg_trgm } });
const wrap = (on: Pick<PGlite, "query">): Sql => {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  return Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      ),
    {
      query,
      transaction: (run: (sql: Sql) => Promise<unknown>) =>
        db.transaction((tx) => run(wrap(tx as unknown as PGlite))),
    },
  ) as unknown as Sql;
};
const sql = wrap(db);
after(() => db.close());

await db.exec(`
  create table "user" (id text primary key, name text not null, "createdAt" timestamptz not null default now());
  create table app_admin (user_id text primary key references "user"(id), login_name text);
  create table app_user_role (user_id text primary key references "user"(id) on delete cascade, role_id text, login_name text, source text not null default 'local');
  create table app_permission (key text primary key, label text, description text, area text, sort int);
  create table app_role_permission (role_id text, permission_key text, primary key (role_id, permission_key));
  create table app_setting (key text primary key, value text);
  create table app_plugin (id text primary key, name text, description text, enabled boolean, built_in boolean);
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null references "user"(id) on delete cascade);
  create table workspace (org_id text primary key, owner_id text, share_id text);
  create table share_grant (share_id text, user_id text, access text, expires_at bigint);
  insert into "user" values ('root','Root'),('ana','Ana'),('luis','Luis'),('eva','Eva'),
    ('leo','Leo'),('sin','Sin Chat'),('ws','Cuenta interna');
  insert into app_admin values ('root','root');
  insert into app_user_role values ('ana','miembro','ana'),('luis','miembro','luis'),
    ('eva','miembro','eva'),('leo','miembro','leo'),('sin','lector','sin');
  insert into app_org values ('org','Dirección',null),('sub','Obras','org');
  insert into app_org_member values ('org','ana'),('sub','eva');
  insert into workspace values ('org','ws','share');
`);
for (const file of [
  "0076_chat",
  "0077_chat_attachments",
  "0078_chat_more",
  "0079_notices",
  "0080_chat_keys",
  "0081_chat_backup",
  "0087_chat_posting",
  "0133_people_key",
])
  await db.exec(await readFile(new URL(`../../migrations/${file}.sql`, import.meta.url), "utf8"));
await db.exec(await moduleTables());
await db.exec("insert into workspace values ('sub','ws')");

/** The keys whose bytes were asked to be deleted. */
const erased: string[] = [];
const erase = async (_sql: Sql, key: string) => void erased.push(key);
const who = (id: string) => ({ id, name: id });
const write = (author: string, conversation: string, text: string, id: string = randomUUID()) =>
  sendMessage(sql, who(author), conversation, { id, text });
const unread = async (user: string, id: string) => {
  const found = (await listConversations(sql, user)).find((item) => item.id === id)!;
  return found.last - found.read;
};
const refuses = (work: Promise<unknown>) => assert.rejects(work, ChatError);
const channel = async (user: string, name: string) =>
  (await listConversations(sql, user)).find((item) => item.kind === "space" && item.name === name)!;

test("entre dos personas hay una sola conversación, la empiece quien la empiece", async () => {
  const [a, b] = await Promise.all([
    openDirect(sql, who("ana"), "luis"),
    openDirect(sql, who("luis"), "ana"),
  ]);
  assert.equal(a, b);
  assert.equal((await listConversations(sql, "ana")).find((item) => item.id === a)?.name, "Luis");
  assert.equal((await listConversations(sql, "luis")).find((item) => item.id === a)?.name, "Ana");
  await refuses(openDirect(sql, who("ana"), "ana"));
  await refuses(openDirect(sql, who("ana"), "sin"));
  await refuses(openDirect(sql, who("ana"), "nadie"));
});

test("los mensajes se numeran, y uno enviado dos veces es el mismo", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  const same = randomUUID();
  const first = await write("ana", id, "  hola  ", same);
  const second = await write("ana", id, "hola", same);
  assert.equal(first.message.text, "hola");
  assert.equal(second.again, true);
  assert.equal(second.message.seq, first.message.seq);
  assert.equal(await unread("luis", id), 1);
  assert.equal(await unread("ana", id), 0);
  // El identificador de un mensaje de otra persona no da a leer nada.
  await refuses(write("luis", id, "x", same));
  await refuses(write("ana", id, "   "));
  await refuses(write("ana", id, "x".repeat(8001)));
});

test("nadie lee ni escribe donde no está, tampoco quien administra", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  for (const outsider of ["eva", "root"]) {
    await refuses(readMessages(sql, outsider, id, null));
    await refuses(write(outsider, id, "hola"));
    await refuses(membersOf(sql, outsider, id));
    assert.equal(await markRead(sql, outsider, id, 1), null);
    assert.ok(!(await listConversations(sql, outsider)).some((item) => item.id === id));
  }
  assert.equal(await channel("root", "Dirección"), undefined);
});

test("se lee por páginas, y leer no va hacia atrás ni más allá del final", async () => {
  const id = await openDirect(sql, who("ana"), "eva");
  for (let index = 1; index <= 120; index += 1) await write("ana", id, `n${index}`);
  const last = await readMessages(sql, "eva", id, null);
  assert.equal(last.messages.length, 50);
  assert.equal(last.messages.at(-1)?.text, "n120");
  assert.equal(last.more, true);
  const middle = await readMessages(sql, "eva", id, last.messages[0]!.seq);
  const first = await readMessages(sql, "eva", id, middle.messages[0]!.seq);
  assert.equal(first.messages.length, 20);
  assert.equal(first.more, false);
  assert.deepEqual((await marksOf(sql, "eva"))[id], { last: 120, read: 0, muted: false });
  assert.equal(await markRead(sql, "eva", id, 100), 100);
  assert.equal(await markRead(sql, "eva", id, 50), null);
  assert.equal(await markRead(sql, "eva", id, 9999), 120);
  assert.equal((await marksOf(sql, "eva"))[id], undefined);
  await setMuted(sql, "eva", id, true);
  assert.equal((await marksOf(sql, "eva"))[id]?.muted, true);
});

test("cada persona cambia y borra solo lo suyo", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  const { message } = await write("ana", id, "con erata");
  await refuses(changeMessage(sql, "luis", id, message.seq, "otra cosa", erase));
  const edited = (await changeMessage(sql, "ana", id, message.seq, "sin errata", erase)).message;
  assert.equal(edited.text, "sin errata");
  assert.ok(edited.editedAt);
  const gone = (await changeMessage(sql, "ana", id, message.seq, null, erase)).message;
  assert.deepEqual([gone.text, gone.deleted], ["", true]);
  await refuses(changeMessage(sql, "ana", id, message.seq, "de vuelta", erase));
});

test("un grupo: quien lo administra manda, y siempre queda alguien que lo haga", async () => {
  const { id } = await createGroup(sql, who("ana"), {
    name: " Obra  norte ",
    people: ["luis", "sin"],
  });
  const names = async () => (await membersOf(sql, "luis", id)).members.map((item) => item.id);
  assert.deepEqual(await names(), ["ana", "luis"]);
  assert.equal(
    (await listConversations(sql, "luis")).find((item) => item.id === id)?.name,
    "Obra norte",
  );
  await refuses(renameGroup(sql, who("luis"), id, "Mío"));
  await refuses(addMembers(sql, who("luis"), id, ["eva"]));
  await refuses(removeMember(sql, who("luis"), id, "ana"));
  await refuses(setAdmin(sql, who("ana"), id, "ana", false));

  await write("ana", id, "antes de Eva");
  await addMembers(sql, who("ana"), id, ["eva", "luis"]);
  // Lo de antes lo ve, pero no como sin leer: solo el aviso de que entró.
  assert.equal(await unread("eva", id), 1);
  assert.equal(
    (await readMessages(sql, "eva", id, null)).messages.at(-1)?.text,
    "ana añadió a Eva.",
  );

  await removeMember(sql, who("ana"), id, "eva");
  await refuses(readMessages(sql, "eva", id, null));
  await removeMember(sql, who("ana"), id, "ana");
  await refuses(readMessages(sql, "ana", id, null));
  assert.equal((await membersOf(sql, "luis", id)).members[0]?.admin, true);
  assert.equal(await removeMember(sql, who("luis"), id, "luis"), null);
  assert.equal(
    (await db.query("select 1 from chat_conversation where id = $1", [id])).rows.length,
    0,
  );
});

test("el canal de un espacio es de su organización y de las de debajo", async () => {
  const main = await channel("ana", "Dirección");
  assert.equal((await channel("eva", "Dirección")).id, main.id);
  assert.equal(await channel("luis", "Dirección"), undefined);
  assert.equal(await channel("ana", "Obras"), undefined);
  assert.ok(await channel("eva", "Obras"));
  await write("ana", main.id, "a todos");
  assert.equal(await unread("eva", main.id), 1);
  assert.deepEqual(await audienceOf(sql, main), { org: "org" });
  assert.deepEqual((await membersAmong(sql, "org", ["ana", "eva", "luis"])).sort(), ["ana", "eva"]);
  assert.equal((await membersOf(sql, "ana", main.id)).total, 2);
  await refuses(removeMember(sql, who("ana"), main.id, "ana"));

  // Quien llega después no tiene pendiente lo anterior; quien se va deja de verlo.
  await db.exec("insert into app_org_member values ('org','leo')");
  assert.equal(await unread("leo", main.id), 0);
  await write("ana", main.id, "hola, Leo");
  assert.equal(await unread("leo", main.id), 1);
  await db.exec("delete from app_org_member where user_id = 'leo'");
  await refuses(readMessages(sql, "leo", main.id, null));
});

test("solo se ofrece a quien puede usar el chat", async () => {
  assert.deepEqual(await peopleAllowed(sql, "chat.use", "", "ana"), ["eva", "leo", "luis", "root"]);
  assert.deepEqual(await peopleAllowed(sql, "chat.use", "sin", "ana"), []);
});

test("pasado el plazo los mensajes se borran y no cuentan como pendientes", async () => {
  const id = await openDirect(sql, who("luis"), "eva");
  for (const text of ["viejo", "viejo", "nuevo"]) await write("luis", id, text);
  await db.query(
    "update chat_message set created_at = 1000 where conversation_id = $1 and seq < 3",
    [id],
  );
  assert.equal(await sweepMessages(sql), 0);
  await writeKeep(sql, { days: 30, messages: 0 });
  assert.equal(await sweepMessages(sql), 2);
  assert.equal(await unread("eva", id), 1);
  assert.deepEqual(
    (await readMessages(sql, "eva", id, null)).messages.map((item) => item.text),
    ["nuevo"],
  );
  await writeKeep(sql, { days: 0, messages: 0 });
});

test("al borrar una cuenta, lo que escribió se queda con su nombre", async () => {
  const direct = await openDirect(sql, who("leo"), "luis");
  await write("leo", direct, "me voy");
  const { id: group } = await createGroup(sql, who("leo"), { name: "De Leo", people: ["luis"] });
  await forgetPerson(sql, "leo");
  await db.exec(`delete from "user" where id = 'leo'`);
  const found = (await listConversations(sql, "luis")).find((item) => item.id === direct)!;
  assert.deepEqual([found.name, found.peerId], ["Leo", null]);
  const last = (await readMessages(sql, "luis", direct, null)).messages.at(-1)!;
  assert.deepEqual([last.author, last.authorId], ["leo", null]);
  await refuses(write("luis", direct, "¿sigues ahí?"));
  assert.equal((await membersOf(sql, "luis", group)).members[0]?.admin, true);
});

test("cada navegador abierto oye lo suyo, y se cuelga al cerrar la sesión", async () => {
  const reader = (user: string) =>
    openStream(user, async () => ({ type: "hello", marks: {} }))
      .pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>)
      .getReader();
  const ana = reader("ana");
  const luis = reader("luis");
  const next = async (from: typeof ana) => (await from.read()).value ?? "(fin)";
  assert.match(await next(ana), /"hello"/);
  assert.match(await next(luis), /"hello"/);
  tell({ people: ["ana"] }, { type: "gone", conversationId: "uno" });
  tell({ people: ["ana", "luis"] }, { type: "gone", conversationId: "dos" });
  assert.match(await next(ana), /"uno"/);
  assert.match(await next(ana), /"dos"/);
  assert.match(await next(luis), /"dos"/);
  hangUp("ana");
  assert.equal(await next(ana), "(fin)");
  tell({ people: ["luis"] }, { type: "gone", conversationId: "tres" });
  assert.match(await next(luis), /"tres"/);
  await luis.cancel();
});

test("lo que llega antes del saludo se dice después, para que no lo deshaga", async () => {
  let greet!: () => void;
  const ready = new Promise<void>((resolve) => (greet = resolve));
  const reader = openStream("ana", async () => {
    await ready;
    return { type: "hello", marks: {} };
  })
    .pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>)
    .getReader();
  tell({ people: ["ana"] }, { type: "gone", conversationId: "pronto" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  greet();
  assert.match((await reader.read()).value ?? "", /"hello"/);
  assert.match((await reader.read()).value ?? "", /"pronto"/);
  await reader.cancel();
});

test("un archivo es de quien lo sube, se manda una vez y se va con su mensaje", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  const other = await openDirect(sql, who("ana"), "eva");
  const key = newChatKey("ana");
  assert.equal(await mayUploadChat(sql, "ana", key), true);
  assert.equal(await mayUploadChat(sql, "luis", key), false);
  const base = { conversationId: id, name: "plano.png", mime: "image/png", size: 10 };
  const file = await keepFile(sql, "ana", { ...base, key, width: 4, height: 3 });
  // Written down, its bytes are not changed any more.
  assert.equal(await mayUploadChat(sql, "ana", key), false);
  const message = randomUUID();
  const ask = (user: string, conversation: string, of = message) =>
    filesToSend(sql, user, conversation, of, [file]);
  assert.deepEqual(await ask("luis", id), []);
  assert.deepEqual(await ask("ana", other), []);
  // Neither its name nor its size are what the browser says.
  const lie = { ...file, name: "otro.exe", size: 1 };
  const files = await filesToSend(sql, "ana", id, message, [lie]);
  assert.deepEqual(files, [file]);
  assert.equal(await fileOf(sql, id, file.id), null);
  const send = () => sendMessage(sql, who("ana"), id, { id: message, text: "", files });
  const sent = await send();
  assert.deepEqual(sent.message.files, [file]);
  assert.equal((await fileOf(sql, id, file.id))?.key, key);
  assert.equal(await fileOf(sql, other, file.id), null);
  // Sent again after losing the answer: the same message; in another one, no.
  assert.equal((await ask("ana", id)).length, 1);
  assert.equal((await send()).again, true);
  assert.deepEqual(await ask("ana", id, randomUUID()), []);
  assert.deepEqual((await listConversations(sql, "luis"))[0]?.preview?.files, [file]);
  await dropFiles(sql, { id: file.id, userId: "ana" }, erase);
  assert.ok(await fileOf(sql, id, file.id), "un archivo mandado no se descarta");
  const { seq } = sent.message;
  const gone = await changeMessage(sql, "ana", id, seq, null, erase);
  assert.equal(gone.message.files, undefined);
  assert.deepEqual(erased.splice(0), [key]);
  assert.equal(await fileOf(sql, id, file.id), null);
});

test("sin texto ni nada más no hay mensaje, y al editar no se queda vacío", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  await refuses(write("ana", id, "  "));
  const plain = (await write("ana", id, "algo")).message;
  await refuses(changeMessage(sql, "ana", id, plain.seq, " ", erase));
  const items = [{ kind: "document" as const, ownerId: "ana", id: "doc" }];
  const { message } = await sendMessage(sql, who("ana"), id, {
    id: randomUUID(),
    text: "mira",
    items,
  });
  const edited = (await changeMessage(sql, "ana", id, message.seq, "", erase)).message;
  assert.deepEqual([edited.text, edited.items], ["", items]);
});

test("se barren los archivos sin mensaje: sin mandar, vencidos o de un grupo que ya no está", async () => {
  const day = 24 * 60 * 60 * 1000;
  const { id } = await createGroup(sql, who("ana"), { name: "Fotos", people: ["luis"] });
  const add = async (send: boolean) => {
    const key = newChatKey("ana");
    const file = await keepFile(sql, "ana", {
      conversationId: id,
      key,
      name: "a.txt",
      mime: "text/plain",
      size: 1,
      width: null,
      height: null,
    });
    if (send) await sendMessage(sql, who("ana"), id, { id: randomUUID(), text: "", files: [file] });
    return key;
  };
  const loose = await add(false);
  const sent = await add(true);
  assert.equal(await sweepFiles(sql, erase), 0);
  assert.equal(await sweepFiles(sql, erase, Date.now() + 2 * day), 1);
  assert.deepEqual(erased.splice(0), [loose]);
  await removeMember(sql, who("luis"), id, "luis");
  await removeMember(sql, who("ana"), id, "ana");
  assert.equal(await sweepFiles(sql, erase, Date.now() + 2 * day), 1);
  assert.deepEqual(erased.splice(0), [sent]);
});

test("una respuesta lleva lo que contesta como está ahora", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  const asked = (await write("ana", id, "¿a qué hora?")).message;
  const { message } = await sendMessage(sql, who("luis"), id, {
    id: randomUUID(),
    text: "a las diez",
    reply: asked.seq,
  });
  const quote = { seq: asked.seq, author: "ana", text: "¿a qué hora?", deleted: false };
  assert.deepEqual(message.reply, quote);
  const last = async () => (await readMessages(sql, "ana", id, null)).messages.at(-1)!;
  assert.deepEqual((await last()).reply, quote);
  // Deleted, what it said is not left in the answer.
  await changeMessage(sql, "ana", id, asked.seq, null, erase);
  assert.deepEqual((await last()).reply, { ...quote, text: "", deleted: true });
  const edited = await changeMessage(sql, "luis", id, message.seq, "a las once", erase);
  assert.equal(edited.message.reply?.seq, asked.seq);
});

test("las reacciones: una de cada por persona, dichas a cada cual como suyas o no", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  const { seq } = (await write("ana", id, "aprobado")).message;
  await react(sql, "luis", id, seq, "👍", true);
  await react(sql, "luis", id, seq, "👍", true);
  const { event } = await react(sql, "ana", id, seq, "👍", true);
  assert.deepEqual(event.reactions, [{ emoji: "👍", count: 2, names: ["Luis", "Ana"] }]);
  assert.deepEqual([event.who, event.emojis], ["ana", ["👍"]]);
  await react(sql, "ana", id, seq, "👍", false);
  const seen = async (user: string) =>
    (await readMessages(sql, user, id, null)).messages.at(-1)!.reactions;
  assert.deepEqual(await seen("luis"), [{ emoji: "👍", count: 1, mine: true, names: ["Luis"] }]);
  assert.equal((await seen("ana"))?.[0]?.mine, false);
  await refuses(react(sql, "eva", id, seq, "👍", true));
  await refuses(react(sql, "luis", id, seq, "x", true));
  await refuses(react(sql, "luis", id, seq, "👍👍", true));
  await changeMessage(sql, "ana", id, seq, null, erase);
  await react(sql, "luis", id, seq, "🎉", true);
  assert.equal(await seen("luis"), undefined);
});

test("se busca sin acentos ni mayúsculas, y solo donde se está", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  await write("ana", id, "La LICITACIÓN del 50% está lista");
  const find = async (user: string, text: string) =>
    (await searchMessages(sql, user, text)).map((hit) => [hit.name, hit.message.text]);
  const there = "La LICITACIÓN del 50% está lista";
  assert.deepEqual(await find("ana", "licitacion"), [["Luis", there]]);
  assert.deepEqual(await find("luis", "Está L"), [["Ana", there]]);
  assert.deepEqual(await find("ana", "50%"), [["Luis", there]]);
  assert.deepEqual(await find("ana", "del_50"), []);
  assert.deepEqual(await find("eva", "licitacion"), []);
  assert.deepEqual(await find("root", "licitacion"), []);
  assert.deepEqual(await find("ana", "li"), []);
  // One that is everywhere: the last fifty.
  for (let index = 0; index < 60; index += 1) await write("ana", id, `común ${index}`);
  const common = await find("luis", "comun");
  assert.deepEqual([common.length, common[0]![1]], [50, "común 59"]);
  // Of a long one, the piece that has the words.
  await write("ana", id, `${"relleno ".repeat(100)}la Póliza nueva`);
  assert.match((await find("luis", "poliza"))[0]![1]!, /^….{30,}la Póliza nueva$/);
});

test("desde un mensaje de hace tiempo se sigue hacia abajo hasta el último", async () => {
  const { id } = await createGroup(sql, who("ana"), { name: "Largo", people: ["luis"] });
  for (let index = 0; index < 60; index += 1) await write("ana", id, `n${index}`);
  const first = await readLater(sql, "luis", id, 5);
  assert.deepEqual([first.messages[0]?.seq, first.messages.length, first.later], [6, 50, true]);
  const rest = await readLater(sql, "luis", id, first.messages.at(-1)!.seq);
  assert.deepEqual([rest.messages.at(-1)?.seq, rest.later], [61, false]);
  await refuses(readLater(sql, "eva", id, 0));
});

test("quién escribe se dice a los demás de la conversación, no a un espacio entero", async () => {
  const id = await openDirect(sql, who("ana"), "luis");
  assert.deepEqual(await othersIn(sql, "ana", id), ["luis"]);
  assert.deepEqual(await othersIn(sql, "eva", id), []);
  const space = (await listConversations(sql, "ana")).find((item) => item.kind === "space")!;
  assert.deepEqual(await othersIn(sql, "ana", space.id), []);
  assert.ok((await peersOf(sql, "luis")).includes("ana"));
});

test("con un límite de mensajes, en cada conversación quedan los últimos", async () => {
  const { id: long } = await createGroup(sql, who("ana"), { name: "Límite", people: ["eva"] });
  const { id: short } = await createGroup(sql, who("ana"), { name: "Corto", people: ["eva"] });
  for (let index = 1; index <= 25; index += 1) await write("ana", long, `m${index}`);
  await write("ana", short, "uno");
  const asked = (await readMessages(sql, "eva", long, null)).messages.at(-1)!.seq;
  await sendMessage(sql, who("eva"), long, { id: randomUUID(), text: "último", reply: asked - 20 });
  await writeKeep(sql, { days: 0, messages: 10 });
  assert.ok((await sweepMessages(sql)) >= 17);
  const { messages, more } = await readMessages(sql, "eva", long, null);
  assert.equal(more, false);
  assert.equal(messages.length, 10);
  assert.deepEqual([messages[0]!.text, messages.at(-1)!.text], ["m17", "último"]);
  // What it answered is gone, and is no longer quoted.
  assert.equal(messages.at(-1)!.reply, undefined);
  assert.equal((await readMessages(sql, "eva", short, null)).messages.length, 2);
  assert.ok((await unread("eva", long)) <= 10);
  assert.equal(await sweepMessages(sql), 0);
  // One more pushes out the oldest.
  await write("ana", long, "otro");
  await sweepMessages(sql);
  assert.equal((await readMessages(sql, "eva", long, null)).messages[0]!.text, "m18");
  await writeKeep(sql, { days: 0, messages: 0 });
});

test("lo escrito en el canal desde que alguien entra en la organización está sin leer", async () => {
  await db.exec(`insert into "user" values ('nuevo','Nuevo')`);
  await db.exec(`insert into app_user_role values ('nuevo','miembro','nuevo')`);
  const { id } = await channel("ana", "Dirección");
  await write("ana", id, "antes");
  await db.exec(`insert into app_org_member values ('sub','nuevo')`);
  await write("ana", id, "después");
  assert.equal(await unread("nuevo", id), 1);
  assert.ok((await marksOf(sql, "nuevo"))[id]);
});

test("los avisos: a cada uno el suyo, nunca a quien lo hace, y se leen y se borran", async () => {
  await db.exec("delete from notice");
  const input = {
    kind: "comment" as const,
    actorId: "ana",
    actor: "Ana",
    title: "Acta",
    target: { href: "/forms/x" },
  };
  await notice(sql, { ...input, people: ["ana", "luis", "luis", "eva", "nadie"] });
  assert.equal(await unreadNotices(sql, "ana"), 0);
  assert.equal(await unreadNotices(sql, "luis"), 1);
  const [mine] = await listNotices(sql, "luis");
  assert.equal(mine!.read, false);
  assert.deepEqual(await targetOf(sql, "luis", mine!.id), { href: "/forms/x" });
  assert.equal(await targetOf(sql, "ana", mine!.id), null);
  await readNotices(sql, "luis");
  assert.equal(await unreadNotices(sql, "luis"), 0);
  assert.equal(await unreadNotices(sql, "eva"), 1);
  await clearNotices(sql, "luis");
  assert.deepEqual(await listNotices(sql, "luis"), []);
  // A group tells whoever is added; reading it reads the notice.
  const group = await createGroup(sql, who("ana"), { name: "Avisos", people: ["luis"] });
  await addMembers(sql, who("ana"), group.id, ["eva", "luis"]);
  assert.equal(await unreadNotices(sql, "luis"), 1);
  assert.equal(await unreadNotices(sql, "eva"), 2);
  await readNotices(sql, "eva", { conversationId: group.id });
  assert.equal(await unreadNotices(sql, "eva"), 1);
  await sweepNotices(sql, Date.now() + 91 * 86_400_000);
  assert.equal(await unreadNotices(sql, "eva"), 0);
  for (const user of ["eva", "luis", "ana"]) await removeMember(sql, who(user), group.id, user);
});

test("una mención llega solo a quien está en la conversación, y se puede cambiar", async () => {
  await db.exec("delete from notice");
  const group = await createGroup(sql, who("ana"), { name: "Menciones", people: ["luis", "eva"] });
  await db.exec("delete from notice");
  const say = (text: string, mentions: { id: string; name: string }[], id = group.id) =>
    sendMessage(sql, who("ana"), id, { id: randomUUID(), text, mentions });
  const { message, conversation } = await say("@Luis y @Leo", [
    { id: "luis", name: "otro" },
    { id: "leo", name: "Leo" },
  ]);
  assert.deepEqual(message.mentions, [{ id: "luis", name: "Luis" }]);
  await noteMentions(sql, who("ana"), conversation, message);
  assert.equal(await unreadNotices(sql, "luis"), 1);
  assert.equal(await unreadNotices(sql, "eva"), 0);

  const all = await say("@todos", [{ id: "*", name: "todos" }]);
  await noteMentions(sql, who("ana"), all.conversation, all.message);
  assert.equal(await unreadNotices(sql, "eva"), 1);
  assert.equal(await unreadNotices(sql, "ana"), 0);

  const change = (text: string, mentions: { id: string; name: string }[]) =>
    changeMessage(sql, "ana", group.id, message.seq, text, async () => {}, { mentions });
  assert.deepEqual((await change("@Eva", [{ id: "eva", name: "Eva" }])).message.mentions, [
    { id: "eva", name: "Eva" },
  ]);
  assert.equal((await change("nadie", [])).message.mentions, undefined);
  await refuses(change("", [{ id: "eva", name: "Eva" }]));

  const main = await channel("ana", "Dirección");
  const there = await say(
    "@Luis @todos",
    [
      { id: "luis", name: "Luis" },
      { id: "*", name: "todos" },
    ],
    main.id,
  );
  assert.equal(there.message.mentions, undefined);
  const found = await membersOf(sql, "ana", group.id, "lui");
  assert.deepEqual([found.members.map((one) => one.id), found.total], [["luis"], 3]);
});

test("cifrado: el servidor solo guarda lo cerrado y reparte las claves a quien toca", async () => {
  const group = await createGroup(sql, who("ana"), { name: "Cifrado", people: ["luis"] });
  const id = group.id;
  const state = (user: string) => keysOf(sql, user, id);
  const key = (user: string, epoch: number) => ({
    userId: user,
    publicKey: `pub${user}`,
    epoch,
    wrapped: `w${user}${epoch}`,
  });
  const closed = "A".repeat(80);
  const send = (epoch?: number, text = closed) =>
    sendMessage(sql, who("ana"), id, { id: randomUUID(), text, epoch });
  assert.ok(await createIdentity(sql, "ana", { publicKey: "pubana", backup: "b" }));
  assert.equal(await createIdentity(sql, "ana", { publicKey: "otra", backup: "b" }), false);
  assert.deepEqual((await state("ana")).waiting, ["Luis"]);
  await send(undefined, "sin cifrar todavía");
  await assert.rejects(send(1), KeyError);

  await createIdentity(sql, "luis", { publicKey: "publuis", backup: "b" });
  await createIdentity(sql, "eva", { publicKey: "pubeva", backup: "b" });
  // Eva no está: la clave cerrada para ella no se guarda.
  const reached = await putKeys(sql, "ana", id, {
    fresh: 1,
    keys: [key("ana", 1), key("luis", 1), key("eva", 1)],
  });
  assert.deepEqual(reached.sort(), ["ana", "luis"]);
  assert.deepEqual(await putKeys(sql, "luis", id, { fresh: 1, keys: [key("luis", 1)] }), []);
  await assert.rejects(send(undefined, "en claro"), KeyError);
  await refuses(send(1, "esto no está cerrado"));
  const { message } = await send(1);
  assert.equal(message.epoch, 1);
  assert.equal((await searchMessages(sql, "luis", "AAAA")).length, 0);
  assert.deepEqual(
    (await sealedMessages(sql, "luis", null, 10)).map((one) => one.id),
    [message.id],
  );
  assert.equal((await sealedMessages(sql, "eva", null, 10)).length, 0);

  // Quien entra lee lo de antes, y le da la clave quien la tiene.
  await addMembers(sql, who("ana"), id, ["eva"]);
  assert.deepEqual((await state("ana")).missing, [
    { userId: "eva", publicKey: "pubeva", epoch: 1 },
  ]);
  assert.deepEqual(await putKeys(sql, "eva", id, { fresh: null, keys: [key("eva", 1)] }), []);
  assert.deepEqual(await putKeys(sql, "luis", id, { fresh: null, keys: [key("eva", 1)] }), ["eva"]);

  // Al salir alguien hace falta otra, y la suya desaparece.
  await removeMember(sql, who("ana"), id, "eva");
  assert.equal((await vaultOf(sql, "eva")).keys.length, 0);
  assert.equal((await state("ana")).stale, true);
  await assert.rejects(send(1), KeyError);
  await putKeys(sql, "ana", id, { fresh: 2, keys: [key("ana", 2), key("luis", 2)] });
  await send(2);

  // Una clave nueva no recibe lo de antes, y los demás lo saben.
  const said = await resetIdentity(sql, who("luis"), { publicKey: "nueva", backup: "b" });
  assert.match(said[0]!.text, /luis cambió su clave de cifrado/);
  assert.deepEqual((await state("ana")).missing, []);
  assert.deepEqual(
    await putKeys(sql, "ana", id, {
      fresh: null,
      keys: [{ ...key("luis", 2), publicKey: "nueva" }],
    }),
    [],
  );
  assert.deepEqual(
    await putKeys(sql, "ana", id, { fresh: 3, keys: [key("ana", 3), key("luis", 3)] }),
    ["ana"],
  );
  assert.deepEqual((await state("ana")).missing, [
    { userId: "luis", publicKey: "nueva", epoch: 3 },
  ]);

  // Una copia que dice quién la dio no se cambia sin motivo; una de las de antes, sí.
  const signed = { ...key("ana", 4), wrapped: "w".repeat(256) };
  assert.deepEqual(await putKeys(sql, "ana", id, { fresh: 4, keys: [signed] }), ["ana"]);
  assert.deepEqual(await putKeys(sql, "ana", id, { fresh: 5, keys: [key("ana", 5)] }), []);

  // El canal de una organización no se cifra.
  const main = await channel("ana", "Dirección");
  await refuses(putKeys(sql, "ana", main.id, { fresh: 1, keys: [key("ana", 1)] }));
  await refuses(
    sendMessage(sql, who("ana"), main.id, { id: randomUUID(), text: closed, epoch: 1 }),
  );
});

test("una copia: de lo directo cualquiera; de un grupo o un canal, con permiso de quien lo lleva", async () => {
  await db.exec("delete from notice");
  const direct = await openDirect(sql, who("ana"), "luis");
  assert.equal((await backupState(sql, "luis", direct)).may, true);
  const group = await createGroup(sql, who("ana"), { name: "Copias", people: ["luis"] });
  await db.exec("delete from notice");
  assert.equal((await backupState(sql, "ana", group.id)).may, true);
  await refuses(backupPage(sql, "luis", group.id, 0));
  await askBackup(sql, who("luis"), group.id);
  await askBackup(sql, who("luis"), group.id);
  assert.equal(await unreadNotices(sql, "ana"), 1);
  assert.deepEqual(
    (await backupState(sql, "ana", group.id)).requests.map((one) => one.userId),
    ["luis"],
  );
  assert.equal((await backupState(sql, "luis", group.id)).asked, true);
  await refuses(answerBackup(sql, who("luis"), group.id, "luis", true));
  await answerBackup(sql, who("ana"), group.id, "luis", true);
  assert.equal(await unreadNotices(sql, "luis"), 1);
  assert.equal((await backupPage(sql, "luis", group.id, 0)).messages.length, 1);
  await db.exec("update chat_backup_request set until = 1");
  await refuses(backupPage(sql, "luis", group.id, 0));

  const main = await channel("eva", "Dirección");
  await askBackup(sql, who("eva"), main.id);
  assert.equal(await unreadNotices(sql, "root"), 1, "sin nadie que lo lleve, la administración");
  await db.exec("insert into share_grant values ('share','ana','admin',null)");
  assert.equal((await backupState(sql, "ana", main.id)).runs, true);
  await answerBackup(sql, who("ana"), main.id, "eva", false);
  await refuses(backupPage(sql, "eva", main.id, 0));
});

test("quien administra el espacio dice quién escribe en su canal", async () => {
  await sql`delete from share_grant`;
  const { id } = await channel("ana", "Dirección");
  const place = { conversationId: id };
  const file = { id: randomUUID(), name: "a.txt", size: 1, mime: "text/plain" } as never;
  await refuses(readPosting(sql, "ana", place));
  await refuses(setPosting(sql, who("ana"), place, null, "read"));

  // Un administrador del sistema, aunque no esté en el canal.
  await setPosting(sql, who("root"), { orgId: "org" }, null, "read");
  const said = (await write("eva", id, "hola").catch((error: Error) => error)) as Error;
  assert.equal(said.message, "En este canal solo puedes leer.");
  await refuses(write("ana", id, "hola"));
  const seen = (await listConversations(sql, "eva")).find((item) => item.id === id)!;
  assert.deepEqual([seen.posting, seen.runs], ["read", false]);

  // A una persona se le da aparte; adjuntar es otro permiso.
  await setPosting(sql, who("root"), place, "eva", "write");
  const { message } = await write("eva", id, "ahora sí");
  await refuses(sendMessage(sql, who("eva"), id, { id: randomUUID(), text: "", files: [file] }));
  await react(sql, "eva", id, message.seq, "👍", true);
  await refuses(react(sql, "ana", id, message.seq, "👍", true));

  // Con el permiso retirado puede borrar lo suyo, no cambiarlo.
  await setPosting(sql, who("root"), place, "eva", null);
  await refuses(changeMessage(sql, "eva", id, message.seq, "otra cosa", erase));
  await changeMessage(sql, "eva", id, message.seq, null, erase);

  // Quien administra el espacio lo gestiona, y siempre escribe.
  await sql`insert into share_grant values ('share', 'ana', 'admin', null)`;
  await write("ana", id, "aviso");
  const state = await readPosting(sql, "ana", place);
  assert.equal(state.everybody, "read");
  assert.deepEqual(
    state.people
      .filter((person) => person.id !== "nuevo")
      .map((person) => [person.id, person.admin, person.own]),
    [
      ["ana", true, null],
      ["eva", false, null],
    ],
  );
  await refuses(setPosting(sql, who("ana"), place, "leo", "all"));
  await setPosting(sql, who("ana"), place, null, "all");
  await write("eva", id, "de vuelta");
  await sql`delete from share_grant where user_id = 'ana'`;
});
