import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fresh,
  newsAnswer,
  type Ring,
  type Talk,
  talksOf,
} from "../../../src/domain/federation/news.ts";
import { guestRole } from "../../../src/domain/federation/guests.ts";
import { follow, onlineAmong, tell } from "../../../src/server/chat-hub.ts";
import { readIdentity } from "../../../src/server/federation/identity.ts";
import {
  invite,
  invitePlaces,
  shownInvitations,
  withdrawInvitation,
} from "../../../src/server/federation/invitations.ts";
import { listenPlaces, setListening } from "../../../src/server/federation/listening.ts";
import { newsDoor, type NewsParts } from "../../../src/server/federation/news-door.ts";
import { offersRefused } from "../../../src/server/federation/offers.ts";
import {
  openReference,
  remoteShares,
  stopReferences,
} from "../../../src/server/federation/references.ts";
import {
  giveSearchPass,
  readSearchPass,
  searchHomes,
} from "../../../src/server/federation/search.ts";
import { decideGuest } from "../../../src/server/federation/visits.ts";
import { actor, effects, heard, mute, rung, talking } from "./bench.ts";
import { accept, comes, journey, pair, person, type Place, told, visit } from "./people-bench.ts";

/** Hearing at home, and inviting to talk (docs/FEDERATION-TOGETHER-DESIGN.md), without screens. */

process.env.FEDERATION_MODE = "node";

const self = async (place: Place) => (await readIdentity(place.at.sql, place.at.dir)) as never;
type Kind = "search" | "news";
async function pass(
  home: Place,
  host: Place,
  who: Parameters<typeof giveSearchPass>[2],
  kind: Kind,
) {
  return giveSearchPass(home.at.sql, await self(home), who, host.id, Date.now(), kind);
}
async function good(...args: Parameters<typeof pass>) {
  const given = await pass(...args);
  assert.ok(given.ok, JSON.stringify(given));
  return given.pass;
}
let talks: Talk[] = [];
let rings: Ring[] = [];
const declined: string[] = [];
const some = (unread: number, last = unread): Talk[] => [
  { id: "c-1", name: "Beatriz", unread, last },
];
const parts: NewsParts = {
  talks: async () => talks,
  rings: async () => rings,
  decline: async (_, userId, callId) => {
    declined.push(`${userId}/${callId}`);
    rings = rings.filter((one) => one.id !== callId);
    tell({ people: [userId] }, { type: "call", call: { do: "quiet", callId } });
  },
  follow,
  count: async () => null,
  holdMs: 400,
};
async function ask(
  home: Place,
  host: Place,
  token: string,
  seen = "",
  { origin = home.url, rest = {} }: { origin?: string; rest?: Partial<NewsParts> } = {},
) {
  const started = Date.now();
  const answer = await newsDoor(
    new Request(`${host.url}/api/federation/news`, {
      method: "POST",
      headers: { origin, authorization: `Bearer ${token}` },
      body: JSON.stringify({ seen }),
    }),
    crypto.randomUUID(),
    async () => host.at.sql,
    { ...parts, dir: host.at.dir, ...rest },
  );
  return { status: answer.status, body: JSON.parse(await answer.text()), ms: Date.now() - started };
}
const events = async (place: Place, operation: string) =>
  (await place.at.sql`select 1 from federation_event where operation = ${operation}`).length;

/** Who may use the chat at the host, and who may invite. */
async function mayTalk(host: Place, home: Place) {
  const { sql } = host.at;
  const role = guestRole(home.id);
  await sql`insert into app_role (id, name) values ('talks', 'Conversa') on conflict do nothing`;
  for (const key of ["chat.use", "federation.share"])
    await sql`
      insert into app_permission (key, label, description, area) values (${key}, 'x', 'x', 'x')
      on conflict do nothing
    `;
  for (const [id, key] of [
    [role, "chat.use"],
    ["talks", "chat.use"],
    ["talks", "federation.share"],
  ])
    await sql`
      insert into app_role_permission (role_id, permission_key) values (${id}, ${key})
      on conflict do nothing
    `;
  const id = `host-${crypto.randomUUID().slice(0, 8)}`;
  await sql`
    insert into "user" (id, name, email, "emailVerified")
    values (${id}, 'Beatriz Soler', ${`${id}@x.test`}, true)
  `;
  await sql`insert into app_user_role (user_id, role_id, login_name) values (${id}, 'talks', ${id})`;
  return { id, name: "Beatriz Soler" };
}

test("solo se escucha a quien se eligió, y el pase no sirve para buscar", async () => {
  const { home, host } = await pair("ta");
  const who = await person(home);
  assert.deepEqual(await listenPlaces(home.at.sql, who.id), [], "never went there");
  assert.equal((await setListening(home.at.sql, who.id, host.id, true)).ok, false);
  const userId = await visit(home, host, who);
  const [place] = await listenPlaces(home.at.sql, who.id);
  assert.deepEqual([place!.id, place!.url, place!.on], [host.id, host.url, false]);
  assert.equal((await pass(home, host, who, "news")).ok, false, "off at first");
  assert.deepEqual(await setListening(home.at.sql, who.id, host.id, true), { ok: true });
  const token = await good(home, host, who, "news");
  talks = some(2);
  const first = await ask(home, host, token);
  assert.equal(first.status, 200);
  assert.deepEqual(newsAnswer.parse(first.body).talks, talks);

  // Neither pass opens the door of the other.
  assert.equal((await ask(home, host, await good(home, host, who, "search"))).status, 403);
  const homes = await searchHomes(host.at.sql, home.url);
  const read = (kind: Kind) =>
    readSearchPass(host.at.sql, { instanceId: host.id }, homes, token, Date.now(), kind);
  assert.equal(await read("search"), null);
  assert.equal((await read("news"))?.userId, userId);
  assert.equal((await ask(home, host, token, "", { origin: "https://evil.test" })).status, 403);

  // Once a day at each side, whatever the passes.
  await good(home, host, who, "news").then((other) => ask(home, host, other));
  assert.deepEqual([await events(home, "news.pass"), await events(host, "news.answer")], [1, 1]);

  await setListening(home.at.sql, who.id, host.id, false);
  assert.equal((await pass(home, host, who, "news")).ok, false);
});

test("sin nada nuevo la pregunta espera, y lo que pasa la despierta", async () => {
  const { home, host } = await pair("tb");
  const who = await person(home);
  const userId = await visit(home, host, who);
  await setListening(home.at.sql, who.id, host.id, true);
  const token = await good(home, host, who, "news");
  talks = [];
  const { mark } = (await ask(home, host, token)).body;
  const quiet = await ask(home, host, token, mark);
  assert.equal(quiet.body.mark, mark);
  assert.ok(quiet.ms >= 390, `${quiet.ms}`);

  const held = ask(home, host, token, mark, { rest: { holdMs: 10_000 } });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await onlineAmong([userId]), [], "listening does not show them as connected");
  // Somebody writes, and it is not the time to answer because nothing changed for them.
  tell({ people: [userId] }, { type: "typing", conversationId: "c-1", userId: "x", name: "x" });
  talks = some(1);
  tell({ people: [userId] }, { type: "read", conversationId: "c-1", seq: 1 });
  const woken = await held;
  assert.deepEqual(woken.body.talks, talks);
  assert.ok(woken.ms < 3000, `${woken.ms}`);

  // Closed while it waits: refused, and nothing of what there is.
  const [guest] = await host.at.sql<{ id: string }>`select id from federation_guest`;
  const waits = ask(home, host, token, woken.body.mark, { rest: { holdMs: 10_000 } });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await decideGuest(host.at.sql, actor, guest!.id, "closed", effects);
  talks = some(9);
  tell({ people: [userId] }, { type: "read", conversationId: "c-1", seq: 1 });
  assert.deepEqual([(await waits).status, (await ask(home, host, token)).status], [403, 403]);
});

test("cada persona tiene un número de preguntas a la vez, y se libera", async () => {
  const { home, host } = await pair("tc");
  const who = await person(home);
  await visit(home, host, who);
  await setListening(home.at.sql, who.id, host.id, true);
  const token = await good(home, host, who, "news");
  talks = [];
  const { mark } = (await ask(home, host, token)).body;
  const held = [1, 2, 3].map(() => ask(home, host, token, mark, { rest: { holdMs: 1200 } }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((await ask(home, host, token, mark)).status, 429);
  assert.deepEqual(
    (await Promise.all(held)).map((one) => one.status),
    [200, 200, 200],
  );
  assert.equal((await ask(home, host, token)).status, 200);
  assert.equal((await ask(home, host, token, "x".repeat(65))).status, 400);
});

test("se cuenta lo no leído que no está silenciado, y se avisa solo de lo nuevo", () => {
  const one = { id: "a", name: "A", last: 5, read: 2, muted: false };
  assert.deepEqual(talksOf([one, { ...one, id: "b", muted: true }, { ...one, id: "c", read: 5 }]), [
    { id: "a", name: "A", unread: 3, last: 5 },
  ]);
  assert.deepEqual(fresh(null, some(3)), [], "what there was when it began");
  assert.deepEqual(fresh([], some(1)), some(1));
  assert.deepEqual(fresh(some(3), some(2, 3)), [], "read there");
  assert.equal(fresh(some(3), some(4)).length, 1);
});

test("invitar a quien nunca entró: lo sabe en casa, y la conversación se hace al entrar", async () => {
  const { home, host } = await pair("td");
  assert.equal((await invitePlaces(host.at.sql))[0]!.state, "role");
  const beatriz = await mayTalk(host, home);
  assert.equal((await invitePlaces(host.at.sql))[0]!.state, "ready");
  const who = await person(home);
  const send = (login: string) => invite(host.at.sql, beatriz, { instanceId: home.id, login });
  assert.equal((await send("  ")).ok, false);
  heard.length = 0;
  assert.deepEqual(await send(`@${who.login.toUpperCase()}`), { ok: true });
  assert.deepEqual(await send(who.login), { ok: true }, "the same one waits already");
  assert.deepEqual(await send("no-existe"), { ok: true });
  const shown = await shownInvitations(host.at.sql, { userId: beatriz.id });
  assert.deepEqual(
    shown.map((one) => one.state),
    ["sent", "sent"],
  );
  rung.length = 0;
  for (const place of [host, home, host]) await told(place);
  assert.deepEqual(
    rung.map(({ kind, userId, actor: by, title }) => [kind, userId, by, title]),
    [["invite", who.id, "Beatriz Soler · Sede td-b", ""]],
  );
  // The Hub sees neither, and both look the same to whoever invites.
  assert.ok(!heard.some((text) => decoded(text).includes("Beatriz")));
  assert.deepEqual(await shownInvitations(host.at.sql, { userId: beatriz.id }), shown);

  const [there] = await remoteShares(home.at.sql, who.id);
  const [item] = there!.items;
  assert.equal(item!.kind, "chat");
  const opened = await openReference(
    home.at.sql,
    { instanceId: home.id },
    who.id,
    host.id,
    item!.id,
  );
  assert.ok(opened.ok);

  // While she may not use the chat it goes on waiting.
  const go = async () =>
    comes(host, await journey(home, host, who, undefined, { offer: item!.id }));
  mute.add(beatriz.id);
  assert.equal(((await go()) as { open?: unknown }).open, null);
  mute.clear();
  const arrival = (await go()) as { userId: string; open: { conversation: string } };
  assert.ok(talking.has(`${arrival.userId}/${arrival.open.conversation}`));
  assert.deepEqual(rung.at(-1)!.kind, "joined");
  assert.equal(rung.at(-1)!.userId, beatriz.id);
  // And again later, by its notice.
  assert.deepEqual(((await go()) as { open: unknown }).open, arrival.open);
  assert.equal(rung.filter((one) => one.kind === "joined").length, 1);
  assert.equal((await shownInvitations(host.at.sql, { userId: beatriz.id })).length, 1);
});

const decoded = (text: string) =>
  text +
  text
    .split(/[."\s]/)
    .map((part) => Buffer.from(part, "base64url").toString("utf8"))
    .join(" ");

test("una invitación se retira, vence, y sin el permiso no vale", async () => {
  const { home, host } = await pair("te");
  const beatriz = await mayTalk(host, home);
  const who = await person(home);
  const send = () => invite(host.at.sql, beatriz, { instanceId: home.id, login: who.login });
  const deliver = async () => {
    for (const place of [host, home, host]) await told(place);
  };
  const items = async () => (await remoteShares(home.at.sql, who.id)).flatMap((one) => one.items);

  await send();
  await deliver();
  assert.equal((await items()).length, 1);
  const [one] = await shownInvitations(host.at.sql, { userId: beatriz.id });
  assert.equal((await withdrawInvitation(host.at.sql, { id: "x", name: "x" }, one!.id)).ok, false);
  assert.deepEqual(await withdrawInvitation(host.at.sql, beatriz, one!.id), { ok: true });
  // Before the news of it: it opens nothing.
  const before = talking.size;
  assert.equal((await comes(host, await journey(home, host, who))).state, "in");
  assert.equal(talking.size, before);
  await deliver();
  assert.deepEqual(await items(), []);

  // Whoever invited may no longer do it.
  await send();
  await deliver();
  await host.at.sql`
    delete from app_role_permission where role_id = 'talks' and permission_key = 'federation.share'
  `;
  await comes(host, await journey(home, host, who));
  assert.equal(talking.size, before);
  await deliver();
  assert.deepEqual(await items(), []);
  assert.deepEqual(
    (await shownInvitations(host.at.sql, { userId: beatriz.id })).map((sent) => sent.state),
    ["ended"],
  );

  // Nobody else of there takes it, and whoever does not want to is not told.
  await host.at.sql`
    insert into app_role_permission (role_id, permission_key) values ('talks', 'federation.share')
  `;
  await stopReferences(home.at.sql, who.id, host.id, true);
  await send();
  await deliver();
  assert.deepEqual(await items(), []);

  // Together with what was offered there is one limit.
  await host.at.sql`
    insert into federation_invitation (id, instance_id, sent_by, login, state)
    select gen_random_uuid(), ${home.id}, ${beatriz.id}, 'u' || n, 'sent' from generate_series(1, 49) n
  `;
  assert.match(((await send()) as { error: string }).error, /Como mucho 50/);
  assert.match(
    (await offersRefused(host.at.sql, beatriz.id, [{ instanceId: home.id, login: "z" }]))!,
    /Como mucho 50/,
  );
  await accept(host, home, { incoming: false });
  assert.deepEqual(await invitePlaces(host.at.sql), []);
});

test("a una instancia de antes no se le invita ni se le escucha", async () => {
  const { home, host } = await pair("tf");
  const beatriz = await mayTalk(host, home);
  const who = await person(home);
  await visit(home, host, who);
  await host.at.sql`update federation_peer set news = false`;
  await home.at.sql`update federation_peer set news = false`;
  assert.equal((await invitePlaces(host.at.sql))[0]!.state, "update");
  assert.equal((await invite(host.at.sql, beatriz, { instanceId: home.id, login: "x" })).ok, false);
  assert.deepEqual(await listenPlaces(home.at.sql, who.id), []);
});

test("una conversación se abre al entrar, si es de esa persona", async () => {
  const { home, host } = await pair("tg");
  const who = await person(home);
  const userId = await visit(home, host, who);
  const go = async () =>
    (
      (await comes(host, await journey(home, host, who, undefined, { conversation: "c-9" }))) as {
        open?: unknown;
      }
    ).open;
  assert.equal(await go(), null);
  talking.add(`${userId}/c-9`);
  assert.deepEqual(await go(), { conversation: "c-9" });
});

test("una llamada suena en casa al momento, y se rechaza por la misma puerta", async () => {
  const { home, host } = await pair("th");
  const who = await person(home);
  const userId = await visit(home, host, who);
  await setListening(home.at.sql, who.id, host.id, true);
  const token = await good(home, host, who, "news");
  talks = [];
  rings = [];
  const quiet = newsAnswer.parse((await ask(home, host, token)).body);
  assert.deepEqual(quiet.rings, []);

  const held = ask(home, host, token, quiet.mark, { rest: { holdMs: 5000 } });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const ring = { id: "call-1", name: "Reunión", from: "Beatriz Soler" };
  rings = [ring];
  const card = { id: ring.id, name: ring.name, conversationId: null };
  tell({ people: [userId] }, { type: "call", call: { do: "ring", call: card, from: ring.from } });
  const told = await held;
  assert.ok(told.ms < 2000, `${told.ms}`);
  const answer = newsAnswer.parse(told.body);
  assert.deepEqual(answer.rings, [ring]);

  // Said no in one page, the question that another one holds is answered too.
  const other = ask(home, host, token, answer.mark, { rest: { holdMs: 5000 } });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const started = Date.now();
  const said = await newsDoor(
    new Request(`${host.url}/api/federation/news`, {
      method: "POST",
      headers: { origin: home.url, authorization: `Bearer ${token}` },
      body: JSON.stringify({ decline: ring.id }),
    }),
    crypto.randomUUID(),
    async () => host.at.sql,
    { ...parts, dir: host.at.dir, holdMs: 5000 },
  );
  assert.equal(said.status, 200);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(declined, [`${userId}/${ring.id}`]);
  assert.deepEqual(newsAnswer.parse((await other).body).rings, []);

  // The pass of a search declines nothing, nor does what is no id.
  const search = await good(home, host, who, "search");
  assert.equal((await ask(home, host, search)).status, 403);
  // An instance of before says nothing of calls.
  assert.deepEqual(newsAnswer.parse({ mark: "x", talks: [] }).rings, []);
});

test("quien viene a una llamada llega a ella, si aquí puede usarlas", async () => {
  const { home, host } = await pair("ti");
  const who = await person(home);
  const userId = await visit(home, host, who);
  const go = async () =>
    (
      (await comes(host, await journey(home, host, who, undefined, { call: "call-9" }))) as {
        open?: unknown;
      }
    ).open;
  assert.deepEqual(await go(), { call: "call-9" });
  mute.add(userId);
  assert.equal(await go(), null);
  mute.delete(userId);
});
