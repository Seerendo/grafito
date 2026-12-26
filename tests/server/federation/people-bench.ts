import assert from "node:assert/strict";

import { readIdentity } from "../../../src/server/federation/identity.ts";
import { introduce } from "../../../src/server/federation/introductions.ts";
import {
  guestRoleOf,
  savePeer,
  tendOwnPeople,
  turnPeople,
} from "../../../src/server/federation/peers.ts";

import {
  arrive,
  depart,
  type Going,
  type MakeAccount,
  peopleState,
  setOut,
} from "../../../src/server/federation/visits.ts";
import { actor, beat, central, effects, linked, type Site } from "./bench.ts";

/** For the tests of people and of what is shared with them: instances that were introduced. */

export type Place = { at: Site; id: string; url: string };

/** Each instance says its own address, and here they are all in one process. */
export async function told({ at, url }: Place) {
  process.env.BETTER_AUTH_URL = url;
  if (at === central) await tendOwnPeople(at.sql, effects, at.dir);
  else await beat(at);
}
export async function place(name: string): Promise<Place> {
  const { at, id } = await linked(name);
  await at.sql`update federation_self set name = ${`Sede ${name}`}`;
  const made = { at, id, url: `https://${name}.test` };
  process.env.BETTER_AUTH_URL = made.url;
  assert.deepEqual(await turnPeople(at.sql, actor, true, effects), { ok: true });
  await told(made);
  return made;
}
export const peerOf = async (here: Place, there: Place) =>
  (await peopleState(here.at.sql)).peers.find((peer) => peer.id === there.id);

export type Choice = Partial<Parameters<typeof savePeer>[2]>;
export async function accept(here: Place, there: Place, choice: Choice) {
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
      agents: false,
      ...choice,
    },
    effects,
  );
}
/** Two instances that were introduced: people of the first go to the second. */
export async function pair(name: string, choice: Choice = {}) {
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
export async function person(home: Place, name = "Ana Pérez") {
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
export const makeAccount =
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

export type Who = Awaited<ReturnType<typeof person>>;
/** Out of the host with its cookie, and out of home with a token. */
export async function journey(
  home: Place,
  host: Place,
  who: Who,
  now = Date.now(),
  going: Going = {},
) {
  const left = await setOut(host.at.sql, { instanceId: host.id }, home.id, now, going);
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
export type Brought = { token: string; state: string; cookie: string };
export const comes = (host: Place, brought: Brought, now?: number) =>
  arrive(
    host.at.sql,
    { instanceId: host.id },
    brought,
    { makeAccount: makeAccount(host), effects },
    now,
  );
export async function visit(home: Place, host: Place, who: Who) {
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
export const inside = async (host: Place, userId: string) =>
  (await host.at.sql`select 1 from "session" where "userId" = ${userId}`).length > 0;
export const refused = (error: string) => ({ state: "refused", error });
/** A second later, so that what ends then is not of the same one. */
export const later = (site: Place, table: "guest" | "subject") =>
  table === "guest"
    ? site.at.sql`update federation_guest set token_at = token_at - 5`
    : site.at.sql`update federation_subject set ended_at = ended_at - 5`;
