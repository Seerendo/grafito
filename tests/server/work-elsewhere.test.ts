import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Projects between instances: who comes from another only looks, and what is cited of another. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let fn: Functions;
let far: Functions;
let citedFor: (on: typeof sql, userId: string, names: string[]) => Promise<any[]>;
const OTHER = randomUUID();

const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  far = await loadFunctions("elsewhere.functions.ts");
  citedFor = ((await loadFunctions("projects/elsewhere.ts")) as any).citedFor;
  const forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe'), (${`guest:${OTHER}`}, 'Sede B')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  await person("lea", "jefe");
  await sql`insert into "user" (id, name, email, "emailVerified")
    values ('bea', 'Bea · Sede B', 'bea@b.test', true)`;
  await sql`insert into app_user_role (user_id, role_id, login_name, source)
    values ('bea', ${`guest:${OTHER}`}, 'bea-b', 'federation')`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`insert into federation_peer (instance_id, name, url, card_key, card_at, projects)
    values (${OTHER}, 'Sede B', 'https://b.test', 'k', 0, true)`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  forget();
});
after(closeDatabase);

let codes = 0;
async function project() {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Obra",
        code: `E${(codes += 1)}`,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  return id as string;
}
const make = async (projectId: string, title: string, more = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as { id: string; ref: string };
const put = (id: string, roleId: string): any =>
  projects.projectMemberAdd!({
    as: "ana",
    data: { id, kind: "user", subjectId: "bea", roleId },
  });
const readRole = async () =>
  (await sql<{ id: string }>`select id from project_role where level = 1 limit 1`)[0]!.id;
const levelOf = async (id: string) =>
  (
    await sql<{ level: number }>`
      select level from project_access('bea') where project_id = ${id}`
  )[0]?.level;

test("somebody of another instance takes part only to look, however they come", async () => {
  const id = await project();
  assert.equal(await levelOf(id), undefined);
  assert.equal((await put(id, "integrante")).ok, false);
  ok(await put(id, await readRole()));
  assert.equal(Number(await levelOf(id)), 1);
  // Even if their role is changed for one that does more.
  await sql`update project_member set role_id = 'direccion' where user_id = 'bea'`;
  assert.equal(Number(await levelOf(id)), 1);
  const [alone] = await sql`select project_managed(${id}, (select id from project_member
    where project_id = ${id} and user_id = 'ana')) as managed`;
  assert.equal(alone!.managed, false);
  // They do not enter here, and nothing is given to them.
  assert.equal(((await projects.projectState!({ as: "bea", data: { ref: id } })) as any).ok, false);
  const given: any = await fn.packageCreate!({
    as: "ana",
    data: { projectId: id, typeId: "task", title: "Suya", assigneeId: "bea" },
  });
  assert.equal(given.ok, false);
});

test("one that may not go out takes nobody of another instance", async () => {
  const id = await project();
  await sql`update project set level = 'confidential' where id = ${id}`;
  assert.equal((await put(id, await readRole())).ok, false);
});

test("what they ask for: only what they reach, and what may go out", async () => {
  const id = await project();
  const open = await make(id, "Validar", { deadline: "2027-03-01" });
  const secret = await make(id, "Contraseñas", { classification: "confidential" });
  const reserved = await make(id, "Fuga");
  await sql`update work_package set reserved = true where id = ${reserved.id}`;
  const all = [open.ref, secret.ref, reserved.ref, "NADA-0001", secret.id];
  assert.deepEqual(await citedFor(sql, "bea", all), []);
  ok(await put(id, await readRole()));
  const found = await citedFor(sql, "bea", [...all, open.id]);
  assert.deepEqual(
    found.map((one) => [one.asked, one.id, one.title, one.due]),
    [
      [open.ref, open.id, "Validar", "2027-03-01"],
      [open.id, open.id, "Validar", "2027-03-01"],
    ],
  );
  await sql`update project set level = 'confidential' where id = ${id}`;
  assert.deepEqual(await citedFor(sql, "bea", [open.ref]), []);
});

test("no notice of a project goes to who is of another instance", async () => {
  const id = await project();
  ok(await put(id, await readRole()));
  const one = await make(id, "Contraseñas", { classification: "confidential" });
  const before = await sql`select count(*)::int as n from notice where user_id = 'bea'`;
  ok(
    await fn.packageComment!({
      as: "ana",
      data: { id: one.id, body: "@Bea mira", mentions: ["bea"] },
    }),
  );
  assert.deepEqual(await sql`select count(*)::int as n from notice where user_id = 'bea'`, before);
});

test("an organization of people of other instances manages nothing, nor sees what is reserved", async () => {
  const id = await project();
  await sql`insert into app_org (id, name) values ('fuera', 'Fuera') on conflict do nothing`;
  await sql`insert into app_org_member (org_id, user_id) values ('fuera', 'bea')
    on conflict do nothing`;
  await sql`insert into project_member (id, project_id, role_id, org_id, added_at)
    values (${randomUUID()}, ${id}, 'direccion', 'fuera', 0)`;
  assert.equal(Number(await levelOf(id)), 1);
  const [{ managed }] = await sql`select project_managed(${id}, (select id from project_member
    where project_id = ${id} and user_id = 'ana')) as managed`;
  assert.equal(managed, false);
  const lead: any = await projects.projectUpdate!({
    as: "ana",
    data: { id, version: 1, patch: { leadId: "bea" } },
  });
  assert.equal(lead.ok, false);
  await sql`insert into work_team (id, org_id, name, created_at) values ('t-fuera', 'fuera', 'Fuera', 0)
    on conflict do nothing`;
  await sql`insert into work_team_member (team_id, user_id, added_at) values ('t-fuera', 'bea', 0)
    on conflict do nothing`;
  const one = await make(id, "Fuga");
  await sql`update work_package set reserved = true, team_id = 't-fuera' where id = ${one.id}`;
  assert.deepEqual(await citedFor(sql, "bea", [one.ref]), []);
});

test("a citation keeps only ids, and is of who works in the package", async () => {
  const id = await project();
  const one = await make(id, "Entregar");
  const what = { instanceId: OTHER, projectId: "p-1", packageId: "w-1" };
  const add = (as: string, more = {}): any =>
    far.citationAdd!({ as, data: { id: one.id, ...what, ...more } });
  assert.equal((await add("lea")).ok, false);
  assert.equal((await add("ana", { instanceId: randomUUID() })).ok, false);
  ok(await add("ana"));
  ok(await add("ana"));
  const read = (as: string): any => far.citationsRead!({ as, data: { id: one.id } });
  assert.equal((await read("lea")).ok, false);
  const { citations, may } = ok(await read("ana"));
  assert.equal(may, true);
  assert.deepEqual(
    citations.map((each: any) => [each.instance, each.packageId]),
    [["Sede B", "w-1"]],
  );
  for (let n = 2; n <= 20; n += 1) ok(await add("ana", { packageId: `w-${n}` }));
  assert.equal((await add("ana", { packageId: "w-21" })).ok, false);
  const taken: any = await far.citationRemove!({
    as: "ana",
    data: { id: one.id, instanceId: OTHER, packageId: "w-1" },
  });
  ok(taken);
  const told = await sql<{ kind: string }>`
    select kind from work_change where package_id = ${one.id} and kind like '%cited'
      and kind <> 'cited'`;
  assert.equal(told.length, 1);
});
