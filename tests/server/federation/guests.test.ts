import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  GUEST_PERMISSIONS,
  GUEST_START,
  guestName,
  guestRole,
} from "../../../src/domain/federation/guests.ts";
import { WITHIN_REACH } from "../../../src/domain/federation/capabilities.ts";

import { site } from "./bench.ts";
import { closeDatabase, loadFunctions, person, sql as real } from "../server-functions.ts";

/** What somebody of another instance may not do, whatever the screens say (server/guests.ts). */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";

const load = async <T>(name: string) => (await loadFunctions(`${name}.ts`)) as unknown as T;
const { findable, isGuest, sightOf } =
  await load<typeof import("../../../src/server/guests.ts")>("guests");
const { peopleAllowed } = await load<typeof import("../../../src/server/people.ts")>("people");
const { searchSubjects } = await load<typeof import("../../../src/server/calendar.ts")>("calendar");
const { createGroup, openDirect } =
  await load<typeof import("../../../src/server/chat.ts")>("chat");
const { createCall } = await load<typeof import("../../../src/server/calls.ts")>("calls");
const { personChoices } =
  await load<typeof import("../../../src/server/table-refs.ts")>("table-refs");
const { runWorkspaceOwner, shareCandidates, shareOrgCandidates } =
  await load<typeof import("../../../src/server/share.ts")>("share");
const { createToken, resolveToken } =
  await load<typeof import("../../../src/server/api-tokens.ts")>("api-tokens");
const { guestRoleOf } =
  await load<typeof import("../../../src/server/federation/peers.ts")>("federation/peers");
const { assertLease } = await load<typeof import("../../../src/server/lease.ts")>("lease");
const { userLimit } = await load<typeof import("../../../src/server/space.ts")>("space");
after(closeDatabase);

const origin = crypto.randomUUID();
const role = guestRole(origin);

async function place(name: string) {
  const { sql, db } = await site(name);
  for (const [id, shown] of [
    ["ana", "Ana López"],
    ["luis", "Luis López"],
    ["eva", "Eva López"],
    ["guest", "Leo López · Sede A"],
  ])
    await sql`
      insert into "user" (id, name, email, "emailVerified")
      values (${id}, ${shown}, ${`${id}@x.test`}, true)
    `;
  assert.equal(await guestRoleOf(sql, { instance_id: origin, name: "Sede A" }), role);
  for (const id of ["ana", "luis", "eva"])
    await sql`insert into app_user_role (user_id, role_id, login_name) values (${id}, 'miembro', ${id})`;
  await sql`
    insert into app_user_role (user_id, role_id, login_name, source)
    values ('guest', ${role}, 'leo', 'federation')
  `;
  return { sql, db };
}

test("their role allows only what is in the list, in the database too", async () => {
  const { sql } = await place("limit");
  const all = await sql<{ key: string }>`select key from app_permission`;
  assert.ok(all.length > GUEST_PERMISSIONS.length);
  for (const { key } of all) {
    const give = sql`
      insert into app_role_permission (role_id, permission_key) values (${role}, ${key})
      on conflict do nothing
    `;
    if (GUEST_PERMISSIONS.includes(key)) await give;
    else await assert.rejects(give, /guest_role_limit/, key);
  }
  // Nothing that would work without a session, share something or reach the administration.
  for (const key of ["api.use", "notes.share", "notes.export", "mailbox.use", "git.sync"])
    assert.ok(!GUEST_PERMISSIONS.includes(key));
  assert.ok(GUEST_START.every((key) => GUEST_PERMISSIONS.includes(key)));
  assert.ok(GUEST_PERMISSIONS.every((key) => WITHIN_REACH.has(key)));
});

test("they have that role and nobody else does", async () => {
  const { sql } = await place("role");
  await assert.rejects(
    sql`update app_user_role set role_id = 'admin' where user_id = 'guest'`,
    /guest_role_only/,
  );
  await assert.rejects(
    sql`update app_user_role set source = 'local' where user_id = 'guest'`,
    /guest_role_only/,
  );
  await assert.rejects(
    sql`update app_user_role set role_id = ${role} where user_id = 'ana'`,
    /guest_role_only/,
  );
  assert.equal(await isGuest(sql, "guest"), true);
  assert.equal(await isGuest(sql, "ana"), false);
});

test("a role of that name that was there before is left alone", async () => {
  const { sql } = await site("named");
  await sql`insert into app_role (id, name) values ('r-1', 'Personas de Sede A')`;
  const id = await guestRoleOf(sql, { instance_id: origin, name: "Sede A" });
  const [made] = await sql<{ name: string }>`select name from app_role where id = ${id}`;
  assert.equal(made!.name, `Personas de Sede A (${origin.slice(0, 8)})`);
  // What its administrators took from it does not come back.
  await sql`delete from app_role_permission where role_id = ${id}`;
  await guestRoleOf(sql, { instance_id: origin, name: "Sede A" });
  assert.deepEqual(await sql`select 1 from app_role_permission where role_id = ${id}`, []);
});

async function share(sql: Awaited<ReturnType<typeof place>>["sql"]) {
  await sql`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    values ('s', 'ana', 'document', 'd', 'Nota', 'shared', 'read')
  `;
}

test("they run nothing: whoever is made administrator of a share only edits it", async () => {
  const { sql } = await place("runs");
  await share(sql);
  for (const who of ["guest", "luis"])
    await sql`
      insert into share_grant (share_id, user_id, access, granted_at) values ('s', ${who}, 'read', 0)
    `;
  await sql`update share_grant set access = 'admin'`;
  const given = await sql<{ user_id: string; access: string }>`
    select user_id, access from share_grant order by user_id
  `;
  assert.deepEqual(given, [
    { user_id: "guest", access: "edit" },
    { user_id: "luis", access: "admin" },
  ]);
  const level = async (who: string, granted: string) =>
    (
      await sql<{ level: number }>`
        select share_org_level('s', 'o', ${who}, ${granted}, null) as level
      `
    )[0]!.level;
  assert.deepEqual([await level("guest", "admin"), await level("luis", "admin")], [2, 3]);
  assert.deepEqual([await level("guest", "read"), await level("luis", "edit")], [1, 2]);
  assert.equal(await runWorkspaceOwner(sql, "guest", "s"), null);
});

test("they find only who has something with them", async () => {
  const { sql } = await place("sight");
  assert.equal(await sightOf(sql, "ana"), null);
  const looks = async () => ({
    share: (await shareCandidates(sql, "guest", "lópez")).map((one) => one.id).sort(),
    chat: (await peopleAllowed(sql, "chat.use", "lópez", "guest")).sort(),
    calendar: (await searchSubjects(sql, "guest", "lópez")).map((one) => one.id).sort(),
    table: (await personChoices(sql, "guest", "lópez")).length,
  });
  assert.deepEqual(await looks(), { share: [], chat: [], calendar: [], table: 0 });
  await assert.rejects(openDirect(sql, { id: "guest", name: "Leo" }, "ana"));

  await share(sql);
  await sql`insert into share_grant (share_id, user_id, granted_at) values ('s', 'guest', 0)`;
  await sql`insert into app_org (id, name) values ('o', 'López y Cía.'), ('p', 'López e Hijos')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o', 'guest'), ('o', 'luis')`;
  const found = await looks();
  assert.deepEqual(found.share, ["ana", "luis"]);
  assert.deepEqual(found.chat, ["ana", "luis"]);
  assert.deepEqual(found.calendar, ["ana", "luis", "o"]);
  assert.equal(found.table >= 2, true);
  assert.deepEqual(
    (await shareOrgCandidates(sql, "guest")).map((org) => org.id),
    ["o"],
  );
  assert.equal((await shareOrgCandidates(sql, "ana")).length, 2);
  assert.deepEqual(await findable(sql, "guest", ["ana", "eva"]), ["ana"]);
  assert.ok(await openDirect(sql, { id: "guest", name: "Leo" }, "ana"));
  await assert.rejects(openDirect(sql, { id: "guest", name: "Leo" }, "eva"));
  // Everybody else goes on finding everybody.
  assert.equal((await shareCandidates(sql, "eva", "lópez")).length, 3);
  assert.equal((await peopleAllowed(sql, "chat.use", "lópez", "eva")).length >= 2, true);
});

test("they talk to whom they find, and make no groups nor calls of their own", async () => {
  const { sql } = await place("groups");
  await share(sql);
  await sql`insert into share_grant (share_id, user_id, granted_at) values ('s', 'guest', 0)`;
  const guest = { id: "guest", name: "Leo" };
  assert.ok(await openDirect(sql, guest, "ana"));
  await assert.rejects(createGroup(sql, guest, { name: "X", people: ["ana"] }), /no crean grupos/);
  await assert.rejects(createCall(sql, guest, { name: "X" }), /desde una conversación/);
});

test("a token of theirs, if there were one, opens nothing", async () => {
  const { sql } = await place("token");
  const limits = { readOnly: false, surfaces: [], days: 0 };
  const of = async (who: string) =>
    resolveToken(sql, (await createToken(sql, who, "x", limits)).token);
  assert.equal((await of("ana"))?.userId, "ana");
  assert.equal(await of("guest"), null);
});

test("the visit ends when it ends, and they have no space of their own", async () => {
  const { sql } = await place("lease");
  assert.deepEqual(await userLimit(sql, "guest"), { bytes: 0, own: false });
  assert.notEqual((await userLimit(sql, "ana")).bytes, 0);
  const signsIn = (who: string) => sql`
    insert into "session" (id, "userId", token, "expiresAt", "updatedAt")
    values (gen_random_uuid()::text, ${who}, gen_random_uuid()::text, now() + interval '7 days', now())
  `;
  await signsIn("guest");
  await signsIn("ana");
  // Without a visit, an account of theirs opens nothing.
  assert.equal((await assertLease(sql, "guest")).ok, false);
  await sql`
    insert into federation_guest (id, instance_id, sub, name, user_id, state, until)
    values (gen_random_uuid(), ${origin}, gen_random_uuid(), 'Leo', 'guest', 'admitted',
      now() + interval '1 hour')
  `;
  assert.equal((await assertLease(sql, "guest")).ok, false);
  await signsIn("guest");
  assert.equal((await assertLease(sql, "guest")).ok, true);
  await sql`update federation_guest set until = now() - interval '1 second'`;
  assert.equal((await assertLease(sql, "guest")).ok, false);
  await sql`update federation_guest set until = now() + interval '1 hour', state = 'closed'`;
  await signsIn("guest");
  assert.equal((await assertLease(sql, "guest")).ok, false);
  assert.equal((await assertLease(sql, "ana")).ok, true);
});

test("the screens say no: their role, their account and their name", async () => {
  const [admin, session] = await Promise.all([
    loadFunctions("admin.functions.ts"),
    loadFunctions("session.functions.ts"),
  ]);
  await person("root", "admin");
  await real`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await person("local", "miembro");
  await guestRoleOf(real, { instance_id: origin, name: "Sede A" });
  await person("guest", role, { source: "federation" });
  await real`
    insert into federation_guest (id, instance_id, sub, name, user_id, state, until)
    values (gen_random_uuid(), ${origin}, gen_random_uuid(), 'Leo', 'guest', 'admitted',
      now() + interval '1 hour')
  `;
  const no = async (call: Promise<{ ok: boolean; error?: string }>, about: RegExp) => {
    const answer = await call;
    assert.equal(answer.ok, false);
    assert.match(answer.error ?? "", about);
  };
  const root = { as: "root" };
  const give = (key: string) =>
    admin.setRolePermission!({ ...root, data: { roleId: role, key, granted: true } });
  assert.equal((await give("chat.use")).ok, true);
  await no(give("notes.share"), /otras instancias/);
  await no(give("admin.access"), /otras instancias/);
  const form = { name: "X", username: "xx", email: "x@x.test" };
  await no(
    admin.createVaultUser!({ ...root, data: { ...form, roleId: role } }),
    /solo para su gente/,
  );
  await no(
    admin.updateVaultUser!({ ...root, data: { userId: "local", ...form, roleId: role } }),
    /solo para su gente/,
  );
  await no(
    admin.updateVaultUser!({ ...root, data: { userId: "guest", ...form, roleId: "miembro" } }),
    /es de otra instancia/,
  );
  await no(admin.resendVaultAccess!({ ...root, data: { userId: "guest" } }), /proveedor externo/);
  await no(admin.deleteRole!({ ...root, data: { id: role } }), /Hay usuarios/);
  await no(session.updateAccount!({ as: "guest", data: { name: "Ana" } }), /tu instancia/);
  assert.equal((await session.updateAccount!({ as: "local", data: { name: "Ana" } })).ok, true);
});

test("a link to a file ends with the visit of whoever has it", async () => {
  type Handlers = { GET(input: { request: Request; params: { id: string } }): Promise<Response> };
  const files = (await loadFunctions("../routes/api/files/$id.ts")) as unknown as {
    Route: { options: { server: { handlers: Handlers } } };
  };
  const { sharedTreeForUser } = await load<typeof import("../../../src/server/share.ts")>("share");
  await person("owner", "miembro");
  await person("other", "miembro");
  await guestRoleOf(real, { instance_id: origin, name: "Sede A" });
  await person("visitor", role, { source: "federation" });
  await real`
    insert into federation_guest (id, instance_id, sub, name, user_id, state, until)
    values (gen_random_uuid(), ${origin}, gen_random_uuid(), 'Leo', 'visitor', 'admitted',
      now() + interval '1 hour')
  `;
  await real`insert into vault_state (user_id, revision) values ('owner', 1)`;
  await real`
    insert into vault_doc (user_id, id, title, kind, content, file_name, file_mime, file_data,
      created_at, updated_at, rev)
    values ('owner', 'paper', 'Acta', 'file', '', 'acta.txt', 'text/plain', 'data:text/plain;base64,aG9sYQ==',
      1, 1, 1)
  `;
  await real`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    values ('s1', 'owner', 'document', 'paper', 'Acta', 'shared', 'read')
  `;
  for (const who of ["visitor", "other"])
    await real`insert into share_grant (share_id, user_id, granted_at) values ('s1', ${who}, 1)`;
  const linkOf = async (who: string) => {
    const tree = await sharedTreeForUser(real, who, "s1", true);
    return /\/api\/files\/paper\?[^"]+/.exec(tree!.body())![0];
  };
  const open = async (link: string) =>
    (
      await files.Route.options.server.handlers.GET({
        request: new Request(`https://b.test${link}`),
        params: { id: "paper" },
      })
    ).status;
  const [theirs, another] = [await linkOf("visitor"), await linkOf("other")];
  assert.notEqual(theirs, another);
  assert.deepEqual([await open(theirs), await open(another)], [200, 200]);
  await real`update federation_guest set until = now() where user_id = 'visitor'`;
  assert.deepEqual([await open(theirs), await open(another)], [403, 200]);
  // Back, but without the document, that somebody else still has.
  await real`update federation_guest set until = now() + interval '1 hour' where user_id = 'visitor'`;
  assert.equal(await open(theirs), 200);
  await real`delete from share_grant where user_id = 'visitor'`;
  assert.deepEqual([await open(theirs), await open(another)], [403, 200]);
});

test("nobody writes where they are from", () => {
  assert.equal(guestName("Ana Pérez", "Sede A"), "Ana Pérez · Sede A");
  assert.equal(guestName("Ana · Sede B", "Sede A"), "Ana Sede B · Sede A");
  assert.equal(guestName(" \u202e\n ", "Sede A"), "— · Sede A");
  assert.ok(guestName("x".repeat(500), "y".repeat(500)).length <= 163);
});
