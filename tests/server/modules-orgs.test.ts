import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import type { Sql } from "../../src/lib/db.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * A module for some organizations (docs/MODULES-DESIGN.md, phase 5): what is of a person goes by
 * theirs, and a document by where it is.
 *
 * `norte` has what is chosen, with `norte-uno` below it; `sur` does not. Leo is of the one below,
 * Eva of `sur`, Ada of both, and Nil of none.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Functions = Record<string, (call?: any) => Promise<any>>;
let switches: typeof import("../../src/server/switches.ts");
let profiles: typeof import("../../src/server/profile.ts");
let reach: typeof import("../../src/server/module-reach.ts");
let tables: Functions;
let admin: Functions;
let shares: Functions;
let mcp: any;
const spaces: Record<string, { owner: string; share: string; table: string }> = {};

const choose = (id: string, orgIds: string[] = ["norte"], withoutOrg = true) =>
  reach.saveReach(sql, id, { some: true, orgIds, withoutOrg });
const off = async (who: string) => (await profiles.readPermissionGrants(sql, who)).off ?? [];
const canEdit = async (who: string, where: string) => {
  const { share, table } = spaces[where]!;
  const seen = await tables.tableOpen!({ as: who, data: { docId: table, shareId: share } });
  assert.equal(seen.ok, true, "it is always read");
  return seen.canEdit;
};

before(async () => {
  switches = (await loadFunctions("switches.ts")) as never;
  profiles = (await loadFunctions("profile.ts")) as never;
  reach = (await loadFunctions("module-reach.ts")) as never;
  tables = (await loadFunctions("table.functions.ts")) as Functions;
  admin = (await loadFunctions("admin.functions.ts")) as Functions;
  shares = (await loadFunctions("share.functions.ts")) as Functions;
  mcp = await loadFunctions("mcp/tools.ts");
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('miembro', 'projects.use'), ('miembro', 'projects.create') on conflict do nothing`;
  for (const id of ["leo", "eva", "ada", "nil"]) await person(id, "miembro");
  for (const [id, parent] of [
    ["norte", null],
    ["norte-uno", "norte"],
    ["sur", null],
  ])
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${id}, ${parent})`;
  for (const [org, who] of [
    ["norte-uno", "leo"],
    ["sur", "eva"],
    ["norte", "ada"],
    ["sur", "ada"],
  ])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, ${who})`;
  const { createWorkspace } = (await loadFunctions("workspace.ts")) as any;
  const { createTable } = (await loadFunctions("table.ts")) as any;
  for (const org of ["norte", "sur"]) {
    assert.deepEqual(await createWorkspace(sql, org), { ok: true });
    const [one] = await sql<{ owner_id: string; share_id: string; root: string }>`
      select owner_id, share_id, root_portfolio_id as root from workspace where org_id = ${org}`;
    const made = await createTable(sql, one!.owner_id, {
      title: `Tabla de ${org}`,
      portfolioId: one!.root,
      actor: "Root",
    });
    for (const who of ["leo", "eva", "ada"]) {
      await sql`insert into share_grant (share_id, user_id, access)
        values (${one!.share_id}, ${who}, 'edit') on conflict do nothing`;
      await sql`insert into workspace_access (owner_id, portfolio_id, user_id, access)
        values (${one!.owner_id}, ${one!.root}, ${who}, 'edit') on conflict do nothing`;
    }
    spaces[org] = { owner: one!.owner_id, share: one!.share_id, table: made.id };
  }
});
beforeEach(async () => {
  await sql`update app_plugin set enabled = true, scope = 'all', without_org = true`;
  await sql`delete from module_org`;
  switches.forgetExtensionChoice();
});
after(() => closeDatabase());

test("for all, as every module is after updating: nothing else is asked of the database", async () => {
  const [other] = await sql<{ n: number }>`
    select count(*)::int as n from app_plugin where scope <> 'all'`;
  assert.equal(other!.n, 0);
  await switches.closedKeys(sql, "eva");
  const asked: string[] = [];
  const counted = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      asked.push(strings.join("?"));
      return sql(strings, ...values);
    },
    { query: sql.query, transaction: sql.transaction },
  ) as unknown as Sql;
  for (const who of ["leo", "eva", "ada", "nil", "root"]) {
    assert.deepEqual(await switches.closedKeys(counted, who), []);
    assert.deepEqual(await switches.silentKinds(counted, who), []);
  }
  assert.deepEqual(asked, []);
});

test("what is of a person goes by any of their organizations, and those below have it", async () => {
  await choose("calendario");
  assert.deepEqual(await off("leo"), []);
  assert.deepEqual(await off("ada"), []);
  assert.deepEqual(await off("eva"), ["calendar.use"]);
  assert.ok(
    !(await profiles.readPermissionGrants(sql, "eva")).permissions.includes("calendar.use"),
  );
  // An administrator goes by it like anybody.
  await sql`insert into app_org_member (org_id, user_id) values ('sur', 'root')`;
  switches.forgetExtensionChoice();
  assert.deepEqual(await off("root"), ["calendar.use"]);
  await sql`delete from app_org_member where user_id = 'root'`;
  // One without `opens`, whose permission is in use elsewhere.
  await choose("correo");
  assert.deepEqual(await off("eva"), ["calendar.use", "mailbox.use"]);
  await sql`update app_plugin set enabled = false where id = 'calendario'`;
  switches.forgetExtensionChoice();
  assert.deepEqual(await off("leo"), ["calendar.use"], "off for all is off for those chosen too");
});

test("who is in none has it or not, as it was chosen", async () => {
  await choose("chat", ["norte"], true);
  assert.deepEqual(await off("nil"), []);
  await choose("chat", ["norte"], false);
  assert.deepEqual(await off("nil"), ["chat.use"]);
});

test("a document goes by where it is, whoever opens it", async () => {
  await choose("tablas");
  const cases = [
    ["leo", "norte", true],
    ["ada", "norte", true],
    // Eva has no tables of her own, and works on the one of the others.
    ["eva", "norte", true],
    ["eva", "sur", false],
    // Ada has them, and not in the organization that does not.
    ["ada", "sur", false],
    ["leo", "sur", false],
  ] as const;
  for (const [who, where, may] of cases)
    assert.equal(await canEdit(who, where), may, `${who} in ${where}`);
  const add = async (who: string, where: string) => {
    const { share, table } = spaces[where]!;
    const field = { id: "nombre", name: "Nombre", type: "text" };
    return (
      await tables.tableAddRows!({
        as: who,
        data: { docId: table, shareId: share, fields: [field], rows: [{ nombre: "x" }] },
      }).catch(() => ({ ok: false }))
    ).ok;
  };
  assert.equal(await add("ada", "sur"), false);
  // What each share says to the browser is the same.
  const listed = async (who: string) =>
    Object.fromEntries(
      (await shares.sharedWithMe!({ as: who })).map((one: any) => [one.id, one.closed]),
    );
  assert.deepEqual(await listed("eva"), {
    [spaces.norte!.share]: [],
    // The applications need the tables.
    [spaces.sur!.share]: ["tables.use", "apps.use"],
  });
});

test("a role without it does not get it from the place", async () => {
  await sql`insert into app_role (id, name) values ('sin', 'Sin tablas')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    select 'sin', permission_key from app_role_permission
    where role_id = 'miembro' and permission_key <> 'tables.use'`;
  await sql`update app_user_role set role_id = 'sin' where user_id = 'eva'`;
  await choose("tablas");
  assert.equal(await canEdit("eva", "norte"), false);
  await sql`update app_user_role set role_id = 'miembro' where user_id = 'eva'`;
});

test("the assistants write where it is on, and say so where it is not", async () => {
  await choose("tablas");
  const tools = mcp.vaultTools(sql, "ada", await profiles.readUserProfile(sql, "ada"), "es", {
    extensions: await mcp.activeExtensions(sql),
  });
  const add = (where: string) =>
    tools.run({
      name: "add_table_column",
      arguments: { table: spaces[where]!.table, name: "Zona", type: "text" },
    });
  const there = await add("norte");
  assert.equal(there.isError, false, there.text);
  const not = await add("sur");
  assert.equal(not.isError, true);
  assert.match(not.text, /desactivada/);
  const read = await tools.run({
    name: "query_table",
    arguments: { table: spaces.sur!.table },
  });
  assert.equal(read.isError, false, read.text);
});

test("the only organization chosen is deleted: it is for none, and not for all", async () => {
  await sql`insert into app_org (id, name) values ('breve', 'Breve')`;
  await choose("chat", ["breve"], false);
  await sql`delete from app_org where id = 'breve'`;
  switches.forgetExtensionChoice();
  for (const who of ["leo", "eva", "ada", "nil"])
    assert.deepEqual(await off(who), ["chat.use"], who);
  assert.deepEqual(await reach.readReach(sql, "chat"), {
    some: true,
    orgIds: [],
    withoutOrg: false,
  });
});

test("one that needs another is only where both are", async () => {
  await choose("aplicaciones", ["norte", "sur"]);
  await choose("tablas", ["sur"]);
  assert.deepEqual(await off("leo"), ["tables.use", "apps.use"]);
  assert.deepEqual(await off("eva"), []);
});

test("nobody is found, told or alerted of what they do not have", async () => {
  const { peopleAllowed } = (await loadFunctions("people.ts")) as any;
  const { notice, listNotices, unreadNotices } = (await loadFunctions("notices.ts")) as any;
  await choose("chat");
  // An organization shows each one its people; the administrator sees everybody.
  assert.deepEqual((await peopleAllowed(sql, "chat.use", "", "root")).sort(), [
    "ada",
    "leo",
    "nil",
  ]);
  const mention = {
    kind: "mention",
    actorId: "root",
    actor: "Root",
    title: "Hola",
    people: ["leo", "eva"],
    target: {},
  };
  await notice(sql, mention);
  assert.equal((await listNotices(sql, "leo")).length, 1);
  assert.equal(await unreadNotices(sql, "eva"), 0);
  await choose("chat", ["sur"]);
  assert.equal(await unreadNotices(sql, "leo"), 0, "kept, and not shown");
  await reach.saveReach(sql, "chat", { some: false, orgIds: [] });
  assert.equal(await unreadNotices(sql, "leo"), 1);
  assert.equal(await unreadNotices(sql, "eva"), 0, "it was never made");
});

test("scheduled mail of whoever has no mail now waits, and does not fail", async () => {
  const { claimScheduled } = (await loadFunctions("mail/scheduled.ts")) as any;
  await sql`insert into mail_account (id, user_id, provider, email, created_at, updated_at)
    values ('de-eva', 'eva', 'imap', 'eva@x.test', 0, 0)`;
  await sql`insert into mail_scheduled (id, user_id, account_id, payload, message_id, send_at,
      created_at, updated_at) values ('p1', 'eva', 'de-eva', '{}', '<p1@x.test>', 1, 1, 1)`;
  await choose("correo");
  assert.equal(await claimScheduled(sql), null);
  await reach.saveReach(sql, "correo", { some: false, orgIds: [] });
  assert.equal((await claimScheduled(sql)).id, "p1");
});

test("the projects there are go on, for whoever is in them and whoever sets them up", async () => {
  const projects = (await loadFunctions("projects.functions.ts")) as Functions;
  const make = (as: string, orgId: string, code: string) =>
    projects.projectCreate!({
      as,
      data: { name: code, code, kind: "project", orgId, parentId: null, templateId: null },
    });
  const made = await make("eva", "sur", "SUR");
  assert.equal(made.ok, true, made.error);
  await choose("proyectos");
  assert.deepEqual(await off("eva"), [], "she runs one");
  assert.equal((await make("eva", "sur", "OTRO")).ok, false, "and starts no other");
  assert.equal((await make("leo", "norte-uno", "NORTE")).ok, true);
  assert.equal((await make("ada", "sur", "ADA")).ok, false);
  await person("sol", "miembro");
  await sql`insert into app_org_member (org_id, user_id) values ('sur', 'sol')`;
  assert.deepEqual(await off("sol"), ["projects.use"]);
  await sql`insert into app_org_member (org_id, user_id) values ('sur', 'root')`;
  assert.deepEqual(await off("root"), []);
  await sql`delete from app_org_member where user_id = 'root'`;
  // Put in one, they have it at once.
  const added = await projects.projectMemberAdd!({
    as: "eva",
    data: { id: made.id, kind: "user", subjectId: "sol", roleId: "integrante" },
  });
  assert.equal(added.ok, true, added.error);
  assert.deepEqual(await off("sol"), []);

  // The desk goes by the organization of the project.
  const desk = (await loadFunctions("desk.functions.ts")) as Functions;
  const queues = (as: string, projectId: string) => desk.deskQueues!({ as, data: { projectId } });
  assert.equal((await queues("eva", made.id)).ok, true);
  await choose("mesa");
  assert.equal((await queues("eva", made.id)).ok, false);
});

test("the choice there was for the projects is kept when updating", async () => {
  const text = readFileSync(
    new URL("../../migrations/0138_modules_by_org.sql", import.meta.url),
    "utf8",
  );
  const moves = text.match(
    /insert into module_org[\s\S]*?;|update app_plugin set scope[\s\S]*?;/g,
  )!;
  assert.equal(moves.length, 2);
  const run = async () => {
    for (const one of moves) await sql.query(one);
    return reach.readReach(sql, "proyectos");
  };
  assert.deepEqual(await run(), { some: false, orgIds: [], withoutOrg: true });
  await sql`insert into project_org_enabled (org_id) values ('norte')`;
  assert.deepEqual(await run(), { some: true, orgIds: ["norte"], withoutOrg: true });
  await sql`delete from project_org_enabled`;
});

test("only who runs the extensions chooses, and what each window shows follows", async () => {
  const data = { id: "chat", some: true, orgIds: ["norte", "no-existe"], withoutOrg: false };
  assert.equal((await admin.setPluginReach!({ as: "eva", data })).ok, false);
  assert.equal(await admin.pluginOrgs!({ as: "eva" }), null);
  assert.equal((await admin.pluginOrgs!({ as: "root" })).length, 3);
  assert.equal((await admin.setPluginReach!({ as: "root", data })).ok, true);
  assert.deepEqual(await reach.readReach(sql, "chat"), {
    some: true,
    orgIds: ["norte"],
    withoutOrg: false,
  });
  assert.equal(
    (await admin.setPluginReach!({ as: "root", data: { ...data, id: "nada" } })).ok,
    false,
  );
});
