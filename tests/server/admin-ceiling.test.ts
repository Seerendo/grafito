import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDatabase, directoryPeople, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * The ceiling of the administration: nobody gives a role or a permission they do not have, nor
 * acts on somebody above them. Every function that gives a role, changes one or touches another
 * person's account is called here, as each kind of administrator.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";

const admin = await loadFunctions("admin.functions.ts");
const directory = await loadFunctions("directory.functions.ts");
const auth = await loadFunctions("auth.functions.ts");
after(closeDatabase);

const ROLE_ABOVE = "Ese rol tiene permisos que tú no tienes.";
const PERSON_ABOVE = "Esa persona tiene permisos que tú no tienes.";
const PERMISSION_ABOVE = "No puedes dar un permiso que tú no tienes.";

const HELPER = [
  "admin.access",
  "users.create",
  "users.update",
  "users.delete",
  "roles.manage",
  "notes.read",
];

async function role(id: string, permissions: string[]): Promise<void> {
  await sql`insert into app_role (id, name, fixed) values (${id}, ${id}, false)`;
  for (const key of permissions)
    await sql`insert into app_role_permission (role_id, permission_key) values (${id}, ${key})`;
}

const roleOf = async (id: string) =>
  (await sql<{ role_id: string }>`select role_id from app_user_role where user_id = ${id}`)[0]
    ?.role_id;
const permissionsOf = async (id: string) =>
  (
    await sql<{ key: string }>`
      select permission_key as key from app_role_permission where role_id = ${id} order by 1
    `
  ).map((row) => row.key);
const passwordOf = async (id: string) =>
  (await sql<{ password: string }>`select password from account where "userId" = ${id}`)[0]
    ?.password;
const secondFactorOf = async (id: string) =>
  (await sql<{ on: boolean }>`select "twoFactorEnabled" as on from "user" where id = ${id}`)[0]?.on;
const emailOf = async (id: string) =>
  (
    await sql<{ email: string }>`
      select contact_email as email from app_profile where user_id = ${id}
    `
  )[0]?.email;
const exists = async (id: string) =>
  (await sql`select id from "user" where id = ${id}`).length === 1;

beforeEach(async () => {
  const { forgetRoleGrants } = (await loadFunctions("profile.ts")) as unknown as {
    forgetRoleGrants: () => void;
  };
  forgetRoleGrants();
  directoryPeople.clear();
  await sql`delete from app_admin`;
  await sql`delete from app_lease`;
  await sql`delete from "user"`;
  await sql`delete from app_role where not fixed`;
  await role("ayudante", HELPER);
  await role("lector", ["notes.read"]);
  await role("monitor", ["notes.read", "monitor.view"]);
  await person("dueno", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('dueno', 'dueno')`;
  await person("jefa", "admin");
  await person("otrajefa", "admin");
  await person("ayuda", "ayudante");
  await person("colega", "ayudante");
  await person("lectora", "lector");
  await person("vigia", "monitor");
  await person("sinrol", null);
});

const newUser = (roleId: string, username = "nueva") => ({
  name: "Nueva",
  username,
  email: "nueva@x.test",
  roleId,
});
const update = (userId: string, roleId: string) => ({
  userId,
  roleId,
  name: "Cambiado",
  email: "cambiado@x.test",
});

test("creating a user: only with a role within one's own", async () => {
  for (const above of ["admin", "monitor", "miembro"]) {
    const result = await admin.createVaultUser({ as: "ayuda", data: newUser(above) });
    assert.deepEqual(result, { ok: false, error: ROLE_ABOVE }, above);
  }
  assert.equal((await sql`select 1 from app_user_role where login_name = 'nueva'`).length, 0);
  assert.equal(
    (await sql`select 1 from "user" where name = 'Nueva'`).length,
    0,
    "no account is left half made",
  );
  for (const [index, within] of ["lector", "ayudante"].entries()) {
    const data = newUser(within, `nueva${index}`);
    assert.equal((await admin.createVaultUser({ as: "ayuda", data })).ok, true, within);
  }
});

test("updating a user: neither oneself nor another gets a role above", async () => {
  for (const target of ["ayuda", "lectora", "sinrol"])
    for (const above of ["admin", "monitor"])
      assert.deepEqual(
        await admin.updateVaultUser({ as: "ayuda", data: update(target, above) }),
        { ok: false, error: ROLE_ABOVE },
        `${target} → ${above}`,
      );
  assert.equal(await roleOf("ayuda"), "ayudante");
  assert.equal(await roleOf("lectora"), "lector");
  assert.equal(await emailOf("lectora"), undefined);
});

test("updating a user: somebody above is not touched, not even their email or role", async () => {
  for (const [target, roleId] of [
    ["dueno", "admin"],
    ["jefa", "admin"],
    ["jefa", "lector"],
    ["vigia", "monitor"],
    ["vigia", "lector"],
  ] as const) {
    const before = [await roleOf(target), await emailOf(target)];
    assert.deepEqual(
      await admin.updateVaultUser({ as: "ayuda", data: update(target, roleId) }),
      { ok: false, error: PERSON_ABOVE },
      `${target} → ${roleId}`,
    );
    assert.deepEqual([await roleOf(target), await emailOf(target)], before);
  }
});

test("updating a user: within one's own permissions, as before", async () => {
  for (const [target, roleId] of [
    ["ayuda", "ayudante"],
    ["colega", "lector"],
    ["lectora", "ayudante"],
  ] as const) {
    assert.deepEqual(await admin.updateVaultUser({ as: "ayuda", data: update(target, roleId) }), {
      ok: true,
    });
    assert.equal(await roleOf(target), roleId);
  }
});

test("a new access is not issued for somebody above", async () => {
  for (const target of ["jefa", "vigia"]) {
    const result = await admin.resendVaultAccess({ as: "ayuda", data: { userId: target } });
    assert.deepEqual(result, { ok: false, error: PERSON_ABOVE }, target);
    assert.equal(await passwordOf(target), "original");
  }
  const result = await admin.resendVaultAccess({ as: "ayuda", data: { userId: "lectora" } });
  assert.equal(result.ok, true);
  assert.notEqual(await passwordOf("lectora"), "original");
});

test("the second factor of somebody above is not removed", async () => {
  for (const target of ["jefa", "vigia"]) {
    const result = await admin.removeSecondFactor({ as: "ayuda", data: { userId: target } });
    assert.deepEqual(result, { ok: false, error: PERSON_ABOVE }, target);
    assert.equal(await secondFactorOf(target), true);
  }
  const data = { userId: "lectora" };
  assert.deepEqual(await admin.removeSecondFactor({ as: "ayuda", data }), { ok: true });
  assert.equal(await secondFactorOf("lectora"), false);
});

test("somebody above is not deleted", async () => {
  for (const target of ["jefa", "vigia"]) {
    const result = await admin.deleteVaultUser({ as: "ayuda", data: { userId: target } });
    assert.deepEqual(result, { ok: false, error: PERSON_ABOVE }, target);
    assert.equal(await exists(target), true);
  }
  for (const target of ["lectora", "sinrol"]) {
    const data = { userId: target };
    assert.deepEqual(await admin.deleteVaultUser({ as: "ayuda", data }), { ok: true });
    assert.equal(await exists(target), false);
  }
});

test("a permission one lacks is given to no role, one's own included", async () => {
  for (const target of ["ayudante", "lector"]) {
    const before = await permissionsOf(target);
    const data = { roleId: target, key: "monitor.view", granted: true };
    assert.deepEqual(
      await admin.setRolePermission({ as: "ayuda", data }),
      { ok: false, error: PERMISSION_ABOVE },
      target,
    );
    assert.deepEqual(await permissionsOf(target), before);
  }
  const data = { roleId: "lector", key: "users.create", granted: true };
  assert.deepEqual(await admin.setRolePermission({ as: "ayuda", data }), { ok: true });
  assert.deepEqual(await permissionsOf("lector"), ["notes.read", "users.create"]);
});

test("a role above is not changed, renamed or deleted", async () => {
  for (const [key, granted] of [
    ["monitor.view", false],
    ["notes.read", false],
    ["users.create", true],
  ] as const)
    assert.deepEqual(
      await admin.setRolePermission({ as: "ayuda", data: { roleId: "monitor", key, granted } }),
      { ok: false, error: ROLE_ABOVE },
    );
  assert.deepEqual(await permissionsOf("monitor"), ["monitor.view", "notes.read"]);
  assert.deepEqual(
    await admin.renameRole({ as: "ayuda", data: { id: "monitor", name: "Lector dos" } }),
    { ok: false, error: ROLE_ABOVE },
  );
  await role("sinusar", ["monitor.view"]);
  assert.deepEqual(await admin.deleteRole({ as: "ayuda", data: { id: "sinusar" } }), {
    ok: false,
    error: ROLE_ABOVE,
  });
});

test("a role changed a moment ago already counts, without waiting for the cache", async () => {
  assert.equal((await admin.adminUsers({ as: "ayuda", data: { query: "", page: 0 } })).ok, true);
  await sql`delete from app_role_permission where role_id = 'ayudante' and permission_key = 'notes.read'`;
  const result = await admin.createVaultUser({ as: "ayuda", data: newUser("lector") });
  assert.deepEqual(result, { ok: false, error: ROLE_ABOVE });
});

test("a new role starts with no more than its maker has", async () => {
  await role("solo-roles", ["admin.access", "roles.manage"]);
  await person("rolera", "solo-roles");
  const hers = await admin.createRole({ as: "rolera", data: { name: "De la rolera" } });
  assert.deepEqual(await permissionsOf(hers.id), []);
  const theirs = await admin.createRole({ as: "ayuda", data: { name: "De la ayuda" } });
  assert.deepEqual(await permissionsOf(theirs.id), ["notes.read"]);
});

test("adding from the directory: only with a role within one's own", async () => {
  await sql`
    insert into auth_provider (id, enabled, config, default_role, allowed_domains)
    values ('ldap', true, ${JSON.stringify({ url: "ldap://ldap.test", baseDn: "dc=x" })}, 'miembro', '')
    on conflict (id) do update set enabled = true, config = excluded.config
  `;
  directoryPeople.set("rosa", { uid: "rosa", name: "Rosa", email: "rosa@x.test", dn: "uid=rosa" });
  for (const above of ["admin", "monitor"])
    assert.deepEqual(
      await directory.addFromDirectory({ as: "ayuda", data: { uids: ["rosa"], roleId: above } }),
      { ok: false, error: ROLE_ABOVE },
    );
  assert.equal((await sql`select 1 from "user" where email = 'rosa@x.test'`).length, 0);
  const data = { uids: ["rosa"], roleId: "lector" };
  const result = await directory.addFromDirectory({ as: "ayuda", data });
  assert.deepEqual(result, { ok: true, added: ["Rosa"], skipped: [] });
});

const provider = (defaultRole: string, allowedDomains = "") => ({
  id: "google",
  enabled: false,
  config: {},
  defaultRole,
  allowedDomains,
});
const providerNow = async () =>
  (
    await sql<{ role: string; domains: string }>`
      select default_role as role, allowed_domains as domains from auth_provider where id = 'google'
    `
  )[0];

test("the role of new accounts from a provider: only one within one's own", async () => {
  await sql`delete from auth_provider`;
  await role("accesos", ["admin.access", "auth.manage", "notes.read"]);
  await person("portera", "accesos");
  for (const above of ["admin", "monitor"])
    assert.deepEqual(
      await auth.saveAuthProvider({ as: "portera", data: provider(above) }),
      { ok: false, error: ROLE_ABOVE },
      above,
    );
  assert.equal(await providerNow(), undefined, "nothing is saved");

  // The role already there stays, so the rest of the settings can still be changed.
  const first = await auth.saveAuthProvider({ as: "portera", data: provider("miembro", "x.test") });
  assert.equal(first.ok, true);
  assert.deepEqual(await providerNow(), { role: "miembro", domains: "x.test" });

  assert.equal((await auth.saveAuthProvider({ as: "portera", data: provider("lector") })).ok, true);
  assert.deepEqual(await auth.saveAuthProvider({ as: "portera", data: provider("miembro") }), {
    ok: false,
    error: ROLE_ABOVE,
  });
  assert.equal((await providerNow())?.role, "lector");

  const state = await auth.authState({ as: "portera" });
  assert.deepEqual(
    state.roles
      .filter((item: { within: boolean }) => item.within)
      .map((item: { id: string }) => item.id)
      .sort(),
    ["accesos", "lector"],
  );
  for (const as of ["dueno", "jefa"])
    for (const any of ["admin", "miembro"])
      assert.equal((await auth.saveAuthProvider({ as, data: provider(any) })).ok, true);
});

test("the initial administrator and the Administrador role can still do everything", async () => {
  for (const [index, as] of ["dueno", "jefa"].entries()) {
    const data = newUser("admin", `admin${index}`);
    assert.equal((await admin.createVaultUser({ as, data })).ok, true);
    assert.deepEqual(await admin.updateVaultUser({ as, data: update("vigia", "admin") }), {
      ok: true,
    });
    assert.deepEqual(await admin.updateVaultUser({ as, data: update("vigia", "monitor") }), {
      ok: true,
    });
    const other = { userId: "otrajefa" };
    assert.equal((await admin.resendVaultAccess({ as, data: other })).ok, true);
    assert.deepEqual(await admin.removeSecondFactor({ as, data: other }), { ok: true });
    for (const granted of [true, false])
      assert.deepEqual(
        await admin.setRolePermission({
          as,
          data: { roleId: "lector", key: "monitor.view", granted },
        }),
        { ok: true },
      );
  }
  assert.deepEqual(await admin.deleteVaultUser({ as: "jefa", data: { userId: "otrajefa" } }), {
    ok: true,
  });
  assert.deepEqual(await admin.updateVaultUser({ as: "jefa", data: update("dueno", "lector") }), {
    ok: false,
    error: "El administrador inicial conserva ese rol.",
  });
});

test("the screen is told what the server would accept", async () => {
  const state = await admin.adminState({ as: "ayuda" });
  const assignable = (view: typeof state) =>
    view.roles
      .filter((item: { within: boolean }) => item.within)
      .map((item: { id: string }) => item.id)
      .sort();
  assert.deepEqual(assignable(state), ["ayudante", "lector"]);
  const all = await admin.adminState({ as: "jefa" });
  assert.equal(assignable(all).length, all.roles.length);
  const people = await admin.adminUsers({ as: "ayuda", data: { query: "", page: 0 } });
  assert.deepEqual(
    people.people
      .filter((item: { within: boolean }) => item.within)
      .map((item: { id: string }) => item.id)
      .sort(),
    ["ayuda", "colega", "lectora", "sinrol"],
  );
  const everybody = await admin.adminUsers({ as: "jefa", data: { query: "", page: 0 } });
  assert.ok(everybody.people.every((item: { within: boolean }) => item.within));
});
