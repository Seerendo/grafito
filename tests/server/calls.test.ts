import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Sql } from "../../src/lib/db.ts";
import type { CallEvent } from "../../src/domain/calls.ts";
import { createGroup, openDirect, readMessages } from "../../src/server/chat.ts";
import { openStream } from "../../src/server/live-hub.ts";
import {
  answerDoor,
  CallError,
  callOf,
  createCall,
  declineCall,
  endCall,
  enterCall,
  heardFromLivekit,
  inviteTo,
  leaveCall,
  leaveEverything,
  listCalls,
  putOut,
  raiseHand,
  readCall,
  readLimits,
  ringingFor,
  saneLimits,
  setRole,
  silence,
  tendCalls,
  writeInCall,
  writeLimits,
} from "../../src/server/calls.ts";
import {
  LEAST_ROOM,
  recordingFor,
  startRecording,
  stopRecording,
  takeBeat,
  takeEnd,
  takePart,
  tendRecordings,
  untilGap,
  type Recorder,
  type Vault,
} from "../../src/server/call-recordings.ts";
import { ensureCallKeys, passFor, passForRecorder, readHook } from "../../src/server/livekit.ts";
import { listNotices } from "../../src/server/notices.ts";
import { readBlob } from "../../src/server/blobs.ts";
import { moduleTables } from "./module-tables.ts";

const keys = mkdtempSync(join(tmpdir(), "grafito-calls-"));
process.env.GRAFITO_CALLS_DIR = keys;
process.env.CALLS_URL = "http://livekit.invalid";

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
after(async () => {
  await db.close();
  rmSync(keys, { recursive: true, force: true });
});

const PEOPLE = ["ana", "luis", "eva", "leo", "p1", "p2", "p3"];
await db.exec(`
  create table "user" (id text primary key, name text not null, "createdAt" timestamptz not null default now());
  create table app_admin (user_id text primary key references "user"(id), login_name text);
  create table app_user_role (user_id text primary key references "user"(id) on delete cascade, role_id text, login_name text, source text not null default 'local');
  create table app_permission (key text primary key, label text, description text, area text, sort int);
  create table app_role_permission (role_id text, permission_key text, primary key (role_id, permission_key));
  create table app_setting (key text primary key, value text);
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null references "user"(id) on delete cascade);
  create table federation_guest (user_id text primary key, instance_id text not null);
  create table app_plugin (id text primary key, name text, description text, enabled boolean, built_in boolean);
  create table app_lease (user_id text primary key, expires_at timestamptz not null);
  create table vault_doc (file_key text);
  create table vault_doc_version (file_key text);
  create table mail_attachment (storage_key text);
  create table api_token (id text);
  create table file_blob (key text primary key, data bytea not null default ''::bytea,
    created_at timestamptz not null default now());
  create table call_plan (call_id text);
  create table workspace (org_id text primary key, owner_id text, share_id text);
  create table share_grant (share_id text, user_id text, access text, expires_at bigint);
  insert into "user" values ${[...PEOPLE, "sin", "ws"].map((id) => `('${id}','${id}')`).join(",")};
  insert into app_user_role values ${PEOPLE.map((id) => `('${id}','miembro','${id}')`).join(",")}, ('sin','lector','sin');
  insert into app_lease select id, now() + interval '1 day' from "user";
  insert into app_org values ('org','Dirección',null);
  insert into app_org_member values ('org','ana'),('org','leo');
  insert into workspace values ('org','ws','share');
`);
for (const file of [
  "0060_access_and_deletions",
  "0061_file_encryption",
  "0076_chat",
  "0077_chat_attachments",
  "0078_chat_more",
  "0079_notices",
  "0080_chat_keys",
  "0081_chat_backup",
  "0083_calls",
  "0087_chat_posting",
])
  await db
    .exec(await readFile(new URL(`../../migrations/${file}.sql`, import.meta.url), "utf8"))
    .catch((error: Error) => {
      throw new Error(`${file}: ${error.message}`);
    });
await db.exec(await moduleTables());

const who = (id: string) => ({ id, name: id });
const refuses = (work: Promise<unknown>, said?: RegExp) =>
  assert.rejects(
    work,
    (error) => error instanceof CallError && (!said || said.test(error.message)),
  );

/** LiveKit, as far as the calls know. */
const rooms = new Map<string, Map<string, string>>();
const asked: string[] = [];
const media = {
  open: async (room: string) => void (rooms.has(room) || rooms.set(room, new Map())),
  close: async (room: string) => void rooms.delete(room),
  rooms: async () => new Set(rooms.keys()),
  inside: async (room: string) =>
    [...(rooms.get(room) ?? [])].map(([identity, sid]) => ({ identity, sid })),
  remove: async (room: string, identity: string) => {
    asked.push(`remove ${identity}`);
    rooms.get(room)?.delete(identity);
  },
  mute: async (_room: string, identity: string) => void asked.push(`mute ${identity}`),
};

async function connect(call: string, id: string, sid: string = randomUUID()): Promise<string> {
  rooms.get(call)!.set(id, sid);
  await heardFromLivekit(sql, {
    event: "participant_joined",
    room: { name: call },
    participant: { identity: id, sid },
  });
  return sid;
}
const enter = async (call: string, id: string) => {
  const entered = await enterCall(sql, who(id), call, media);
  if (entered.in) await connect(call, id);
  return entered.in;
};
const start = async (host = "ana", input: Parameters<typeof createCall>[2] = {}) => {
  const { id } = await createCall(sql, who(host), input);
  await enter(id, host);
  return id;
};
const stateOf = async (call: string, user: string) =>
  (
    await sql<{ state: string }>`
      select state from call_person where call_id = ${call} and user_id = ${user}
    `
  )[0]?.state;

/** What a person's browser hears of calls. */
async function hear(user: string) {
  const heard: CallEvent[] = [];
  const reader = openStream(user, async () => ({ type: "hello", marks: {} }), {
    chat: false,
  }).getReader();
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const line of decoder.decode(value).split("\n\n"))
        if (line.startsWith("data: ")) {
          const event = JSON.parse(line.slice(6)) as { type: string; call: CallEvent };
          if (event.type === "call") heard.push(event.call);
        }
    }
  })();
  await new Promise((resolve) => setTimeout(resolve, 20));
  return {
    heard,
    of: async (what: CallEvent["do"]) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return heard.filter((event) => event.do === what);
    },
    stop: () => reader.cancel(),
  };
}

test("la llamada suena a quien se invita, aunque no tenga el chat, y se entra con un pase", async () => {
  const luis = await hear("luis");
  const call = await start("ana", { name: " Obra  norte ", people: ["luis", "sin", "ana"] });
  const [ring] = await luis.of("ring");
  assert.deepEqual(ring, {
    do: "ring",
    call: { id: call, name: "Obra norte", conversationId: null },
    from: "ana",
  });
  assert.equal(await stateOf(call, "sin"), undefined, "sin permiso no se le llama");
  assert.equal((await listCalls(sql, "luis"))[0]?.ringing?.from, "ana");
  assert.equal(await enter(call, "luis"), true);
  assert.equal((await luis.of("quiet")).length, 1);
  const seen = await readCall(sql, "luis", call);
  assert.deepEqual(
    seen.people.map((person) => [person.id, person.role, person.state]),
    [
      ["ana", "host", "in"],
      ["luis", "member", "in"],
    ],
  );
  assert.equal((await listCalls(sql, "luis"))[0]?.people, 2);
  await luis.stop();
  await endCall(sql, "ana", call, media);
});

test("los de dentro saben quién entra y quién se va, una vez", async () => {
  const call = await start("ana", { people: ["luis"] });
  const ana = await hear("ana");
  await enterCall(sql, who("luis"), call, media);
  const sid = await connect(call, "luis");
  await connect(call, "luis", sid);
  const heard = async () =>
    (await ana.of("person")).map((event) => (event.do === "person" ? event.person.state : ""));
  assert.deepEqual(await heard(), ["in"]);
  await leaveCall(sql, "luis", call, media);
  assert.equal((await heard()).at(-1), "out");
  await ana.stop();
  await endCall(sql, "ana", call, media);
});

test("con el enlace se pide entrar, y solo quien dirige lo decide", async () => {
  const call = await start();
  await inviteTo(sql, who("ana"), call, ["luis"]);
  await enter(call, "luis");
  const [ana, eva, luis] = [await hear("ana"), await hear("eva"), await hear("luis")];
  assert.equal(await enter(call, "eva"), false);
  assert.equal((await ana.of("person")).length, 1);
  assert.equal((await luis.of("person")).length, 0, "quien no dirige no lo sabe");
  assert.equal((await readCall(sql, "luis", call)).people.length, 2);
  await refuses(readCall(sql, "eva", call), /No estás/);
  await refuses(writeInCall(sql, who("eva"), call, "hola"), /No estás/);
  await refuses(answerDoor(sql, "luis", call, "eva", true), /dirige/);
  await refuses(answerDoor(sql, "eva", call, "eva", true));
  await answerDoor(sql, "ana", call, "eva", false);
  assert.deepEqual((await eva.of("answer")).at(-1), {
    do: "answer",
    callId: call,
    admitted: false,
  });
  assert.equal(await enter(call, "eva"), false, "rechazada, vuelve a pedirlo");
  await answerDoor(sql, "ana", call, "eva", true);
  assert.equal(await enter(call, "eva"), true);
  for (const listener of [ana, eva, luis]) await listener.stop();
  await endCall(sql, "ana", call, media);
});

test("quien está en la conversación entra sin pedirlo, y hay una llamada por conversación", async () => {
  const group = await createGroup(sql, who("ana"), { name: "Equipo", people: ["luis", "eva"] });
  const call = await start("ana", { conversationId: group.id });
  assert.deepEqual(await createCall(sql, who("luis"), { conversationId: group.id }), {
    id: call,
    started: false,
  });
  assert.equal((await callOf(sql, "eva", group.id))?.name, "Equipo");
  await assert.rejects(callOf(sql, "leo", group.id));
  await assert.rejects(createCall(sql, who("leo"), { conversationId: group.id }));
  // A Eva no le sonó antes de estar en el grupo: su fila se quita, y aun así entra.
  await sql`delete from call_person where call_id = ${call} and user_id = 'eva'`;
  assert.equal(await enter(call, "eva"), true);
  assert.equal(await enter(call, "leo"), false);
  await declineCall(sql, "luis", call);
  assert.equal(await stateOf(call, "luis"), "declined");
  assert.equal(await enter(call, "luis"), true, "rechazar la llamada no impide entrar luego");
  await endCall(sql, "ana", call, media);
  assert.equal(await callOf(sql, "ana", group.id), null);
  const { messages } = await readMessages(sql, "ana", group.id, null);
  assert.deepEqual(
    messages.slice(-2).map((message) => [message.kind, message.text]),
    [
      ["system", "Videollamada iniciada."],
      ["system", "Videollamada terminada."],
    ],
  );
});

test("en el canal de un espacio de trabajo no suena, solo se dice", async () => {
  const space = await sql<{ id: string }>`select id from chat_conversation where kind = 'space'`;
  const leo = await hear("leo");
  const call = await start("ana", { conversationId: space[0]!.id });
  assert.equal((await leo.of("ring")).length, 0);
  assert.equal((await callOf(sql, "leo", space[0]!.id))?.id, call);
  assert.equal(await enter(call, "leo"), true);
  await leo.stop();
  await endCall(sql, "ana", call, media);
});

test("quien dirige silencia, saca y nombra; a quien la inició nadie lo saca", async () => {
  const direct = await openDirect(sql, who("ana"), "luis");
  const call = await start("ana", { conversationId: direct });
  await enter(call, "luis");
  await refuses(silence(sql, "luis", call, "ana", media));
  await refuses(putOut(sql, "luis", call, "ana", media));
  await setRole(sql, "ana", call, "luis", "cohost");
  asked.length = 0;
  await silence(sql, "luis", call, "ana", media);
  assert.deepEqual(asked, ["mute ana"]);
  await refuses(putOut(sql, "luis", call, "ana", media), /no se puede sacar/);
  await setRole(sql, "luis", call, "ana", "member");
  assert.equal((await readCall(sql, "ana", call)).me, "host");
  await putOut(sql, "ana", call, "luis", media);
  assert.equal(await enter(call, "luis"), false, "sacado, tiene que pedir entrar otra vez");
  await endCall(sql, "ana", call, media);
});

test("la mano la levanta cada uno y la baja también quien dirige", async () => {
  const call = await start("ana", { people: ["luis", "eva"] });
  await enter(call, "luis");
  await enter(call, "eva");
  await raiseHand(sql, "luis", call, "luis", true);
  await refuses(raiseHand(sql, "eva", call, "luis", false));
  await raiseHand(sql, "ana", call, "eva", true);
  const hands = async () =>
    (await readCall(sql, "ana", call)).people.filter((item) => item.hand).map((item) => item.id);
  assert.deepEqual(await hands(), ["luis"]);
  await raiseHand(sql, "ana", call, "luis", false);
  assert.deepEqual(await hands(), []);
  await endCall(sql, "ana", call, media);
});

test("el chat de la llamada lo ve quien entra tarde, y se borra al terminar", async () => {
  const call = await start("ana", { people: ["luis"] });
  await writeInCall(sql, who("ana"), call, "  el enlace \0 ");
  await enter(call, "luis");
  assert.deepEqual(
    (await readCall(sql, "luis", call)).messages.map((message) => message.text),
    ["el enlace"],
  );
  await refuses(writeInCall(sql, who("ana"), call, "   "));
  await endCall(sql, "ana", call, media);
  assert.equal((await sql`select 1 from call_message where call_id = ${call}`).length, 0);
  await refuses(enterCall(sql, who("luis"), call, media), /terminó/);
});

test("los límites se cumplen también con varios a la vez", async () => {
  await writeLimits(sql, { calls: 2, people: 3, total: 4, recordings: 2, mbps: 100 });
  const first = await start("ana", { people: PEOPLE });
  const results = await Promise.allSettled(
    ["p1", "p2", "p3", "luis"].map((id) => enterCall(sql, who(id), first, media)),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
  const second = await start("eva", { people: ["leo"] });
  await refuses(enterCall(sql, who("leo"), second, media), /demasiadas personas/);
  await refuses(createCall(sql, who("luis"), {}), /demasiadas videollamadas/);
  // Quien ya está dentro vuelve a entrar aunque esté llena.
  assert.equal(await enter(first, "ana"), true);
  await endCall(sql, "ana", first, media);
  assert.equal(await enter(second, "leo"), true);
  await endCall(sql, "eva", second, media);
  assert.deepEqual(saneLimits({ calls: -3, people: 5000, total: "x", recordings: 0 }), {
    calls: 20,
    people: 100,
    total: 150,
    recordings: 0,
    mbps: 100,
  });
  await sql`delete from app_setting where key = 'call_limits'`;
  assert.equal((await readLimits(sql)).people, 100);
});

test("lo que suena para quien escucha desde su instancia, y hasta cuándo", async () => {
  const call = await start("ana", { name: "Obra", people: ["luis"] });
  assert.deepEqual(await ringingFor(sql, "luis", 10), [{ id: call, name: "Obra", from: "ana" }]);
  assert.deepEqual(await ringingFor(sql, "eva", 10), []);
  await declineCall(sql, "luis", call);
  assert.deepEqual(await ringingFor(sql, "luis", 10), []);
  await inviteTo(sql, who("ana"), call, ["luis"]);
  assert.equal((await ringingFor(sql, "luis", 10)).length, 1);
  await sql`update call_person set state_at = state_at - 60000 where user_id = 'luis'`;
  assert.deepEqual(await ringingFor(sql, "luis", 10), [], "it rang for long enough");
  await inviteTo(sql, who("ana"), call, ["luis"]);
  await endCall(sql, "ana", call, media);
  assert.deepEqual(await ringingFor(sql, "luis", 10), []);
});

test("las personas de otra instancia ocupan como mucho la mitad de las plazas", async () => {
  const before = await readLimits(sql);
  await writeLimits(sql, { ...before, total: 4 });
  await sql`insert into federation_guest values ('p1', 'sede'), ('p2', 'sede'), ('p3', 'sede'), ('eva', 'otra')`;
  const call = await start("ana", { people: ["p1", "p2", "p3", "eva"] });
  await enter(call, "p1");
  await enter(call, "p2");
  await refuses(enter(call, "p3"), /tu instancia/);
  // Who was in comes back, and those of another one have their own half.
  assert.equal(await enter(call, "p2"), true);
  assert.equal(await enter(call, "eva"), true);
  await endCall(sql, "ana", call, media);
  await sql`delete from federation_guest`;
  await writeLimits(sql, before);
});

test("una conexión vieja que termina no saca a quien entró con otra", async () => {
  const call = await start("ana", { people: ["luis"] });
  await enterCall(sql, who("luis"), call, media);
  const old = await connect(call, "luis");
  await connect(call, "luis");
  const left = (sid: string) =>
    heardFromLivekit(sql, {
      event: "participant_left",
      room: { name: call },
      participant: { identity: "luis", sid },
    });
  await left(old);
  assert.equal(await stateOf(call, "luis"), "in");
  await endCall(sql, "ana", call, media);
});

test("si quien dirige se va, sigue y la dirige quien lleva más tiempo", async () => {
  const call = await start("ana", { people: ["luis", "eva"] });
  await enter(call, "luis");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await enter(call, "eva");
  await leaveCall(sql, "ana", call);
  assert.equal((await readCall(sql, "luis", call)).me, "cohost");
  assert.equal((await readCall(sql, "eva", call)).me, "member");
  await endCall(sql, "luis", call, media);
});

test("con quien cuelga en último lugar termina; quien solo pierde la conexión puede volver", async () => {
  const lost = (call: string, sid: string) =>
    heardFromLivekit(sql, {
      event: "participant_left",
      room: { name: call },
      participant: { identity: "ana", sid },
    });
  const { id: call } = await createCall(sql, who("ana"), {});
  await enter(call, "ana");
  await leaveCall(sql, "ana", call, media);
  await assert.rejects(readCall(sql, "ana", call));

  const { id: other } = await createCall(sql, who("ana"), {});
  await enter(other, "ana");
  await lost(other, await connect(other, "ana"));
  assert.equal(await stateOf(other, "ana"), "out");
  assert.ok((await listCalls(sql, "ana")).some((item) => item.id === other && !item.endedAt));
  // LiveKit dice que se fue antes de que su navegador diga que colgó.
  await enter(other, "ana");
  await lost(other, await connect(other, "ana"));
  await leaveCall(sql, "ana", other, media);
  await assert.rejects(readCall(sql, "ana", other));
});

test("la revisión pone al día quién está, saca a quien perdió la sesión o el permiso y cierra las vacías", async () => {
  const call = await start("ana", { people: ["luis", "eva", "leo"] });
  for (const id of ["luis", "eva", "leo"]) await enter(call, id);
  asked.length = 0;
  // LiveKit no llegó a decir que Leo se fue, ni que Ana entró.
  rooms.get(call)!.delete("leo");
  await sql`update call_person set state_at = 0 where call_id = ${call}`;
  await sql`update call_person set state = 'joining' where call_id = ${call} and user_id = 'ana'`;
  await sql`delete from app_lease where user_id = 'luis'`;
  await sql`update app_user_role set role_id = 'lector' where user_id = 'eva'`;
  await tendCalls(sql, media);
  assert.deepEqual(asked.sort(), ["remove eva", "remove luis"]);
  assert.equal(await stateOf(call, "leo"), "out");
  assert.equal(await stateOf(call, "ana"), "in");
  await sql`insert into app_lease values ('luis', now() + interval '1 day')`;
  await sql`update app_user_role set role_id = 'miembro' where user_id = 'eva'`;
  rooms.delete(call);
  await tendCalls(sql, media);
  assert.ok((await listCalls(sql, "ana")).some((item) => item.id === call && !item.endedAt));
  await sql`update call_room set seen_at = 0 where id = ${call}`;
  await tendCalls(sql, media);
  assert.ok((await listCalls(sql, "ana")).some((item) => item.id === call && item.endedAt));
});

test("cerrar la sesión de alguien lo saca de sus llamadas", async () => {
  const call = await start("ana", { people: ["luis"] });
  await enter(call, "luis");
  asked.length = 0;
  await leaveEverything(sql, "luis", media);
  assert.deepEqual(asked, ["remove luis"]);
  assert.equal(await stateOf(call, "luis"), "out");
  await endCall(sql, "ana", call, media);
});

// ── Passes ───────────────────────────────────────────────────────────────────

const claimsOf = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as {
    sub: string;
    exp: number;
    video: Record<string, unknown>;
  };

test("el pase es de una persona, de una llamada y de dos minutos", () => {
  const claims = claimsOf(passFor("sala", who("ana")));
  assert.equal(claims.sub, "ana");
  assert.ok(claims.exp - Date.now() / 1000 <= 120);
  assert.equal(claims.video.room, "sala");
  assert.equal(claims.video.canPublishData, false);
  assert.equal(claims.video.canUpdateOwnMetadata, false);
  assert.equal(claims.video.roomAdmin, undefined);
  const recorder = claimsOf(passForRecorder("sala", "r1"));
  assert.equal(recorder.video.hidden, true);
  assert.equal(recorder.video.canPublish, false);
});

test("la clave se escribe una vez y solo la lee su dueño", () => {
  ensureCallKeys();
  const file = join(keys, "keys.yaml");
  assert.match(readFileSync(file, "utf8"), /^grafito: [\w-]{64}\n$/);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("solo se cree a LiveKit: firma, plazo y cuerpo", () => {
  const key = readFileSync(join(keys, "keys.yaml"), "utf8").trim().slice("grafito: ".length);
  const body = JSON.stringify({ event: "room_finished", room: { name: "x" } });
  const make = (claims: object, secret = key, alg = "HS256") => {
    const text = [{ alg }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    return `${text}.${createHmac("sha256", secret).update(text).digest("base64url")}`;
  };
  const good = {
    iss: "grafito",
    exp: Date.now() / 1000 + 60,
    sha256: createHash("sha256").update(body).digest("base64"),
  };
  assert.equal(readHook(make(good), body)?.event, "room_finished");
  assert.equal(readHook(make(good), `${body} `), null);
  assert.equal(readHook(make(good, "otra"), body), null);
  assert.equal(readHook(make({ ...good, exp: 1 }), body), null);
  assert.equal(readHook(make({ ...good, iss: "x" }), body), null);
  assert.equal(readHook(make(good, key, "none"), body), null);
  // El pase de una persona está firmado con la misma clave, y no sirve para esto.
  assert.equal(readHook(passFor("x", who("ana")), body), null);
  for (const wrong of [null, "", "a.b", "a.b.c.d", "a.b.c"])
    assert.equal(readHook(wrong, body), null);
});

// ── Recordings ───────────────────────────────────────────────────────────────

let room: string | null = null;
let placeNow: { ownerId: string; portfolioId: string | null } | string = {
  ownerId: "ws",
  portfolioId: "f1",
};
const registered: { place: unknown; userId: string; key: string; size: number }[] = [];
const vault: Vault = {
  newKey: (owner) => `vault/${owner}/${randomUUID()}`,
  place: async () => placeNow,
  room: async (_sql, _place, _user, bytes) => (bytes > LEAST_ROOM ? room : null),
  register: async (_sql, place, userId, { key, size }) =>
    void registered.push({ place, userId, key, size }),
  copy: async (_sql, _key, userId) => `vault/${userId}/copia`,
};
let secret = "";
const orders: string[] = [];
let answer: "ok" | "full" | "down" = "ok";
const service: Recorder = {
  start: async (id, _call, given) => {
    if (answer === "down") throw new Error("down");
    if (answer === "ok") secret = given;
    orders.push(`start ${id}`);
    return answer;
  },
  stop: async (id) => void orders.push(`stop ${id}`),
};
const to = { shareId: "share", portfolioId: "f1", title: "Reunión" };
const bytesOf = (text: string) => new TextEncoder().encode(text);

test("se graba por partes en el sitio elegido, y todos ven que se graba", async () => {
  const call = await start("ana", { people: ["luis"] });
  await enter(call, "luis");
  const luis = await hear("luis");
  await refuses(startRecording(sql, who("luis"), call, to, vault, service), /dirige/);
  const { id } = await startRecording(sql, who("ana"), call, to, vault, service);
  assert.equal((await readCall(sql, "luis", call)).recording?.by, "ana", "todos lo ven");
  assert.equal((await luis.of("recording")).length, 1);
  await refuses(startRecording(sql, who("ana"), call, to, vault, service), /ya se está grabando/);

  assert.equal(await recordingFor(sql, id, "Bearer otra"), null);
  assert.equal(await recordingFor(sql, id, null), null);
  const row = (await recordingFor(sql, id, `Bearer ${secret}`))!;
  await takePart(sql, row, 1, bytesOf("uno."));
  await takePart(sql, row, 2, bytesOf("dos."));
  await refuses(takePart(sql, row, 0, bytesOf("x")));
  assert.equal(await takeBeat(sql, row, { bytes: 8, ms: 1000 }, vault), null);
  await refuses(stopRecording(sql, "luis", call, service), /dirige/);
  await stopRecording(sql, "ana", call, service);
  const stopping = (await recordingFor(sql, id, `Bearer ${secret}`))!;
  assert.equal(await takeBeat(sql, stopping, { bytes: 8, ms: 1000 }, vault), "asked");
  await takeEnd(sql, stopping, { bytes: 8, ms: 1000, broken: false }, vault);
  const saved = registered.at(-1)!;
  assert.deepEqual(saved.place, { ownerId: "ws", portfolioId: "f1" });
  assert.equal(Buffer.from((await readBlob(sql, saved.key))!).toString(), "uno.dos.");
  assert.equal(await recordingFor(sql, id, `Bearer ${secret}`), null, "el secreto ya no sirve");
  assert.deepEqual(
    (await listNotices(sql, "ana")).slice(0, 1).map((item) => [item.kind, item.title]),
    [["recording", "Reunión"]],
  );
  assert.equal((await readCall(sql, "ana", call)).recording, null);
  await luis.stop();
  await endCall(sql, "ana", call, media);
});

test("sin espacio no empieza; si se acaba, para y conserva lo grabado", async () => {
  const call = await start();
  const tight: Vault = { ...vault, room: async () => "No te queda espacio personal." };
  await refuses(startRecording(sql, who("ana"), call, to, tight, service), /No te queda espacio/);
  await startRecording(sql, who("ana"), call, to, vault, service);
  const id = orders.at(-1)!.slice(6);
  const row = (await recordingFor(sql, id, `Bearer ${secret}`))!;
  await takePart(sql, row, 1, bytesOf("algo"));
  room = "El portafolio está lleno.";
  const ana = await hear("ana");
  assert.equal(await takeBeat(sql, row, { bytes: LEAST_ROOM, ms: 5000 }, vault), "space");
  const [event] = await ana.of("recording");
  assert.equal(event?.do === "recording" && event.stopped, "space");
  room = null;
  await takeEnd(sql, row, { bytes: 4, ms: 5000, broken: false }, vault);
  assert.equal((await listNotices(sql, "ana"))[0]?.kind, "recording-cut");
  await ana.stop();
  await endCall(sql, "ana", call, media);
});

test("si el grabador calla, se guarda lo que llegó hasta la primera parte que falta", async () => {
  const call = await start();
  await startRecording(sql, who("ana"), call, to, vault, service);
  const id = orders.at(-1)!.slice(6);
  const row = (await recordingFor(sql, id, `Bearer ${secret}`))!;
  await takePart(sql, row, 1, bytesOf("12"));
  // Con el almacenamiento de objetos una parte repetida sustituye a la anterior.
  const parts = [1, 2, 4, 5].map((part) => ({ part }));
  assert.deepEqual(untilGap(parts), [{ part: 1 }, { part: 2 }]);
  assert.deepEqual(untilGap([{ part: 2 }]), []);
  const before = registered.length;
  await tendRecordings(sql, vault);
  assert.equal(registered.length, before, "aún habla");
  await sql`update call_recording set beat_at = 0 where id = ${id}`;
  await tendRecordings(sql, vault);
  assert.equal(Buffer.from((await readBlob(sql, registered.at(-1)!.key))!).toString(), "12");
  assert.equal((await listNotices(sql, "ana"))[0]?.kind, "recording-cut");

  // Sin ninguna parte no hay nada que guardar, y se dice.
  await startRecording(sql, who("ana"), call, to, vault, service);
  await sql`update call_recording set beat_at = 0 where state = 'going'`;
  await tendRecordings(sql, vault);
  assert.equal((await listNotices(sql, "ana"))[0]?.kind, "recording-lost");
  await endCall(sql, "ana", call, media);
});

test("quien perdió el sitio mientras grababa la recibe en su propia carpeta", async () => {
  const call = await start();
  await startRecording(sql, who("ana"), call, to, vault, service);
  const row = (await recordingFor(sql, orders.at(-1)!.slice(6), `Bearer ${secret}`))!;
  await takePart(sql, row, 1, bytesOf("x"));
  placeNow = "No puedes añadir nada a ese portafolio.";
  await takeEnd(sql, row, { bytes: 1, ms: 1, broken: false }, vault);
  assert.deepEqual(registered.at(-1), {
    place: { ownerId: "ana", portfolioId: null },
    userId: "ana",
    key: "vault/ana/copia",
    size: 1,
  });
  await refuses(startRecording(sql, who("ana"), call, to, vault, service), /No puedes añadir/);
  placeNow = { ownerId: "ws", portfolioId: "f1" };
  await endCall(sql, "ana", call, media);
});

test("con las grabaciones ocupadas o el grabador apagado se dice, y no queda nada a medias", async () => {
  await writeLimits(sql, { calls: 20, people: 100, total: 150, recordings: 1, mbps: 100 });
  const [one, two] = [await start("ana"), await start("luis")];
  await startRecording(sql, who("ana"), one, to, vault, service);
  await refuses(startRecording(sql, who("luis"), two, to, vault, service), /otras videollamadas/);
  await stopRecording(sql, "ana", one, service);
  await sql`delete from call_recording`;
  for (const [state, said] of [
    ["down", /no responde/],
    ["full", /otras videollamadas/],
  ] as const) {
    answer = state;
    await refuses(startRecording(sql, who("luis"), two, to, vault, service), said);
  }
  answer = "ok";
  const open = await sql`select 1 from call_recording where state not in ('saved', 'failed')`;
  assert.equal(open.length, 0);
  await endCall(sql, "ana", one, media);
  await endCall(sql, "luis", two, media);
});

test("with the chat off, people are called the same; from a conversation, no", async () => {
  const { forgetExtensionChoice } = await import("../../src/server/switches.ts");
  const chat = async (on: boolean) => {
    await sql`insert into app_plugin (id, enabled) values ('chat', ${on})
      on conflict (id) do update set enabled = excluded.enabled`;
    forgetExtensionChoice();
  };
  const ana = { id: "ana", name: "ana" };
  const group = await createGroup(sql, ana, { name: "Sin chat", people: ["luis"] } as never);
  const conversationId = typeof group === "string" ? group : (group as { id: string }).id;
  const written = async () =>
    (await sql`select 1 from chat_message where conversation_id = ${conversationId}`).length;
  const going = await createCall(sql, ana, { conversationId });
  await sql`update call_person set state = 'in' where call_id = ${going.id} and user_id = 'ana'`;
  const before = await written();
  try {
    await chat(false);
    await assert.rejects(createCall(sql, ana, { conversationId }), CallError);
    // The one that was going on ends, and writes nothing in a chat that is off.
    await endCall(sql, "ana", going.id, { close: async () => undefined } as never);
    assert.equal(await written(), before);
    const direct = await createCall(sql, ana, { people: ["luis"] });
    assert.equal(direct.started, true);
    assert.ok((await ringingFor(sql, "luis", 10)).some((one) => one.id === direct.id));
    await sql`update call_room set ended_at = ${Date.now()} where id = ${direct.id}`;
  } finally {
    await sql`delete from app_plugin where id = 'chat'`;
    forgetExtensionChoice();
  }
});
