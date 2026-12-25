import assert from "node:assert/strict";
import { test } from "node:test";
import { exportPKCS8, generateKeyPair } from "jose";
import { guestRole } from "../../../src/domain/federation/guests.ts";
import { VISIT_SECONDS } from "../../../src/domain/federation/people.ts";
import { answerSchema } from "../../../src/domain/federation/trust-messages.ts";
import { readIdentity } from "../../../src/server/federation/identity.ts";
import {
  introduce,
  listIntroductions,
  separate,
} from "../../../src/server/federation/introductions.ts";
import {
  guestRoleOf,
  savePeer,
  tendOwnPeople,
  turnPeople,
} from "../../../src/server/federation/peers.ts";
import { rotateNodeKey } from "../../../src/server/federation/node.ts";
import { signStatement } from "../../../src/server/federation/signing.ts";
import {
  arrive,
  decideGuest,
  depart,
  destination,
  homes,
  type MakeAccount,
  peopleState,
  setOut,
  stopTravel,
  travelsOf,
} from "../../../src/server/federation/visits.ts";
import { actor, beat, central, decide, effects, idOf, linked, type Site } from "./bench.ts";

/** People of one instance in another (docs/FEDERATION-PEOPLE-DESIGN.md, 11). */

type Place = { at: Site; id: string; url: string };

/** Each instance says its own address, and here they are all in one process. */
async function told({ at, url }: Place) {
  process.env.BETTER_AUTH_URL = url;
  if (at === central) await tendOwnPeople(at.sql, effects, at.dir);
  else await beat(at);
}
async function place(name: string): Promise<Place> {
  const { at, id } = await linked(name);
  await at.sql`update federation_self set name = ${`Sede ${name}`}`;
  const made = { at, id, url: `https://${name}.test` };
  process.env.BETTER_AUTH_URL = made.url;
  assert.deepEqual(await turnPeople(at.sql, actor, true, effects), { ok: true });
  await told(made);
  return made;
}
const peerOf = async (here: Place, there: Place) =>
  (await peopleState(here.at.sql)).peers.find((peer) => peer.id === there.id);

type Choice = Partial<Parameters<typeof savePeer>[2]>;
async function accept(here: Place, there: Place, choice: Choice) {
  const peer = (await peerOf(here, there))!;
  return savePeer(
    here.at.sql,
    actor,
    {
      id: there.id,
      keyId: peer.keyId,
      outgoing: false,
      incoming: false,
      approval: true,
      secondFactor: false,
      ...choice,
    },
    effects,
  );
}
/** Two instances that were introduced: people of the first go to the second. */
async function pair(name: string, choice: Choice = {}) {
  const [home, host] = [await place(`${name}-a`), await place(`${name}-b`)];
  assert.deepEqual(await introduce(central.sql, actor, home.id, host.id), { ok: true });
  await told(home);
  await told(host);
  assert.deepEqual(await accept(home, host, { outgoing: true }), { ok: true });
  assert.deepEqual(await accept(host, home, { incoming: true, approval: false, ...choice }), {
    ok: true,
  });
  return { home, host };
}

let people = 0;
async function person(home: Place, name = "Ana Pérez") {
  const id = `person-${++people}`;
  await home.at.sql`
    insert into "user" (id, name, email, "emailVerified") values (${id}, ${name}, ${`${id}@x.test`}, true)
  `;
  await home.at
    .sql`insert into app_role (id, name) values ('goes', 'Viaja') on conflict do nothing`;
  await home.at.sql`
    insert into app_permission (key, label, description, area)
    values ('federation.travel', 'x', 'x', 'x') on conflict do nothing
  `;
  await home.at.sql`
    insert into app_role_permission (role_id, permission_key)
    values ('goes', 'federation.travel') on conflict do nothing
  `;
  await home.at.sql`
    insert into app_user_role (user_id, role_id, login_name) values (${id}, 'goes', ${id})
  `;
  return { id, name, login: id, signedInAt: Date.now(), secondFactor: false };
}

/** What lib/auth does with somebody new. */
const makeAccount =
  (host: Place): MakeAccount =>
  async (guest) => {
    const { sql } = host.at;
    await sql`
      insert into "user" (id, name, email, "emailVerified")
      values (${guest.id}, ${guest.name}, ${`${guest.id}@federation.grafito.app`}, true)
    `;
    const role = await guestRoleOf(sql, { instance_id: guest.instanceId, name: guest.instance });
    await sql`
      insert into app_user_role (user_id, role_id, login_name, source)
      values (${guest.id}, ${role}, ${guest.id}, 'federation')
    `;
    return guest.id;
  };

type Who = Awaited<ReturnType<typeof person>>;
/** Out of the host with its cookie, and out of home with a token. */
async function journey(home: Place, host: Place, who: Who, now = Date.now()) {
  const left = await setOut(host.at.sql, { instanceId: host.id }, home.id, now);
  assert.ok(left.ok, JSON.stringify(left));
  const asked = new URL(left.url);
  assert.equal(asked.origin + asked.pathname, `${home.url}/federation/go`);
  const self = await readIdentity(home.at.sql, home.at.dir);
  assert.equal(self?.state, "ready");
  const { to, state, nonce } = Object.fromEntries(asked.searchParams) as Record<string, string>;
  const gone = await depart(
    home.at.sql,
    self as never,
    who,
    { to: to!, state: state!, nonce: nonce! },
    now,
  );
  assert.ok(gone.ok, JSON.stringify(gone));
  const back = new URL(gone.url);
  assert.equal(back.origin + back.pathname + back.search, `${host.url}/federation/in`);
  const brought = new URLSearchParams(back.hash.slice(1));
  return {
    cookie: left.cookie,
    token: brought.get("id_token")!,
    state: brought.get("state")!,
    nonce: nonce!,
  };
}
type Brought = { token: string; state: string; cookie: string };
const comes = (host: Place, brought: Brought, now?: number) =>
  arrive(host.at.sql, { instanceId: host.id }, brought, makeAccount(host), now);
async function visit(home: Place, host: Place, who: Who) {
  const arrival = await comes(host, await journey(home, host, who));
  assert.equal(arrival.state, "in", JSON.stringify(arrival));
  const userId = (arrival as { userId: string }).userId;
  await host.at.sql`
    insert into "session" (id, "userId", token, "expiresAt", "updatedAt")
    values (${`s-${userId}`}, ${userId}, ${`t-${userId}`}, now() + interval '7 days', now())
    on conflict do nothing
  `;
  return userId;
}
const inside = async (host: Place, userId: string) =>
  (await host.at.sql`select 1 from "session" where "userId" = ${userId}`).length > 0;
const refused = (error: string) => ({ state: "refused", error });
/** A second later, so that what ends then is not of the same one. */
const later = (site: Place, table: "guest" | "subject") =>
  table === "guest"
    ? site.at.sql`update federation_guest set token_at = token_at - 5`
    : site.at.sql`update federation_subject set ended_at = ended_at - 5`;

test("nothing is told nor kept while nobody turns it on", async () => {
  const { at, id } = await linked("quiet");
  await beat(at);
  assert.deepEqual(await central.sql`select 1 from federation_card where instance_id = ${id}`, []);
  assert.deepEqual(await homes(at.sql), []);
});

test("both have to take part, be introduced and accept; and each one decides its way", async () => {
  const [a, b] = [await place("two-a"), await place("two-b")];
  const { id: alone } = await linked("two-c");
  assert.equal((await introduce(central.sql, actor, a.id, alone)).ok, false);
  assert.equal((await introduce(central.sql, actor, a.id, a.id)).ok, false);
  await told(a);
  assert.equal(await peerOf(a, b), undefined);
  assert.ok((await introduce(central.sql, actor, b.id, a.id)).ok);
  await told(a);
  await told(b);
  const peer = (await peerOf(a, b))!;
  assert.deepEqual(
    [peer.name, peer.url, peer.introduced, peer.incoming, peer.outgoing],
    ["Sede two-b", b.url, true, false, false],
  );
  // Introduced is not accepted.
  assert.equal((await setOut(b.at.sql, { instanceId: b.id }, a.id)).ok, false);
  // The fingerprint on the screen has to be that of the key.
  assert.equal((await accept(a, b, { outgoing: true, keyId: "another" })).ok, false);
  assert.ok((await accept(b, a, { incoming: true })).ok);
  assert.deepEqual(await homes(b.at.sql), [{ id: a.id, name: "Sede two-a" }]);
  assert.deepEqual(await homes(a.at.sql), []);
  // Home did not say that its people may go.
  assert.equal(await destination(a.at.sql, "x", b.id), null);
  const shown = await listIntroductions(central.sql);
  assert.ok(
    shown.pairs.some((item) => [item.a, item.b].sort().join() === [a.id, b.id].sort().join()),
  );
});

test("somebody comes in with their name, their origin and the least of roles", async () => {
  const { home, host } = await pair("in");
  const who = await person(home, "Ana · Sede Falsa\u202e");
  assert.equal((await destination(home.at.sql, who.id, host.id))?.agreed, false);
  const userId = await visit(home, host, who);
  assert.equal((await destination(home.at.sql, who.id, host.id))?.agreed, true);
  const [account] = await host.at.sql<{ name: string; role_id: string; source: string }>`
    select u.name, r.role_id, r.source from "user" u join app_user_role r on r.user_id = u.id
    where u.id = ${userId}
  `;
  assert.deepEqual(account, {
    name: "Ana Sede Falsa · Sede in-a",
    role_id: guestRole(home.id),
    source: "federation",
  });
  const granted = await host.at.sql<{ permission_key: string }>`
    select permission_key from app_role_permission where role_id = ${guestRole(home.id)}
    order by permission_key
  `;
  assert.deepEqual(
    granted.map((row) => row.permission_key),
    ["files.download", "notes.read"],
  );
  // The same person again is the same account, and the visit has an end.
  assert.equal(await visit(home, host, who), userId);
  const [guest] = await host.at.sql<{ left: number }>`
    select extract(epoch from until - now())::int as left from federation_guest
    where user_id = ${userId}
  `;
  assert.ok(Math.abs(guest!.left - VISIT_SECONDS) < 60);
  // Both sides wrote the same visit.
  const written = async (site: Place, operation: string) =>
    (
      await site.at.sql<{ correlation_id: string }>`
        select correlation_id from federation_event where operation = ${operation} order by correlation_id
      `
    ).map((row) => row.correlation_id);
  assert.deepEqual(await written(home, "people.go"), await written(host, "people.enter"));
});

test("for another instance the same person is somebody else", async () => {
  const { home, host } = await pair("apart");
  const third = await place("apart-c");
  await introduce(central.sql, actor, home.id, third.id);
  await told(home);
  await told(third);
  await accept(home, third, { outgoing: true });
  await accept(third, home, { incoming: true, approval: false });
  const who = await person(home);
  await visit(home, host, who);
  await visit(home, third, who);
  const subs = await home.at.sql<{ sub: string }>`select sub from federation_subject`;
  assert.equal(new Set(subs.map((row) => row.sub)).size, 2);
});

test("two people with the same name are two, and nobody of here is touched", async () => {
  const { home, host } = await pair("same");
  const third = await place("same-c");
  await introduce(central.sql, actor, third.id, host.id);
  await told(third);
  await told(host);
  await accept(third, host, { outgoing: true });
  await accept(host, third, { incoming: true, approval: false });
  const local = await person(host, "Ana Pérez");
  const [one, other] = [await person(home), await person(third)];
  for (const [site, who] of [
    [home, one],
    [third, other],
    [host, local],
  ] as const)
    await site.at.sql`update "user" set email = 'ana@same.test' where id = ${who.id}`;
  const ids = [await visit(home, host, one), await visit(third, host, other)];
  assert.equal(new Set([...ids, local.id]).size, 3);
  const names = await host.at.sql<{ name: string }>`select name from "user" order by name`;
  assert.deepEqual(
    names.map((row) => row.name),
    ["Ana Pérez", "Ana Pérez · Sede same-a", "Ana Pérez · Sede same-c"],
  );
});

test("a token is good once, in its browser, for its instance and for a moment", async () => {
  const { home, host } = await pair("token");
  const third = await place("token-c");
  await introduce(central.sql, actor, home.id, third.id);
  await told(home);
  await told(third);
  await accept(home, third, { outgoing: true });
  await accept(third, home, { incoming: true, approval: false });
  const who = await person(home);

  const good = await journey(home, host, who);
  const other = await journey(home, host, who);
  assert.deepEqual(await comes(host, { ...good, cookie: "" }), refused("journey"));
  assert.deepEqual(await comes(host, { ...good, cookie: other.cookie }), refused("journey"));
  // With the state of the browser, but the token of another journey.
  assert.deepEqual(await comes(host, { ...good, token: other.token }), refused("invalid"));
  // That of another instance.
  const away = await journey(home, third, who);
  assert.deepEqual(await comes(host, { ...good, token: away.token }), refused("invalid"));
  assert.deepEqual(await comes(host, { ...good, token: `${good.token}x` }), refused("invalid"));
  // Late: the token, and then the whole journey.
  assert.deepEqual(await comes(host, good, Date.now() + 100_000), refused("invalid"));
  assert.deepEqual(await comes(host, good, Date.now() + 301_000), refused("journey"));
  assert.equal((await comes(host, good)).state, "in");
  assert.deepEqual(await comes(host, good), refused("invalid"));
});

test("only the key that was accepted signs, and nothing else it signed is a token", async () => {
  const { home, host } = await pair("sign");
  const who = await person(home);
  const good = await journey(home, host, who);
  const claims = Buffer.from(good.token.split(".")[1]!, "base64url").toString("utf8");
  const pairOfKeys = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  assert.ok(await exportPKCS8(pairOfKeys.privateKey));
  const self = await readIdentity(home.at.sql, home.at.dir);
  assert.equal(self?.state, "ready");
  const { key } = self as Extract<typeof self, { state: "ready" }>;
  const forged = await signStatement(
    { ...key, privateKey: pairOfKeys.privateKey } as never,
    "person",
    claims,
  );
  assert.deepEqual(await comes(host, { ...good, token: forged }), refused("invalid"));
  const card = await signStatement(key, "card", claims);
  assert.deepEqual(await comes(host, { ...good, token: card }), refused("invalid"));
  // The Hub knows everybody and signs for nobody.
  const hub = await readIdentity(central.sql, central.dir);
  const hubs = await signStatement(
    (hub as typeof self & { key: typeof key }).key,
    "person",
    claims,
  );
  assert.deepEqual(await comes(host, { ...good, token: hubs }), refused("invalid"));
  // It may not say that it lives longer, either.
  const long = JSON.stringify({ ...JSON.parse(claims), exp: JSON.parse(claims).exp + 600 });
  const longer = await signStatement(key, "person", long);
  assert.deepEqual(await comes(host, { ...good, token: longer }), refused("invalid"));
});

test("whoever is new waits, and whoever was closed does not come back", async () => {
  const { home, host } = await pair("wait", { approval: true });
  const who = await person(home);
  assert.equal((await comes(host, await journey(home, host, who))).state, "waiting");
  assert.equal((await comes(host, await journey(home, host, who))).state, "waiting");
  const [guest, ...more] = (await peopleState(host.at.sql)).guests;
  assert.equal(more.length, 0);
  assert.equal(guest!.state, "waiting");
  assert.deepEqual(await host.at.sql`select 1 from "user"`, []);
  assert.ok((await decideGuest(host.at.sql, actor, guest!.id, "admitted", effects)).ok);
  const userId = await visit(home, host, who);
  assert.ok((await decideGuest(host.at.sql, actor, guest!.id, "closed", effects)).ok);
  assert.equal(await inside(host, userId), false);
  assert.deepEqual(await comes(host, await journey(home, host, who)), refused("closed"));
  // There is a limit to those who wait.
  await host.at.sql`
    insert into federation_guest (id, instance_id, sub, name, state)
    select gen_random_uuid(), ${home.id}, gen_random_uuid(), 'x', 'waiting' from generate_series(1, 100)
  `;
  const another = await person(home);
  assert.deepEqual(await comes(host, await journey(home, host, another)), refused("full"));
});

test("the second factor, when it is asked for", async () => {
  const { home, host } = await pair("factor", { secondFactor: true });
  const who = await person(home);
  assert.deepEqual(await comes(host, await journey(home, host, who)), refused("second_factor"));
  const sure = await journey(home, host, { ...who, secondFactor: true });
  assert.equal((await comes(host, sure)).state, "in");
});

test("who loses the account, the permission or the wish at home is out of the other one", async () => {
  const { home, host } = await pair("ends");
  const [deleted, demoted, tired, stays] = [
    await person(home),
    await person(home),
    await person(home),
    await person(home),
  ];
  const ids = new Map<string, string>();
  for (const who of [deleted, demoted, tired, stays]) ids.set(who.id, await visit(home, host, who));
  await later(host, "guest");
  await home.at.sql`delete from "user" where id = ${deleted.id}`;
  await home.at.sql`insert into app_role (id, name) values ('stays', 'Se queda')`;
  await home.at.sql`update app_user_role set role_id = 'stays' where user_id = ${demoted.id}`;
  assert.ok((await stopTravel(home.at.sql, tired.id, host.id)).ok);
  assert.equal((await stopTravel(home.at.sql, tired.id, host.id)).ok, false);
  await told(home);
  // Not taken for told until the other one says so.
  assert.equal((await home.at.sql`select 1 from federation_letter`).length, 3);
  await told(host);
  for (const who of [deleted, demoted, tired])
    assert.equal(await inside(host, ids.get(who.id)!), false);
  assert.equal(await inside(host, ids.get(stays.id)!), true);
  await told(host);
  await told(home);
  assert.deepEqual(await home.at.sql`select 1 from federation_letter`, []);
  // They may change their mind.
  assert.equal((await travelsOf(home.at.sql, tired.id))[0]?.ended, true);
  await later(host, "guest");
  await host.at.sql`update federation_guest set ended_at = ended_at - 5`;
  assert.equal(await visit(home, host, tired), ids.get(tired.id));
});

test("an ending told late or twice does not end a later visit", async () => {
  const { home, host } = await pair("late");
  const who = await person(home);
  const userId = await visit(home, host, who);
  const [subject] = await home.at.sql<{ sub: string }>`select sub from federation_subject`;
  const at = Math.floor(Date.now() / 1000) - 60;
  await home.at.sql`
    insert into federation_letter (id, to_id, kind, sub, at)
    values (${crypto.randomUUID()}, ${host.id}, 'ending', ${subject!.sub}, ${at})
  `;
  await told(home);
  await told(host);
  assert.equal(await inside(host, userId), true);
});

test("turning it off, on either side, ends the visits", async () => {
  const { home, host } = await pair("off");
  const userId = await visit(home, host, await person(home));
  await later(host, "guest");
  assert.ok((await accept(home, host, { outgoing: false })).ok);
  await told(home);
  await told(host);
  assert.equal(await inside(host, userId), false);

  const back = await pair("off2");
  const second = await visit(back.home, back.host, await person(back.home));
  assert.ok((await turnPeople(back.host.at.sql, actor, false, effects)).ok);
  assert.equal(await inside(back.host, second), false);
  assert.deepEqual(await homes(back.host.at.sql), []);
  // And the others stop seeing it.
  await told(back.host);
  await told(back.home);
  assert.equal((await peerOf(back.home, back.host))?.introduced, false);
});

test("without the introduction, or without the Hub, nobody comes in nor stays", async () => {
  const { home, host } = await pair("split");
  const who = await person(home);
  const userId = await visit(home, host, who);
  assert.ok((await separate(central.sql, actor, home.id, host.id)).ok);
  await told(host);
  assert.equal(await inside(host, userId), false);
  assert.equal((await setOut(host.at.sql, { instanceId: host.id }, home.id)).ok, false);

  const revoked = await pair("split2");
  const second = await visit(revoked.home, revoked.host, await person(revoked.home));
  await decide(revoked.home.id, "revoked");
  await told(revoked.host);
  assert.equal(await inside(revoked.host, second), false);

  // A Hub that says nothing for a day.
  const silent = await pair("split3");
  await silent.host.at.sql`update federation_peer set renewed_at = now() - interval '25 hours'`;
  assert.deepEqual(await homes(silent.host.at.sql), []);
  assert.equal((await peerOf(silent.host, silent.home))?.stale, true);
  await told(silent.host);
  assert.equal((await homes(silent.host.at.sql)).length, 1);
});

test("a Hub cannot put another key in the place of the one that was accepted", async () => {
  const { home, host } = await pair("swap");
  const userId = await visit(home, host, await person(home));
  // What a Hub that lies would hand over: a card of its making, well signed by its own key.
  const hub = await readIdentity(central.sql, central.dir);
  const { key } = hub as Extract<typeof hub, { state: "ready" }>;
  const card = await signStatement(
    key,
    "card",
    JSON.stringify({
      instanceId: home.id,
      name: "Sede swap-a",
      url: "https://evil.test",
      publicKey: key.publicKey,
      at: Math.floor(Date.now() / 1000),
    }),
  );
  await central.sql`update federation_card set card = ${card} where instance_id = ${home.id}`;
  await told(host);
  const peer = (await peerOf(host, home))!;
  assert.equal(peer.keyChanged, true);
  assert.deepEqual(await homes(host.at.sql), []);
  assert.equal((await setOut(host.at.sql, { instanceId: host.id }, home.id)).ok, false);
  // Nor end the visits it did not open.
  await central.sql`
    insert into federation_post (id, from_id, to_id, token) values (${crypto.randomUUID()}, ${home.id},
      ${host.id}, ${await signStatement(
        key,
        "ending",
        JSON.stringify({
          iss: home.id,
          aud: host.id,
          id: crypto.randomUUID(),
          sub: null,
          at: Math.floor(Date.now() / 1000) + 10,
        }),
      )})
  `;
  await told(host);
  assert.equal(await inside(host, userId), true);
  // With the true card again there was nothing to accept; with another one, compared, there is.
  await told(home);
  await told(host);
  assert.equal((await homes(host.at.sql)).length, 1);
  await host.at.sql`update federation_peer set public_key = ${key.publicKey}`;
  assert.deepEqual(await homes(host.at.sql), []);
  assert.ok((await accept(host, home, { incoming: true, approval: false })).ok);
  assert.equal((await homes(host.at.sql)).length, 1);
});

test("a key that follows from the accepted one goes on without asking", async () => {
  const { home, host } = await pair("rotate");
  assert.ok((await rotateNodeKey(home.at.sql, actor, { dir: home.at.dir })).ok);
  await told(home);
  await told(home);
  await told(host);
  const peer = (await peerOf(host, home))!;
  assert.equal(peer.keyChanged, false);
  await told(home);
  await visit(home, host, await person(home));
});

test("a letter only goes to whom the Hub introduced", async () => {
  const { home, host } = await pair("post");
  const stranger = await place("post-c");
  for (const to of [stranger.id, crypto.randomUUID()])
    await home.at.sql`
      insert into federation_letter (id, to_id, kind, at) values (${crypto.randomUUID()}, ${to}, 'ending', 1)
    `;
  await told(home);
  assert.deepEqual(
    await central.sql`select 1 from federation_post where from_id = ${home.id} and to_id <> ${host.id}`,
    [],
  );
});

test("the Hub is one more instance", async () => {
  const hub: Place = { at: central, id: await idOf(central), url: "https://hub.test" };
  await central.sql`update federation_self set name = 'Central'`;
  process.env.BETTER_AUTH_URL = hub.url;
  assert.ok((await turnPeople(central.sql, actor, true, effects)).ok);
  await told(hub);
  const host = await place("withhub");
  assert.deepEqual(await introduce(central.sql, actor, hub.id, host.id), { ok: true });
  await told(hub);
  await told(host);
  assert.ok((await accept(hub, host, { outgoing: true })).ok);
  assert.ok((await accept(host, hub, { incoming: true, approval: false })).ok);
  const who = await person(hub, "Eva");
  const userId = await visit(hub, host, who);
  await later(host, "guest");
  assert.ok((await stopTravel(central.sql, who.id, host.id)).ok);
  await told(hub);
  await told(host);
  assert.equal(await inside(host, userId), false);
});

test("what is not understood of the people does not stop the rest", () => {
  const read = answerSchema.shape.people.parse({ digest: 1 });
  assert.equal(read, undefined);
});
