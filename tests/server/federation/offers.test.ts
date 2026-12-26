import assert from "node:assert/strict";
import { test } from "node:test";
import {
  offerName,
  OFFERS_WAITING,
  offerSchema,
  offerTitle,
  REFERENCES_WAITING,
} from "../../../src/domain/federation/offers.ts";
import { cardSchema } from "../../../src/domain/federation/people.ts";

import { readIdentity } from "../../../src/server/federation/identity.ts";
import { keyFromSeed } from "../../../src/server/federation/instance-key.ts";
import { rotateNodeKey } from "../../../src/server/federation/node.ts";
import {
  offerPlaces,
  offersRefused,
  openOffer,
  sendOffers,
  shownOffers,
  tendOffers,
  withdrawOffer,
} from "../../../src/server/federation/offers.ts";
import {
  hideReference,
  openReference,
  remoteShares,
  stopReferences,
} from "../../../src/server/federation/references.ts";
import { seal, sealKeyOf, sealMark, unseal } from "../../../src/server/federation/sealing.ts";
import { signStatement } from "../../../src/server/federation/signing.ts";
import { peopleState } from "../../../src/server/federation/visits.ts";
import { savePeer, turnPeople } from "../../../src/server/federation/peers.ts";
import { actor, beat, central, closedOut, direct, down, effects, heard, rung } from "./bench.ts";
import { introduce } from "../../../src/server/federation/introductions.ts";
import {
  accept,
  comes,
  journey,
  pair,
  person,
  place,
  type Place,
  told,
  visit,
} from "./people-bench.ts";

/** Sharing between instances (docs/FEDERATION-SHARING-DESIGN.md, 11), without its screens. */

let made = 0;
/** Somebody of the host who may share outside, with something shared with nobody. */
async function owner(host: Place, name = "Beatriz") {
  const { sql } = host.at;
  const id = `owner-${++made}`;
  await sql`insert into "user" (id, name, email, "emailVerified") values (${id}, ${name}, ${`${id}@x.test`}, true)`;
  await sql`insert into app_role (id, name) values ('shares', 'Comparte') on conflict do nothing`;
  await sql`
    insert into app_permission (key, label, description, area)
    values ('federation.share', 'x', 'x', 'x') on conflict do nothing
  `;
  await sql`
    insert into app_role_permission (role_id, permission_key)
    values ('shares', 'federation.share'), ('shares', 'notes.share') on conflict do nothing
  `;
  await sql`insert into app_user_role (user_id, role_id, login_name) values (${id}, 'shares', ${id})`;
  return { id, name };
}
type Owner = Awaited<ReturnType<typeof owner>>;
async function shared(host: Place, who: Owner, title = "Contrato de obra") {
  const id = `share-${++made}`;
  await host.at.sql`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    values (${id}, ${who.id}, 'document', ${`doc-${id}`}, ${title}, 'shared', 'read')
  `;
  return id;
}
const offer = (
  host: Place,
  home: Place,
  who: Owner,
  shareId: string,
  login: string,
  at: number | null = null,
) =>
  sendOffers(host.at.sql, {
    shareId,
    sender: who,
    offers: [{ instanceId: home.id, login }],
    expiresAt: at,
  });
/** What one says reaches the other, and its answer comes back. */
async function crosses(from: Place, to: Place) {
  for (const one of [from, to, to, from]) await told(one);
}
const listOf = async (home: Place, userId: string) =>
  (await remoteShares(home.at.sql, userId)).flatMap((item) => item.items);
const lettersOf = (site: Place) =>
  site.at.sql<{ kind: string }>`select kind from federation_letter where kind <> 'ended'`;
const reads = async (host: Place, userId: string, shareId: string) =>
  (await host.at.sql`select 1 from share_grant where user_id = ${userId} and share_id = ${shareId}`)
    .length === 1;
const events = async (site: Place, operation: string) =>
  site.at.sql<{ correlation_id: string; reason: string; resource: string; actor: string }>`
    select correlation_id, reason, resource, actor from federation_event
    where operation = ${operation} order by seq
  `;
const again = (site: Place) =>
  site.at.sql`update federation_letter set sent_at = now() - interval '1 hour'`;

test("somebody who was never there gets it, opens it and is known by name", async () => {
  const { home, host } = await pair("offer");
  const ana = await person(home);
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  assert.deepEqual(await offerPlaces(host.at.sql), [
    { id: home.id, name: "Sede offer-a", ready: true, agents: false },
  ]);
  rung.length = 0;
  heard.length = 0;
  await offer(host, home, bea, shareId, ` @${ana.login.toUpperCase()} `);
  await crosses(host, home);

  const [item] = await listOf(home, ana.id);
  assert.equal(item?.title, "Contrato de obra");
  assert.equal(item?.by, "Beatriz");
  assert.deepEqual(rung, [
    {
      kind: "share",
      userId: ana.id,
      actor: "Beatriz · Sede offer-b",
      title: "Contrato de obra",
      target: { href: `/federation/to?instance=${host.id}&offer=${item!.id}` },
    },
  ]);
  assert.deepEqual(await lettersOf(host), []);
  // What went through the Hub says neither what nor who.
  const passed = heard
    .flatMap((message) => message.split(".").slice(0, 2))
    .map((part) => Buffer.from(part, "base64url").toString("utf8"))
    .join("\n");
  assert.ok(passed.includes("letters"));
  const opened = passed.replace(/[A-Za-z0-9_-]{40,}/g, (part) =>
    Buffer.from(part, "base64url").toString("utf8"),
  );
  for (const secret of ["Contrato", "Beatriz", ana.login]) {
    assert.ok(!passed.includes(secret), secret);
    assert.ok(!opened.includes(secret), secret);
  }

  const there = await openReference(
    home.at.sql,
    { instanceId: home.id },
    ana.id,
    host.id,
    item!.id,
  );
  assert.ok(there.ok);
  assert.equal(there.url, `${host.url}/federation/open?home=${home.id}&offer=${item!.id}`);
  const arrival = await comes(host, await journey(home, host, ana, undefined, { offer: item!.id }));
  assert.equal(arrival.state, "in");
  assert.deepEqual((arrival as { open?: unknown }).open, { share: shareId });
  const { userId } = arrival as { userId: string };
  assert.ok(await reads(host, userId, shareId));
  assert.equal(await openOffer(host.at.sql, userId, item!.id, effects), shareId);
  assert.deepEqual(
    [rung.at(-1)?.kind, rung.at(-1)?.userId, rung.at(-1)?.actor],
    ["taken", bea.id, "Ana Pérez · Sede offer-a"],
  );
  // Written on both sides with the same number, and never what it is.
  for (const [site, operation] of [
    [host, "offer.send"],
    [home, "offer.receive"],
    [host, "offer.take"],
  ] as const) {
    const [event] = await events(site, operation);
    assert.equal(event?.correlation_id, item!.id, operation);
    assert.ok(!JSON.stringify(event).includes("Contrato"));
  }
  const counted = (await peopleState(host.at.sql)).peers.find((peer) => peer.id === home.id);
  assert.equal(counted?.shared, 1);
  // What was written to find them is not kept once it is known who they are.
  assert.deepEqual(await host.at.sql`select login from federation_offer`, [{ login: "" }]);
});

test("a user that is not there looks from the host like one that is", async () => {
  const { home, host } = await pair("blind");
  const ana = await person(home);
  const stays = await person(home, "Luis");
  await home.at.sql`insert into app_role (id, name) values ('stays', 'Se queda')`;
  await home.at.sql`update app_user_role set role_id = 'stays' where user_id = ${stays.id}`;
  const bea = await owner(host);
  rung.length = 0;
  const seen: string[] = [];
  for (const login of [ana.login, "nobody.at.all", stays.login]) {
    const shareId = await shared(host, bea);
    const from = heard.length;
    await offer(host, home, bea, shareId, login);
    await crosses(host, home);
    const [state] = await shownOffers(host.at.sql, shareId);
    seen.push(
      JSON.stringify([
        { ...state, id: "", login: "" },
        (await lettersOf(host)).length,
        heard.length - from,
        // What the home says, to the letter: hearing it, and answering.
        heard.slice(from + 1, -1).map((message) => message.length),
      ]),
    );
  }
  assert.equal(new Set(seen).size, 1, seen.join("\n"));
  assert.equal(rung.length, 1);
  assert.deepEqual(
    (await events(home, "offer.receive")).map((event) => event.reason),
    ["", "unknown user", "unknown user"],
  );
  // The home writes that something came, and not for whom.
  assert.ok(!JSON.stringify(await events(home, "offer.receive")).includes("nobody"));
});

test("only whom it was for takes it, and only once", async () => {
  const { home, host } = await pair("mine");
  const other = await place("mine-c");
  assert.deepEqual(await introduce(central.sql, actor, other.id, host.id), { ok: true });
  await told(other);
  await told(host);
  await accept(other, host, { outgoing: true });
  await accept(host, other, { incoming: true, approval: false });
  const [ana, luis, eve] = [
    await person(home),
    await person(home, "Luis"),
    await person(other, "Eva"),
  ];
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  await offer(host, home, bea, shareId, ana.login);
  await crosses(host, home);
  const [item] = await listOf(home, ana.id);

  // Another one of the same instance, whose token does not have it, with its number.
  const byLuis = await comes(host, await journey(home, host, luis, undefined, { offer: item!.id }));
  assert.deepEqual((byLuis as { open: unknown }).open, null);
  // Somebody of a third instance, that puts it in its token.
  await other.at.sql`
    insert into federation_remote_reference (instance_id, offer_id, user_id, kind)
    values (${host.id}, ${item!.id}, ${eve.id}, 'document')
  `;
  const byEve = await comes(host, await journey(other, host, eve, undefined, { offer: item!.id }));
  assert.equal(byEve.state, "in");
  assert.deepEqual((byEve as { open: unknown }).open, null);
  assert.equal((await host.at.sql`select 1 from share_grant`).length, 0);

  const userId = await visit(home, host, ana);
  assert.ok(await reads(host, userId, shareId));
  // Taken: whoever brings the same one again gets nothing with it.
  await home.at.sql`update federation_remote_reference set user_id = ${luis.id}`;
  const luisThere = await visit(home, host, luis);
  assert.equal(await reads(host, luisThere, shareId), false);
});

test("whoever is new still waits to be approved, and takes it afterwards", async () => {
  const { home, host } = await pair("wait", { approval: true });
  const ana = await person(home);
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  await offer(host, home, bea, shareId, ana.login);
  await crosses(host, home);
  assert.equal((await comes(host, await journey(home, host, ana))).state, "waiting");
  assert.equal((await shownOffers(host.at.sql, shareId))[0]?.state, "sent");
  await host.at.sql`update federation_guest set state = 'admitted'`;
  assert.ok(await reads(host, await visit(home, host, ana), shareId));
});

test("whoever was there already is told of what they are given, and of what is taken away", async () => {
  const { home, host } = await pair("known");
  const ana = await person(home);
  const userId = await visit(home, host, ana);
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  const { sql } = host.at;
  const give = () =>
    sql`insert into share_grant (share_id, user_id, granted_at) values (${shareId}, ${userId}, 1)`;
  await give();
  await crosses(host, home);
  const [item] = await listOf(home, ana.id);
  assert.equal(item?.title, "Contrato de obra");
  assert.equal(await openOffer(sql, userId, item!.id, effects), shareId);
  // Nothing changes, nothing is told again.
  await crosses(host, home);
  assert.equal((await events(host, "offer.send")).length, 1);

  // Whoever takes it away does not have to say it.
  await sql`delete from share_grant`;
  assert.equal(await openOffer(sql, userId, item!.id, effects), null);
  await crosses(host, home);
  assert.deepEqual(await listOf(home, ana.id), []);
  const [left] = await home.at.sql`select title, shared_by from federation_remote_reference`;
  assert.deepEqual(left, { title: "", shared_by: "" });

  // Given again, classified, and back.
  await give();
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, 1);
  closedOut.add(`doc-${shareId}`);
  const [second] = await listOf(home, ana.id);
  assert.equal(await openOffer(sql, userId, second!.id, effects), null);
  await crosses(host, home);
  assert.deepEqual(await listOf(home, ana.id), []);
  closedOut.clear();
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, 1);
  // And with the share itself.
  await sql`delete from share_item where id = ${shareId}`;
  await crosses(host, home);
  assert.deepEqual(await listOf(home, ana.id), []);
});

test("one that nobody took is of no use once it is withdrawn, or its reason is gone", async () => {
  const { home, host } = await pair("gone");
  const ana = await person(home);
  const { sql } = host.at;
  const ways: Record<string, (who: Owner, shareId: string) => Promise<unknown>> = {
    withdrawn: async (_, shareId) => {
      const [shown] = await shownOffers(sql, shareId);
      assert.deepEqual(await withdrawOffer(sql, shareId, shown!.id, "Bea"), { ok: true });
    },
    dated: (_, shareId) =>
      sql`update federation_offer set expires_at = 5 where share_id = ${shareId}`,
    old: (_, shareId) =>
      sql`update federation_offer set created_at = now() - interval '31 days' where share_id = ${shareId}`,
    classified: async (_, shareId) => closedOut.add(`doc-${shareId}`),
    private: (_, shareId) => sql`delete from share_item where id = ${shareId}`,
    "without the permission": (who) =>
      sql`update app_user_role set role_id = 'miembro' where user_id = ${who.id}`,
    "without its owner": (who) => sql`delete from "user" where id = ${who.id}`,
  };
  for (const [way, end] of Object.entries(ways)) {
    const who = await owner(host);
    const shareId = await shared(host, who);
    await offer(host, home, who, shareId, ana.login);
    await crosses(host, home);
    const [item] = await listOf(home, ana.id);
    assert.ok(item, way);
    await end(who, shareId);
    // At once, without waiting for a letter.
    const arrival = await comes(
      host,
      await journey(home, host, ana, undefined, { offer: item.id }),
    );
    assert.equal((arrival as { open?: unknown }).open, null, way);
    assert.equal((await sql`select 1 from share_grant`).length, 0, way);
    await crosses(host, home);
    assert.deepEqual(await listOf(home, ana.id), [], way);
    const [state] = await sql<{
      state: string;
    }>`select state from federation_offer where id = ${item.id}`;
    assert.equal(state?.state, way === "withdrawn" ? "withdrawn" : "ended", way);
  }
  // Somebody else's is not theirs to withdraw.
  const who = await owner(host);
  const [one, two] = [await shared(host, who), await shared(host, who)];
  await offer(host, home, who, one, ana.login);
  const [shown] = await shownOffers(sql, one);
  assert.equal((await withdrawOffer(sql, two, shown!.id, "x")).ok, false);
});

test("the limits, and what is not sent", async () => {
  const { home, host } = await pair("limits");
  const ana = await person(home);
  const bea = await owner(host);
  const { sql } = host.at;
  const to = (login: string, instanceId = home.id) => [{ instanceId, login }];
  for (const wrong of ["", "  ", "two words", "a".repeat(81), "ñ".repeat(41), "a\u202eb"])
    assert.match((await offersRefused(sql, bea.id, to(wrong)))!, /usuario/, wrong);
  assert.match((await offersRefused(sql, bea.id, to("ana", crypto.randomUUID())))!, /no recibe/);
  assert.equal(await offersRefused(sql, bea.id, to("ana")), null);

  const ids: string[] = [];
  for (let n = 0; n < OFFERS_WAITING; n++) {
    ids.push(await shared(host, bea, `Título ${n}`));
    await offer(host, home, bea, ids[n]!, ana.login);
  }
  assert.match((await offersRefused(sql, bea.id, to("ana")))!, /Como mucho 50/);
  // The same twice is one.
  await offer(host, home, bea, ids[0]!, ana.login.toUpperCase());
  assert.equal((await sql`select 1 from federation_offer`).length, OFFERS_WAITING);
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, REFERENCES_WAITING);
  // The host is answered the same for those that did not fit.
  assert.deepEqual(await lettersOf(host), []);

  // The one they open goes first in the token, whatever its age.
  const items = await listOf(home, ana.id);
  const last = items.at(-1)!;
  await openReference(home.at.sql, { instanceId: home.id }, ana.id, host.id, last.id);
  const { token } = await journey(home, host, ana);
  assert.ok(token.length < 4000);
  const brought = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as {
    offers: string[];
  };
  assert.equal(brought.offers.length, 20);
  assert.equal(brought.offers[0], last.id);
});

test("the person takes one out of their list, or wants nothing more from there", async () => {
  const { home, host } = await pair("quiet");
  const ana = await person(home);
  const luis = await person(home, "Luis");
  const bea = await owner(host);
  const [one, two] = [await shared(host, bea, "Uno"), await shared(host, bea, "Dos")];
  await offer(host, home, bea, one, ana.login);
  await crosses(host, home);
  const [item] = await listOf(home, ana.id);
  // Another person cannot open it nor hide it.
  const byLuis = await openReference(
    home.at.sql,
    { instanceId: home.id },
    luis.id,
    host.id,
    item!.id,
  );
  assert.equal(byLuis.ok, false);
  await hideReference(home.at.sql, luis.id, host.id, item!.id);
  assert.equal((await listOf(home, ana.id)).length, 1);
  await hideReference(home.at.sql, ana.id, host.id, item!.id);
  assert.deepEqual(await listOf(home, ana.id), []);
  // The same letter again does not bring it back, nor rings.
  rung.length = 0;
  await host.at.sql`
    insert into federation_letter (id, to_id, kind, offer_id, at)
    values (gen_random_uuid(), ${home.id}, 'offer', ${item!.id}, ${Math.floor(Date.now() / 1000)})
  `;
  await crosses(host, home);
  assert.deepEqual([await listOf(home, ana.id), rung], [[], []]);

  await stopReferences(home.at.sql, ana.id, host.id, true);
  await offer(host, home, bea, two, ana.login);
  await crosses(host, home);
  assert.deepEqual([await listOf(home, ana.id), rung], [[], []]);
  assert.equal((await remoteShares(home.at.sql, ana.id))[0]?.stopped, true);
  assert.equal((await shownOffers(host.at.sql, two))[0]?.state, "sent");
  await stopReferences(home.at.sql, ana.id, host.id, false);
  assert.deepEqual(await remoteShares(home.at.sql, ana.id), []);
});

test("what another instance or the Hub makes up is not believed", async () => {
  const { home, host } = await pair("false");
  const ana = await person(home);
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  const self = await readIdentity(host.at.sql, host.at.dir);
  assert.equal(self?.state, "ready");
  const key = (self as { key: Parameters<typeof signStatement>[0] }).key;
  const [peer] = await host.at.sql<{ seal_key: string }>`select seal_key from federation_peer`;
  const now = Math.floor(Date.now() / 1000);
  const send = async (
    change: Record<string, unknown> = {},
    inside: Record<string, unknown> = {},
    by = key,
    sealKey = peer!.seal_key,
  ) => {
    const id = crypto.randomUUID();
    const number = (change.offer as string) ?? crypto.randomUUID();
    const sealed = await seal(
      sealKey,
      JSON.stringify({
        mark: sealMark(host.id, number),
        kind: "document",
        title: "Falso",
        by: "Nadie",
        login: ana.login,
        ...inside,
      }),
    );
    const letter = { iss: host.id, aud: home.id, id, offer: number, at: now, sealed, ...change };
    await central.sql`
      insert into federation_post (id, from_id, to_id, token)
      values (${id}, ${host.id}, ${home.id}, ${await signStatement(by, "offer", JSON.stringify(letter))})
    `;
    await told(home);
    return (await listOf(home, ana.id)).length;
  };
  const stranger = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
  assert.equal(await send({}, {}, stranger), 0, "the key of somebody else");
  assert.equal(await send({ aud: crypto.randomUUID() }), 0, "for another instance");
  assert.equal(await send({ iss: central.dir }), 0, "of another instance");
  assert.equal(
    await send({}, { mark: sealMark(home.id, crypto.randomUUID()) }),
    0,
    "of another offer",
  );
  assert.equal(await send({ at: now - 31 * 86_400 }), 0, "of long ago");
  assert.equal(await send({}, {}, key, sealKeyOf(stranger)), 0, "sealed for another");
  assert.equal(await send({}, { login: undefined }), 0, "for nobody");
  assert.equal(await send({}, { kind: "vault" }), 0, "of something else");
  assert.equal(await send(), 1, "and a good one is");

  // A withdrawal of an offer of somebody else does nothing; and one withdrawn does not come back.
  await offer(host, home, bea, shareId, ana.login);
  await told(host);
  const [post] = await central.sql<{ id: string; token: string }>`
    select id, token from federation_post where to_id = ${home.id}
  `;
  await crosses(home, host);
  assert.equal((await listOf(home, ana.id)).length, 2);
  const [shown] = await shownOffers(host.at.sql, shareId);
  await withdrawOffer(host.at.sql, shareId, shown!.id, "Bea");
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, 1);
  await central.sql`
    insert into federation_post (id, from_id, to_id, token)
    values (${post!.id}, ${host.id}, ${home.id}, ${post!.token})
  `;
  await told(home);
  assert.equal((await listOf(home, ana.id)).length, 1);
});

test("a title is text of one line and of a size, and the longest letter fits", async () => {
  assert.equal(offerTitle("  Uno\n\u202edos\u0000 \u2028tres "), "Uno dos tres");
  assert.equal([...offerTitle("ñ".repeat(300))].length, 120);
  const key = keyFromSeed(new Uint8Array(32).fill(7));
  const id = crypto.randomUUID();
  for (const letter of ["a", "ñ", "字", "😀", '"', "\\"]) {
    const sealed = await seal(
      sealKeyOf(key),
      JSON.stringify({
        mark: sealMark(id, id),
        kind: "portfolio",
        title: offerTitle(letter.repeat(300)),
        by: offerName(letter.repeat(300)),
        login: "a".repeat(80),
      }),
    );
    const whole = offerSchema.parse({ iss: id, aud: id, id, offer: id, at: 4_000_000_000, sealed });
    const token = await signStatement(key, "offer", JSON.stringify(whole));
    assert.ok(token.length <= 2000, `${letter}: ${token.length}`);
  }
  const text = await seal(sealKeyOf(key), "x");
  assert.equal(await unseal(key, text), "x");
  await assert.rejects(unseal(keyFromSeed(new Uint8Array(32).fill(8)), text));
  await assert.rejects(unseal(key, `${text.slice(0, -3)}AAA`));
});

test("a key that changes between writing and reading loses nothing", async () => {
  const { home, host } = await pair("turned");
  const ana = await person(home);
  const bea = await owner(host);
  await offer(host, home, bea, await shared(host, bea), ana.login);
  await told(host);
  assert.equal(
    (await rotateNodeKey(home.at.sql, actor, { dir: home.at.dir, transport: direct })).ok,
    true,
  );
  await told(home);
  // Sealed for the key of before: it is not answered, and it goes again for the new one.
  assert.deepEqual(await listOf(home, ana.id), []);
  assert.equal((await lettersOf(host)).length, 1);
  await told(host);
  await again(host);
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, 1);
  assert.deepEqual(await lettersOf(host), []);
});

test("an instance of before goes on signing in, and is offered nothing", async () => {
  const { home, host } = await pair("before");
  const ana = await person(home);
  const bea = await owner(host);
  await host.at.sql`update federation_peer set seal_key = null`;
  assert.deepEqual(await offerPlaces(host.at.sql), [
    { id: home.id, name: "Sede before-a", ready: false, agents: false },
  ]);
  assert.match(
    (await offersRefused(host.at.sql, bea.id, [{ instanceId: home.id, login: "ana" }]))!,
    /actualizar/,
  );
  const userId = await visit(home, host, ana);
  await host.at.sql`
    insert into share_grant (share_id, user_id, granted_at)
    values (${await shared(host, bea)}, ${userId}, 1)
  `;
  await tendOffers(host.at.sql, effects);
  assert.deepEqual(await lettersOf(host), []);
  // Its card has no such key and is as good; and ours, with one, is still a card for it.
  const card = { instanceId: home.id, name: "A", url: "https://a.test", at: 1 };
  const publicKey = "a".repeat(43);
  assert.equal(cardSchema.parse({ ...card, publicKey }).sealKey, undefined);
});

test("without the Hub what was given goes on, and what is taken away stops", async () => {
  const { home, host } = await pair("alone");
  const ana = await person(home);
  const bea = await owner(host);
  const shareId = await shared(host, bea);
  await offer(host, home, bea, shareId, ana.login);
  await crosses(host, home);
  const [item] = await listOf(home, ana.id);
  await beat(home.at, down);
  await beat(host.at, down);
  const there = await openReference(
    home.at.sql,
    { instanceId: home.id },
    ana.id,
    host.id,
    item!.id,
  );
  assert.equal(there.ok, true);
  const arrival = await comes(host, await journey(home, host, ana, undefined, { offer: item!.id }));
  assert.deepEqual((arrival as { open?: unknown }).open, { share: shareId });
  await host.at.sql`delete from share_grant`;
  const { userId } = arrival as { userId: string };
  assert.equal(await openOffer(host.at.sql, userId, item!.id, effects), null);
});

test("who does not take part shows nothing and keeps nothing", async () => {
  const { home, host } = await pair("off");
  const ana = await person(home);
  const bea = await owner(host);
  await offer(host, home, bea, await shared(host, bea), ana.login);
  await crosses(host, home);
  assert.equal((await listOf(home, ana.id)).length, 1);
  // Not accepted any more: it does not arrive, nor is it shown.
  const [peer] = (await peopleState(home.at.sql)).peers;
  await savePeer(home.at.sql, actor, { ...peer!, outgoing: false, incoming: false }, effects);
  assert.deepEqual(await remoteShares(home.at.sql, ana.id), []);
  await offer(host, home, bea, await shared(host, bea), ana.login);
  await crosses(host, home);
  assert.equal((await home.at.sql`select 1 from federation_remote_reference`).length, 1);
  assert.equal((await events(home, "offer.receive")).at(-1)?.reason, "not accepted");
  // The account goes, and its references with it.
  await home.at.sql`delete from "user" where id = ${ana.id}`;
  assert.equal((await home.at.sql`select 1 from federation_remote_reference`).length, 0);
  await turnPeople(host.at.sql, actor, false, effects);
  assert.deepEqual(await offerPlaces(host.at.sql), []);
});
