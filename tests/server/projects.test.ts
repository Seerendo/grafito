import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The projects, through the functions the window calls, each with who calls it. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let fn: Functions;
let orgs: Functions;
let extensions: { forgetExtensionChoice: (id?: string) => void };

const turn = async (on: boolean) => {
  await sql`update app_plugin set enabled = ${on} where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
};

before(async () => {
  fn = await loadFunctions("projects.functions.ts");
  orgs = await loadFunctions("orgs.functions.ts");
  extensions = (await loadFunctions("extensions.ts")) as never;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe'), ('nada', 'Nada')`;
  await sql`
    insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')
  `;
  await person("root", "admin");
  for (const id of ["ana", "blas"]) await person(id, "jefe");
  for (const id of ["carla", "dani"]) await person(id, "miembro");
  await person("eva", "nada");
  await sql`
    insert into app_org (id, name, parent_id) values
      ('o1', 'Central', null), ('o2', 'Norte', 'o1'), ('o3', 'Ajena', null)
  `;
  await sql`
    insert into app_org_member (org_id, user_id)
    values ('o1', 'ana'), ('o2', 'carla'), ('o3', 'blas'), ('o1', 'dani')
  `;
});
after(closeDatabase);

let codes = 0;
async function project(as: string, more: Record<string, unknown> = {}): Promise<string> {
  const answer = await fn.projectCreate!({
    as,
    data: {
      name: `Proyecto ${(codes += 1)}`,
      code: `T${codes}`,
      kind: "project",
      orgId: "o1",
      parentId: null,
      templateId: null,
      ...more,
    },
  });
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer.id as string;
}
const read = (as: string, ref: string) => fn.projectState!({ as, data: { ref } });
const add = (as: string, id: string, kind: string, subjectId: string, roleId: string) =>
  fn.projectMemberAdd!({ as, data: { id, kind, subjectId, roleId } });
const change = (as: string, id: string, version: number, patch: Record<string, unknown>) =>
  fn.projectUpdate!({ as, data: { id, version, patch } });
const level = async (who: string, id: string) =>
  Number(
    (
      await sql<{
        level: number;
      }>`select level from project_access(${who}) where project_id = ${id}`
    )[0]?.level ?? 0,
  );

test("the extension comes off, and while it is off no door opens for anybody", async () => {
  // Every function of the file, read from it: one that forgets the door fails here.
  const doors = [
    ...readFileSync("src/server/projects.functions.ts", "utf8").matchAll(
      /export const (\w+) = createServerFn/g,
    ),
  ].map((found) => found[1]!);
  assert.ok(doors.length >= 20);
  const data = {
    ref: "x",
    id: "x",
    name: "x",
    code: "XX",
    kind: "project",
    orgId: "o1",
    parentId: null,
    templateId: null,
    version: 1,
    patch: {},
    archived: true,
    query: "",
    subjectId: "x",
    roleId: "direccion",
    rights: [],
    memberId: "x",
    userId: "x",
    member: true,
    level: 1,
    color: "blue",
    category: null,
    ids: [],
  };
  const special: Record<string, Record<string, unknown>> = {
    projectChoiceSave: { kind: "priority" },
    projectCandidates: { kind: "user" },
    projectMemberAdd: { kind: "user" },
  };
  for (const name of doors)
    for (const as of ["root", "ana"]) {
      const answer = await fn[name]!({ as, data: { ...data, ...special[name] } });
      assert.deepEqual(
        [name, answer.ok, answer.error],
        [name, false, "Los proyectos no están activados."],
      );
    }
  await turn(true);
  for (const name of doors) {
    const answer = await fn[name]!({ as: "eva", data: { ...data, ...special[name] } });
    assert.equal(answer.error, "No tienes permiso para usar los proyectos.", name);
  }
});

test("a project is only for who is in it, and who is not cannot tell it from none", async () => {
  const id = await project("ana");
  assert.equal((await read("ana", id)).project.level, 3);
  const [hidden, none] = [await read("carla", id), await read("carla", "nothing")];
  assert.deepEqual(hidden, none);
  assert.equal(hidden.code, "missing");
  for (const attempt of [
    fn.projectChanges!({ as: "carla", data: { id } }),
    fn.projectPeople!({ as: "carla", data: { id } }),
    fn.projectCandidates!({ as: "carla", data: { id, kind: "user", query: "" } }),
    fn.projectArchive!({ as: "carla", data: { id, archived: true } }),
    fn.projectDelete!({ as: "carla", data: { id, code: `T${codes}` } }),
    change("carla", id, 1, { name: "Mío" }),
    add("carla", id, "user", "carla", "direccion"),
  ])
    assert.equal((await attempt).code, "missing");
  const list = await fn.projectsList!({ as: "carla", data: {} });
  assert.deepEqual(list.projects, []);
  // Asking for all of them is only for whom passes them.
  assert.deepEqual((await fn.projectsList!({ as: "carla", data: { all: true } })).projects, []);
  // The system's administrator sees them all from the start, and may ask for only theirs.
  const every = await fn.projectsList!({ as: "root", data: {} });
  assert.ok(every.projects.some((one: { id: string }) => one.id === id));
  assert.deepEqual((await fn.projectsList!({ as: "root", data: { all: false } })).projects, []);
});

test("an administrator runs every project without being in any", async () => {
  // The one they make has nobody in it, and they still run it.
  const made = await project("root");
  let seen = (await read("root", made)).project;
  assert.deepEqual([seen.level, seen.members], [3, []]);
  // One of somebody else: they change it, and may take out who ran it.
  const id = await project("ana");
  seen = (await read("root", id)).project;
  assert.equal(seen.level, 3);
  assert.equal((await change("root", id, seen.version, { name: "Con otro nombre" })).ok, true);
  const out = (as: string) =>
    fn.projectMemberSet!({ as, data: { id, memberId: seen.members[0].id, roleId: null } });
  assert.equal((await out("ana")).ok, false, "nobody else leaves it with no one");
  assert.equal((await out("root")).ok, true);
  assert.equal((await read("ana", id)).code, "missing");
  assert.equal((await read("root", id)).project.level, 3);
});

test("each role goes as far as its level", async () => {
  const id = await project("ana");
  assert.equal((await add("ana", id, "user", "carla", "lectura")).ok, true);
  assert.equal((await read("carla", id)).project.level, 1);
  assert.equal((await change("carla", id, 1, { name: "X" })).code, "forbidden");
  assert.equal((await add("carla", id, "user", "dani", "direccion")).code, "forbidden");
  // Being told: the bell of who was added.
  const bell = await sql`select 1 from notice where user_id = 'carla' and kind = 'project'`;
  assert.equal(bell.length, 1);
  assert.equal((await add("ana", id, "user", "carla", "lectura")).ok, false);
  assert.equal((await add("ana", id, "user", "eva", "lectura")).ok, false);
  assert.equal((await add("ana", id, "user", "nobody", "lectura")).ok, false);
});

test("through a team and an organization, for as long as one is in them", async () => {
  const id = await project("ana");
  const team = await fn.teamCreate!({ as: "root", data: { orgId: "o1", name: "Equipo A" } });
  assert.equal(team.ok, true, team.error ?? "");
  const put = (userId: string, member = true) =>
    fn.teamMemberSet!({ as: "root", data: { id: team.id, userId, member } });
  // Of an organization below: hers too. Of another: no.
  assert.equal((await put("carla")).ok, true);
  assert.equal((await put("blas")).ok, false);
  assert.equal((await add("ana", id, "team", team.id, "integrante")).ok, true);
  assert.equal(await level("carla", id), 2);
  await sql`delete from app_org_member where user_id = 'carla'`;
  assert.equal(await level("carla", id), 0);
  await sql`insert into app_org_member (org_id, user_id) values ('o2', 'carla')`;
  await fn.teamUpdate!({ as: "root", data: { id: team.id, archived: true } });
  assert.equal(await level("carla", id), 0);
  await fn.teamUpdate!({ as: "root", data: { id: team.id, archived: false } });
  await put("carla", false);
  assert.equal(await level("carla", id), 0);
  assert.equal((await add("ana", id, "org", "o1", "lectura")).ok, true);
  assert.equal(await level("carla", id), 1);
  assert.equal(await level("blas", id), 0);
  // Nobody sets teams up but who configures or runs the organization.
  assert.equal(
    (await fn.teamCreate!({ as: "ana", data: { orgId: "o1", name: "B" } })).code,
    "forbidden",
  );
  assert.equal(
    (await fn.teamMemberSet!({ as: "carla", data: { id: team.id, userId: "carla", member: true } }))
      .code,
    "forbidden",
  );
});

test("the last one who runs it stays, and anybody else may leave", async () => {
  const id = await project("ana");
  const mine = (await read("ana", id)).project.members[0].id;
  const set = (as: string, memberId: string, roleId: string | null) =>
    fn.projectMemberSet!({ as, data: { id, memberId, roleId } });
  assert.equal((await set("ana", mine, null)).ok, false);
  assert.equal((await set("ana", mine, "lectura")).ok, false);
  await add("ana", id, "user", "carla", "integrante");
  const members = (await read("ana", id)).project.members;
  const hers = members.find((one: { subjectId: string }) => one.subjectId === "carla").id;
  assert.equal((await set("carla", mine, null)).code, "forbidden");
  assert.equal((await set("carla", hers, "direccion")).code, "forbidden");
  assert.equal((await set("carla", hers, null)).ok, true);
  assert.equal((await read("carla", id)).ok, false);
  await add("ana", id, "user", "dani", "direccion");
  assert.equal((await set("ana", mine, null)).ok, true);
  assert.equal((await read("ana", id)).ok, false);
});

test("two people at once: who arrives late is told, and the history keeps both sides", async () => {
  const id = await project("ana");
  const first = await change("ana", id, 1, {
    name: "Nuevo nombre",
    labels: ["Uno", "uno", " dos "],
    startDate: "2027-01-10",
    endDate: "2027-02-10",
    stateId: "project-active",
  });
  assert.deepEqual([first.ok, first.version], [true, 2], first.error ?? "");
  assert.equal((await change("ana", id, 1, { name: "Tarde" })).code, "conflict");
  // What does not change says nothing.
  assert.equal((await change("ana", id, 2, { name: "Nuevo nombre" })).version, 2);
  assert.equal((await change("ana", id, 2, { endDate: "2027-01-01" })).ok, false);
  const { project: now } = await read("ana", id);
  assert.deepEqual(now.labels, ["Uno", "dos"]);
  assert.deepEqual([now.startDate, now.endDate], ["2027-01-10", "2027-02-10"]);
  const { changes } = await fn.projectChanges!({ as: "ana", data: { id } });
  const update = changes[0];
  assert.deepEqual(
    update.changes.find((one: { field: string }) => one.field === "stateId"),
    { field: "stateId", from: "Planificado", to: "En curso" },
  );
  assert.equal(changes.at(-1).kind, "created");
});

test("a team that is put away, or empty, runs nothing", async () => {
  const id = await project("ana");
  const team = await fn.teamCreate!({
    as: "root",
    data: { orgId: "o1", name: "Equipo que dirige" },
  });
  const put = (member: boolean) =>
    fn.teamMemberSet!({ as: "root", data: { id: team.id, userId: "dani", member } });
  const archive = (archived: boolean) =>
    fn.teamUpdate!({ as: "root", data: { id: team.id, archived } });
  await put(true);
  await add("ana", id, "team", team.id, "direccion");
  const mine = (await read("ana", id)).project.members.find(
    (one: { subjectId: string }) => one.subjectId === "ana",
  ).id;
  const leave = () =>
    fn.projectMemberSet!({ as: "ana", data: { id, memberId: mine, roleId: null } });
  assert.equal((await archive(true)).ok, true);
  assert.equal((await leave()).ok, false);
  await archive(false);
  await sql`delete from app_org_member where user_id = 'dani'`;
  assert.equal((await leave()).ok, false);
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'dani')`;
  assert.equal((await leave()).ok, true);
  // Now the team is all there is.
  assert.match((await archive(true)).error!, /solo dirige/);
  assert.match((await put(false)).error!, /solo dirige/);
  assert.equal(await level("dani", id), 3);
});

test("who leads it stops leading it when they go, and it is written down", async () => {
  const id = await project("ana");
  await add("ana", id, "user", "carla", "integrante");
  assert.equal((await change("ana", id, 1, { leadId: "dani" })).ok, false);
  assert.equal((await change("ana", id, 1, { leadId: "carla" })).ok, true);
  const people = await fn.projectPeople!({ as: "ana", data: { id } });
  assert.deepEqual(
    people.people.map((one: { id: string }) => one.id),
    ["ana", "carla"],
  );
  const hers = (await read("ana", id)).project.members.find(
    (one: { subjectId: string }) => one.subjectId === "carla",
  ).id;
  await fn.projectMemberSet!({ as: "ana", data: { id, memberId: hers, roleId: null } });
  const now = (await read("ana", id)).project;
  assert.deepEqual([now.leadId, now.version], [null, 3]);
  const { changes } = await fn.projectChanges!({ as: "ana", data: { id } });
  assert.deepEqual(changes[0].changes, [{ field: "leadId", from: "carla", to: null }]);
});

test("nobody writes over the history", async () => {
  const id = await project("ana");
  await assert.rejects(async () => sql`update work_change set kind = 'x' where project_id = ${id}`);
  await assert.rejects(async () => sql`delete from work_change where project_id = ${id}`);
  await assert.rejects(
    async () => sql`update work_change set actor_name = 'Otra' where project_id = ${id}`,
  );
});

test("a code is one of the whole installation, and for ever", async () => {
  const id = await project("ana", { code: "MPI" });
  const other = await fn.projectCreate!({
    as: "blas",
    data: {
      name: "Otro",
      code: "mpi",
      kind: "project",
      orgId: "o3",
      parentId: null,
      templateId: null,
    },
  });
  assert.equal(other.code, "conflict");
  for (const code of ["", "M", "1AB", "A-B", "ÑAN"])
    assert.equal((await change("ana", id, 1, { code })).ok, false, code);
  assert.equal((await change("ana", id, 1, { code: "MPX" })).ok, true);
  assert.equal((await read("ana", "mpi")).project.code, "MPX");
  assert.equal((await change("ana", id, 2, { code: "MPI" })).ok, true);
  await fn.projectArchive!({ as: "ana", data: { id, archived: true } });
  assert.equal((await fn.projectDelete!({ as: "ana", data: { id, code: "MPX" } })).ok, false);
  assert.equal((await fn.projectDelete!({ as: "ana", data: { id, code: "MPI" } })).ok, true);
  assert.equal((await read("root", "MPI")).code, "missing");
  assert.equal(
    (
      await fn.projectCreate!({
        as: "ana",
        data: {
          name: "O",
          code: "MPI",
          kind: "project",
          orgId: "o1",
          parentId: null,
          templateId: null,
        },
      })
    ).code,
    "conflict",
  );
  assert.notEqual(
    (await fn.projectCode!({ as: "ana", data: { name: "Mi Plan Institucional" } })).code,
    "MPI",
  );
});

test("projects inside others: no circles, no people inherited, no names given away", async () => {
  const top = await project("ana", { kind: "program" });
  const inside = await project("ana", { parentId: top });
  const circle = await change("ana", top, 1, { parentId: inside });
  assert.equal(circle.ok, false);
  assert.equal((await change("ana", top, 1, { parentId: top })).ok, false);
  await add("ana", inside, "user", "carla", "lectura");
  assert.equal(await level("carla", top), 0);
  const seen = (await read("carla", inside)).project;
  assert.deepEqual([seen.parentId, seen.parent], [null, null]);
  // Hung from somebody else's project: not without running it.
  assert.equal(
    (
      await fn.projectCreate!({
        as: "blas",
        data: {
          name: "B",
          code: "BLA",
          kind: "project",
          orgId: "o3",
          parentId: top,
          templateId: null,
        },
      })
    ).code,
    "missing",
  );
  await fn.projectArchive!({ as: "ana", data: { id: top, archived: true } });
  const refused = await fn.projectDelete!({ as: "ana", data: { id: top, code: `T${codes - 1}` } });
  assert.match(refused.error!, /dentro/);
});

test("archived it is only read, until it is brought back", async () => {
  const id = await project("ana");
  assert.match(
    (await fn.projectDelete!({ as: "ana", data: { id, code: `T${codes}` } })).error!,
    /Archívalo/,
  );
  await fn.projectArchive!({ as: "ana", data: { id, archived: true } });
  assert.match((await change("ana", id, 2, { name: "X" })).error!, /archivado/);
  assert.match((await add("ana", id, "user", "carla", "lectura")).error!, /archivado/);
  assert.equal((await fn.projectArchive!({ as: "ana", data: { id, archived: false } })).ok, true);
  assert.equal((await add("ana", id, "user", "carla", "lectura")).ok, true);
});

test("from a template: its texts and its roles for teams, not its people", async () => {
  const template = await project("ana", { template: true });
  await change("ana", template, 1, { description: "Qué se hace", labels: ["plan"] });
  await add("ana", template, "org", "o2", "integrante");
  await add("ana", template, "user", "dani", "direccion");
  const id = await project("ana", { templateId: template });
  const { project: made } = await read("ana", id);
  assert.deepEqual(
    [made.description, made.labels, made.template],
    ["Qué se hace", ["plan"], false],
  );
  assert.deepEqual(made.members.map((one: { subjectId: string }) => one.subjectId).sort(), [
    "ana",
    "o2",
  ]);
  const lists = await Promise.all(
    [true, false].map((templates) => fn.projectsList!({ as: "ana", data: { templates } })),
  );
  const has = (list: { projects?: { id: string }[] }) =>
    list.projects!.some((one) => one.id === template);
  assert.deepEqual(lists.map(has as never), [true, false]);
  // Another's template is not there for who does not reach it.
  const stolen = await fn.projectCreate!({
    as: "blas",
    data: {
      name: "B",
      code: "BLB",
      kind: "project",
      orgId: "o3",
      parentId: null,
      templateId: template,
    },
  });
  assert.equal(stolen.code, "missing");
});

test("only in one's own organizations, and in those that have projects", async () => {
  const make = (as: string, orgId: string, code: string) =>
    fn.projectCreate!({
      as,
      data: { name: "P", code, kind: "project", orgId, parentId: null, templateId: null },
    });
  assert.equal((await make("carla", "o2", "ORGA")).code, "forbidden");
  assert.equal((await make("ana", "o3", "ORGA")).code, "forbidden");
  assert.equal((await fn.projectOrgsSave!({ as: "ana", data: { ids: ["o3"] } })).code, "forbidden");
  assert.equal((await fn.projectOrgsSave!({ as: "root", data: { ids: ["o3"] } })).ok, true);
  assert.equal((await make("ana", "o1", "ORGA")).code, "forbidden");
  assert.equal((await make("blas", "o3", "ORGA")).ok, true);
  await fn.projectOrgsSave!({ as: "root", data: { ids: [] } });
  assert.equal((await make("ana", "o1", "ORGB")).ok, true);
  assert.match((await orgs.deleteOrgFn!({ as: "root", data: { id: "o3" } })).error!, /proyectos/);
  // One that only takes part in a project of others: it may be who runs it.
  await sql`insert into app_org (id, name) values ('o4', 'Invitada')`;
  const shared = await project("ana");
  await add("ana", shared, "org", "o4", "lectura");
  assert.match((await orgs.deleteOrgFn!({ as: "root", data: { id: "o4" } })).error!, /participa/);
  // From above too: what is inside would go with it.
  await sql`update app_org set parent_id = 'o1' where id = 'o3'`;
  assert.match((await orgs.deleteOrgFn!({ as: "root", data: { id: "o1" } })).error!, /proyectos/);
  await sql`update app_org set parent_id = null where id = 'o3'`;
});

test("the roles and the lists: only who configures, and never without somebody who runs", async () => {
  const save = (as: string, data: Record<string, unknown>) => fn.projectRoleSave!({ as, data });
  assert.equal((await save("ana", { name: "Jefa", level: 3 })).code, "forbidden");
  assert.equal((await save("root", { id: "direccion", name: "Dirección", level: 1 })).ok, false);
  assert.equal((await save("root", { name: "calidad", level: 2 })).ok, false);
  const made = await save("root", { name: "Dirección técnica", level: 3 });
  assert.equal(made.ok, true);
  // There is another role that runs, but the projects have nobody with it.
  assert.match(
    (await save("root", { id: "direccion", name: "Dirección", level: 2 })).error!,
    /solo dirige/,
  );
  const choice = await fn.projectChoiceSave!({
    as: "root",
    data: { kind: "priority", name: "Crítica", color: "red", category: null },
  });
  assert.equal(choice.ok, true);
  const id = await project("ana");
  assert.equal((await change("ana", id, 1, { stateId: choice.id })).ok, false);
  assert.equal((await change("ana", id, 1, { priorityId: choice.id })).ok, true);
});

test("an administrator who passes leaves a trace, and an account that goes leaves the history", async () => {
  const id = await project("blas", { orgId: "o3" });
  assert.equal((await read("root", id)).project.passing, true);
  await new Promise((done) => setTimeout(done, 50));
  const seen = await sql`select 1 from audit_event where target = ${id} and detail like 'Entra %'`;
  assert.equal(seen.length, 1);
  await sql`delete from "user" where id = 'blas'`;
  const { changes } = await fn.projectChanges!({ as: "root", data: { id } });
  assert.equal(changes.at(-1).actorName, "blas");
  const list = await fn.projectsList!({ as: "root", data: { all: true } });
  assert.equal(list.projects.find((one: { id: string }) => one.id === id).unmanaged, true);
});

test("the rule in SQL says the same as a slower one, over many organizations and teams", async () => {
  // A generator with a seed: a failure can be repeated.
  let seed = 7;
  const roll = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  const [who, places, groups, works] = [ids("fu", 12), ids("fo", 8), ids("ft", 6), ids("fp", 20)];
  const parent = new Map(places.map((id, i) => [id, i && roll(3) ? places[roll(i)]! : null]));
  const belongs = new Map(who.map((id) => [id, new Set(places.filter(() => roll(5) === 0))]));
  const teamOrg = new Map(groups.map((id) => [id, places[roll(8)]!]));
  const inTeam = new Map(groups.map((id) => [id, new Set(who.filter(() => roll(3) === 0))]));
  const LEVELS = { direccion: 3, integrante: 2, lectura: 1 } as const;
  const roles = Object.keys(LEVELS) as (keyof typeof LEVELS)[];
  const given: { project: string; role: keyof typeof LEVELS; kind: string; id: string }[] = [];
  const home = new Map(works.map((id) => [id, { org: places[roll(8)]!, open: roll(4) === 0 }]));
  for (const id of who)
    await sql`insert into "user" (id, name, email, "emailVerified") values (${id}, ${id}, ${`${id}@x.test`}, true)`;
  for (const [id, up] of parent)
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${id}, ${up})`;
  for (const [id, set] of belongs)
    for (const org of set)
      await sql`insert into app_org_member (org_id, user_id) values (${org}, ${id})`;
  for (const [id, org] of teamOrg)
    await sql`insert into work_team (id, org_id, name, created_at) values (${id}, ${org}, ${id}, 0)`;
  for (const [id, set] of inTeam)
    for (const one of set)
      await sql`insert into work_team_member (team_id, user_id, added_at) values (${id}, ${one}, 0)`;
  for (const [id, { org, open }] of home) {
    await sql`
      insert into project (id, org_id, name, state_id, visibility, created_at, updated_at)
      values (${id}, ${org}, ${id}, 'project-active', ${open ? "org" : "members"}, 0, 0)
    `;
    for (let n = roll(4); n > 0; n -= 1) {
      const kind = ["user", "team", "org"][roll(3)]!;
      const subject =
        kind === "user" ? who[roll(12)]! : kind === "team" ? groups[roll(6)]! : places[roll(8)]!;
      const role = roles[roll(3)]!;
      const rows = await sql.query(
        `insert into project_member (id, project_id, role_id, ${kind}_id, added_at)
         values (gen_random_uuid()::text, $1, $2, $3, 0) on conflict do nothing returning id`,
        [id, role, subject],
      );
      if (rows.length) given.push({ project: id, role, kind, id: subject });
    }
  }
  const isOf = (one: string, org: string) =>
    [...belongs.get(one)!].some((start) => {
      for (let at: string | null = start; at; at = parent.get(at) ?? null)
        if (at === org) return true;
      return false;
    });
  let reached = 0;
  for (const one of who) {
    const rows = await sql<{
      project_id: string;
      level: number;
    }>`select * from project_access(${one})`;
    const got = new Map(rows.map((row) => [row.project_id, Number(row.level)]));
    for (const id of works) {
      let expected = home.get(id)!.open && isOf(one, home.get(id)!.org) ? 1 : 0;
      for (const item of given.filter((entry) => entry.project === id)) {
        const has =
          item.kind === "user"
            ? item.id === one
            : item.kind === "org"
              ? isOf(one, item.id)
              : inTeam.get(item.id)!.has(one) && isOf(one, teamOrg.get(item.id)!);
        if (has) expected = Math.max(expected, LEVELS[item.role]);
      }
      assert.equal(got.get(id) ?? 0, expected, `${one} in ${id}`);
      if (expected) reached += 1;
    }
  }
  assert.ok(reached > 20, `${reached} reached`);
});
