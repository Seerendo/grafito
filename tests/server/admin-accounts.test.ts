import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * What the administration of people and roles does and refuses, and what it writes down, called
 * as the screens call it. The ceiling has its own file (admin-ceiling.test.ts).
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";

const admin = await loadFunctions("admin.functions.ts");
after(closeDatabase);

const no = (error: string) => ({ ok: false, error });
const log = async () =>
  (
    await sql<{ line: string }>`
      select actor || ' | ' || area || ' | ' || message as line from app_log order by message
    `
  ).map((row) => row.line);
const audited = async () =>
  (
    await sql<{ line: string }>`
      select actor_id || ' | ' || area || ' | ' || detail as line from audit_event order by detail
    `
  ).map((row) => row.line);
const account = async (id: string) =>
  (
    await sql<{ name: string; role_id: string; login_name: string; contact_email: string | null }>`
      select u.name, m.role_id, m.login_name, p.contact_email from "user" u
      left join app_user_role m on m.user_id = u.id left join app_profile p on p.user_id = u.id
      where u.id = ${id}
    `
  )[0];
const permissionsOf = async (id: string) =>
  (
    await sql<{ key: string }>`
      select permission_key as key from app_role_permission where role_id = ${id} order by 1
    `
  ).map((row) => row.key);

beforeEach(async () => {
  const { forgetRoleGrants } = (await loadFunctions("profile.ts")) as unknown as {
    forgetRoleGrants: () => void;
  };
  forgetRoleGrants();
  for (const table of ["app_log", "audit_event", "app_admin", "app_lease", '"user"'])
    await sql.query(`delete from ${table}`);
  await sql`delete from app_role where not fixed`;
  await sql`insert into app_role (id, name, fixed) values ('lector', 'Lector', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values ('lector', 'notes.read')`;
  await person("jefa", "admin");
  await person("ana", "lector");
});

const nueva = { name: " Nueva ", username: "Nueva.Uno", email: "n@x.test", roleId: "lector" };

test("creating a person: account, role, email and a link that is only told to the caller", async () => {
  const made = await admin.createVaultUser({ as: "jefa", data: nueva });
  assert.equal(made.ok, true);
  assert.equal(made.access.mailed, false);
  assert.match(made.access.link, /\/access#/);
  const [row] = await sql<{ user_id: string }>`
    select user_id from app_user_role where login_name = 'nueva.uno'
  `;
  assert.deepEqual(await account(row!.user_id), {
    name: "Nueva",
    role_id: "lector",
    login_name: "nueva.uno",
    contact_email: "n@x.test",
  });
  assert.equal((await sql`select 1 from "session" where "userId" = ${row!.user_id}`).length, 0);
  assert.equal(
    (await sql`select 1 from app_temp_access where user_id = ${row!.user_id}`).length,
    1,
  );
  assert.deepEqual(await log(), ["jefa | Usuarios | Crea a nueva.uno"]);
  assert.deepEqual(await audited(), ["jefa | Usuarios | Crea a nueva.uno"]);
});

test("creating a person: what is refused, in this order, and leaves nothing", async () => {
  const create = (data: object, as = "jefa") =>
    admin.createVaultUser({ as, data: { ...nueva, ...data } });
  assert.deepEqual(await create({}, "ana"), no("Sin permiso para crear usuarios."));
  assert.deepEqual(
    await create({ username: "con espacio", email: "mal" }),
    no("El usuario solo admite letras, números, punto, guion y guion bajo."),
  );
  assert.deepEqual(await create({ email: "mal", roleId: "x" }), no("El correo no es válido."));
  assert.deepEqual(await create({ username: "ana", roleId: "x" }), no("Ese rol no existe."));
  assert.deepEqual(await create({ username: "ANA" }), no("Ese usuario ya existe."));
  assert.equal((await sql`select 1 from "user"`).length, 2);
  assert.deepEqual(await log(), []);
});

const cambio = { userId: "ana", name: " Ana B ", roleId: "miembro", email: "ana@y.test" };

test("changing a person: name, role and email; an empty email removes it", async () => {
  assert.deepEqual(await admin.updateVaultUser({ as: "jefa", data: cambio }), { ok: true });
  assert.deepEqual(await account("ana"), {
    name: "Ana B",
    role_id: "miembro",
    login_name: "ana",
    contact_email: "ana@y.test",
  });
  assert.deepEqual(await log(), ["jefa | Usuarios | Actualiza a Ana B"]);
  await admin.updateVaultUser({ as: "jefa", data: { ...cambio, email: "" } });
  assert.equal((await account("ana"))!.contact_email, null);
});

test("changing a person of the directory: its name stays", async () => {
  await person("dir", "lector", { source: "ldap" });
  await admin.updateVaultUser({ as: "jefa", data: { ...cambio, userId: "dir" } });
  const row = await account("dir");
  assert.equal(row!.name, "dir");
  assert.equal(row!.role_id, "miembro");
});

test("changing a person: what is refused", async () => {
  const update = (data: object, as = "jefa") =>
    admin.updateVaultUser({ as, data: { ...cambio, ...data } });
  assert.deepEqual(await update({}, "ana"), no("Sin permiso para actualizar usuarios."));
  assert.deepEqual(await update({ email: "mal" }), no("El correo no es válido."));
  assert.deepEqual(await update({ userId: "nadie" }), no("Ese usuario no está."));
  assert.deepEqual(await update({ roleId: "x" }), no("Ese rol no existe."));
  assert.deepEqual(
    await update({ userId: "jefa" }),
    no("Tiene que quedar al menos un administrador."),
  );
  await person("dueno", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('dueno', 'dueno')`;
  assert.deepEqual(
    await update({ userId: "dueno" }),
    no("El administrador inicial conserva ese rol."),
  );
  assert.deepEqual(await log(), []);
});

test("deleting a person", async () => {
  const drop = (userId: string, as = "jefa") => admin.deleteVaultUser({ as, data: { userId } });
  assert.deepEqual(await drop("jefa", "ana"), no("Sin permiso para eliminar usuarios."));
  assert.deepEqual(await drop("jefa"), no("No puedes eliminarte a ti mismo."));
  assert.deepEqual(await drop("nadie"), no("Ese usuario no está."));
  await person("dueno", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('dueno', 'dueno')`;
  assert.deepEqual(await drop("dueno"), no("El administrador inicial no se elimina."));
  assert.deepEqual(await log(), []);
  assert.deepEqual(await drop("ana"), { ok: true });
  assert.equal(await account("ana"), undefined);
  assert.equal((await sql`select 1 from "session" where "userId" = 'ana'`).length, 0);
  assert.deepEqual(await log(), ["jefa | Usuarios | Elimina a ana"]);
  // The last of the role, asked by the initial administrator.
  await sql`delete from app_user_role where user_id = 'dueno'`;
  assert.deepEqual(await drop("jefa", "dueno"), no("Tiene que quedar al menos un administrador."));
});

test("making, renaming and deleting a role", async () => {
  const made = await admin.createRole({ as: "jefa", data: { name: " Diseño Gráfico " } });
  assert.equal(made.ok, true);
  assert.match(made.id, /^r-diseno-grafico-[0-9a-f]{8}$/);
  assert.deepEqual(await permissionsOf(made.id), ["notes.read"]);
  assert.deepEqual(
    await admin.createRole({ as: "jefa", data: { name: "LECTOR" } }),
    no("Ya hay un rol con ese nombre."),
  );
  assert.deepEqual(
    await admin.createRole({ as: "ana", data: { name: "Otro" } }),
    no("Sin permiso para crear roles."),
  );

  const rename = (id: string, name: string, as = "jefa") =>
    admin.renameRole({ as, data: { id, name } });
  assert.deepEqual(await rename(made.id, "X1", "ana"), no("Sin permiso para renombrar roles."));
  assert.deepEqual(await rename("nada", "X1"), no("Ese rol no está."));
  assert.deepEqual(await rename("miembro", "X1"), no("Los roles predeterminados no se renombran."));
  assert.deepEqual(await rename(made.id, "lector"), no("Ya hay un rol con ese nombre."));
  assert.deepEqual(await rename(made.id, "Diseño"), { ok: true });

  const drop = (id: string, as = "jefa") => admin.deleteRole({ as, data: { id } });
  assert.deepEqual(await drop(made.id, "ana"), no("Sin permiso para eliminar roles."));
  assert.deepEqual(await drop("nada"), no("Ese rol no está."));
  assert.deepEqual(await drop("miembro"), no("Los roles predeterminados no se eliminan."));
  assert.deepEqual(await drop("lector"), no("Hay usuarios con este rol. Cámbiales el rol antes."));
  assert.deepEqual(await drop(made.id), { ok: true });
  assert.deepEqual(await log(), [
    "jefa | Roles | Crea el rol Diseño Gráfico",
    "jefa | Roles | Elimina el rol Diseño",
    "jefa | Roles | Renombra un rol a Diseño",
  ]);
});

test("giving and taking a permission of a role", async () => {
  const set = (roleId: string, key: string, granted: boolean, as = "jefa") =>
    admin.setRolePermission({ as, data: { roleId, key, granted } });
  assert.deepEqual(
    await set("lector", "notes.edit", true, "ana"),
    no("No tienes permiso para esto."),
  );
  assert.deepEqual(
    await set("admin", "notes.edit", false),
    no("El rol Administrador siempre lo tiene todo."),
  );
  assert.deepEqual(await set("nada", "notes.edit", true), no("Ese rol no está."));
  assert.deepEqual(await set("lector", "notes.edit", true), { ok: true });
  assert.deepEqual(await set("lector", "notes.edit", true), { ok: true }, "twice is the same");
  assert.deepEqual(await permissionsOf("lector"), ["notes.edit", "notes.read"]);
  assert.deepEqual(await set("lector", "notes.read", false), { ok: true });
  assert.deepEqual(await permissionsOf("lector"), ["notes.edit"]);
  assert.deepEqual(await log(), [
    "jefa | Roles | Activa notes.edit en lector",
    "jefa | Roles | Activa notes.edit en lector",
    "jefa | Roles | Quita notes.read en lector",
  ]);
});
