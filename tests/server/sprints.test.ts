import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Sprints: who runs them, what they keep of each day, and what they never move. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let sprints: Functions;
let loads: Functions;
let days: { keepSprintDays: (on: typeof sql) => Promise<void> };

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  sprints = await loadFunctions("sprints.functions.ts");
  loads = await loadFunctions("load.functions.ts");
  days = (await loadFunctions("projects/sprint-days.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const id of ["blas", "carla"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false);
  assert.match(answer.error ?? "", says);
  return answer as any;
};

let codes = 0;
/** Ana runs it, Blas works in it and Carla reads. */
async function project(): Promise<string> {
  const code = `S${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${code}`,
        code,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["carla", "lectura"],
  ])
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId },
      }),
    );
  return id;
}
const make = async (projectId: string, more: Record<string, unknown> = {}) =>
  (
    ok(
      await work.packageCreate!({
        as: "ana",
        data: { projectId, typeId: "task", title: "Algo", ...more },
      }),
    ) as { id: string }
  ).id;
const version = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from work_package where id = ${id}`)[0]!.version,
  );
const change = async (as: string, id: string, patch: Record<string, unknown>) =>
  work.packageUpdate!({ as, data: { id, version: await version(id), patch } });
const step = async (as: string, id: string, transition: string, patch = {}) =>
  work.packageStep!({ as, data: { id, version: await version(id), transition, patch } });

const today = new Date().toISOString().slice(0, 10);
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const save = (as: string, projectId: string, more: Record<string, unknown> = {}) =>
  sprints.sprintSave!({
    as,
    data: {
      projectId,
      name: "Sprint",
      goal: "",
      startDate: today,
      endDate: inDays(6),
      capacityPoints: null,
      ...more,
    },
  });
const list = async (as: string, projectId: string) =>
  ok(await sprints.sprintsList!({ as, data: { projectId } }));
const read = async (as: string, id: string) => ok(await sprints.sprintRead!({ as, data: { id } }));
const start = async (as: string, id: string) =>
  sprints.sprintStart!({ as, data: { id, version: (await read("ana", id)).sprint.version } });
const end = async (as: string, id: string, to: string | null = null) =>
  sprints.sprintEnd!({ as, data: { id, version: (await read("ana", id)).sprint.version, to } });
const sprintOf = async (id: string) =>
  (await sql<{ s: string | null }>`select sprint_id as s from work_package where id = ${id}`)[0]!.s;

test("whoever manages makes and starts them, whoever works fills them, and entering moves no date", async () => {
  const id = await project();
  refused(await save("blas", id), /papel/);
  refused(await save("carla", id), /papel/);
  const sprint = ok(await save("ana", id)).id;
  const dated = await make(id, { startDate: inDays(1), endDate: inDays(20) });
  ok(await change("blas", dated, { sprintId: sprint, storyPoints: 5 }));
  const [row] = await sql<{ a: string; b: string; mode: string }>`
    select start_date::text as a, end_date::text as b, schedule_mode as mode from work_package
    where id = ${dated}
  `;
  assert.deepEqual([row!.a, row!.b, row!.mode], [inDays(1), inDays(20), "manual"]);
  refused(await start("blas", sprint), /papel/);
  ok(await start("ana", sprint));
  const found = await read("carla", sprint);
  assert.equal(found.sprint.state, "active");
  assert.deepEqual([found.sprint.figures.packages, found.sprint.figures.points], [1, 5]);
  // Its planned end is after the sprint: it is told, and nothing moves.
  assert.deepEqual(
    found.after.map((one: { id: string }) => one.id),
    [dated],
  );
  assert.equal(found.capacity, null, "the hours of its people are only for who manages");
  const another = ok(await save("ana", id, { name: "Otro" })).id;
  refused(await start("ana", another), /en marcha/);
  // A second one that nobody could start by the door either.
  await assert.rejects(sql`update project_sprint set state = 'active' where id = ${another}`);
});

test("the ones of another project, or that ended, take nothing", async () => {
  const [one, two] = [await project(), await project()];
  const theirs = ok(await save("ana", two)).id;
  const pkg = await make(one);
  refused(await change("blas", pkg, { sprintId: theirs }), /sprint/);
  const mine = ok(await save("ana", one)).id;
  ok(await start("ana", mine));
  ok(await end("ana", mine));
  refused(await change("blas", pkg, { sprintId: mine }), /ya terminó/);
  refused(await save("ana", one, { id: mine, version: 3 }), /ya terminó/);
  // Out of its project it leaves its sprint, and its history says so.
  const next = ok(await save("ana", one)).id;
  ok(await change("blas", pkg, { sprintId: next }));
  ok(await work.packageMove!({ as: "ana", data: { id: pkg, projectId: two } }));
  assert.equal(await sprintOf(pkg), null);
});

test("ending one keeps how it was left, and takes what is open where it is told", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id)).id;
  const next = ok(await save("ana", id, { name: "Siguiente" })).id;
  const [done, open, dropped] = [
    await make(id, { sprintId: sprint, storyPoints: 3 }),
    await make(id, { sprintId: sprint, storyPoints: 8 }),
    await make(id, { sprintId: sprint, storyPoints: 13 }),
  ];
  ok(await start("ana", sprint));
  ok(await step("blas", done!, "finish"));
  ok(await step("blas", dropped!, "cancel"));
  refused(await end("ana", sprint, sprint), /no existe|terminó/);
  assert.equal(ok(await end("ana", sprint, next)).moved, 1);
  assert.deepEqual(
    [await sprintOf(done!), await sprintOf(open!), await sprintOf(dropped!)],
    [sprint, next, sprint],
  );
  const all = await list("carla", id);
  const ended = all.sprints.find((one: { id: string }) => one.id === sprint);
  // As it was left: eleven points, three of them done, and what was cancelled out of it.
  assert.deepEqual(
    [ended.figures.points, ended.figures.pointsDone, ended.figures.packages],
    [11, 3, 2],
  );
  assert.deepEqual(all.velocity, { sprints: 1, points: 3, packages: 1 });
  // That they went when it ended is not a change of what it had to do.
  assert.deepEqual((await read("ana", sprint)).changes, []);
  const history = await sql<{ changes: { field: string; to: string }[] }>`
    select changes from work_change where package_id = ${open!} order by id desc limit 1
  `;
  assert.equal(history[0]!.changes[0]!.to, next);
});

test("what comes in and goes out once it started is told, but not what the reader cannot see", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id)).id;
  const [before, late, secret] = [
    await make(id, { sprintId: sprint }),
    await make(id),
    await make(id, { reserved: true, title: "Secreto" }),
  ];
  ok(await start("ana", sprint));
  await new Promise((resolve) => setTimeout(resolve, 5));
  ok(await change("blas", before!, { sprintId: null }));
  ok(await change("blas", late!, { sprintId: sprint }));
  ok(await change("ana", secret!, { sprintId: sprint, storyPoints: 2, endDate: inDays(30) }));
  const told = async (who: string) =>
    (await read(who, sprint)).changes.map((one: { packageId: string; into: boolean }) => [
      one.packageId,
      one.into,
    ]);
  assert.deepEqual(await told("ana"), [
    [secret, true],
    [late, true],
    [before, false],
  ]);
  assert.deepEqual(await told("carla"), [
    [late, true],
    [before, false],
  ]);
  const seen = await read("carla", sprint);
  assert.ok(!JSON.stringify(seen).includes("Secreto"));
  assert.deepEqual(seen.after, []);
});

test("each day keeps its last figures, and a day off is not made up", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id, { startDate: inDays(-3) })).id;
  const pkg = await make(id, { sprintId: sprint, storyPoints: 5, estimatedMinutes: 300 });
  ok(await start("ana", sprint));
  await sql`insert into project_sprint_day (sprint_id, day, packages, packages_done, points,
    points_done, minutes, minutes_left, taken_at) values (${sprint}, ${inDays(-3)}::date, 1, 0, 5, 0, 300, 300, 0)`;
  ok(await change("blas", pkg, { remainingMinutes: 120 }));
  await days.keepSprintDays(sql);
  await days.keepSprintDays(sql);
  const kept = await sql<{ day: string; left: number }>`
    select day::text as day, minutes_left as left from project_sprint_day where sprint_id = ${sprint}
    order by day
  `;
  assert.deepEqual(
    kept.map((one) => [one.day, Number(one.left)]),
    [
      [inDays(-3), 300],
      [today, 120],
    ],
  );
  const found = await read("ana", sprint);
  assert.deepEqual(found.range, { from: inDays(-3), to: inDays(6) });
  assert.equal(found.days.length, 2);
});

test("the effort of one with others inside the sprint is theirs, and is not added twice", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id)).id;
  const parent = await make(id, { sprintId: sprint, storyPoints: 5, estimatedMinutes: 600 });
  await make(id, { sprintId: sprint, parentId: parent, estimatedMinutes: 200 });
  await make(id, { parentId: parent, estimatedMinutes: 999 });
  const { figures } = (await read("ana", sprint)).sprint;
  assert.deepEqual([figures.packages, figures.points, figures.minutes], [2, 5, 200]);
});

test("a package without dates loads its person over the days of its sprint", async () => {
  await sql`insert into work_calendar (id, scope, week, time_zone, updated_at) values
    ('c', 'instance', ${JSON.stringify(Array(7).fill([[540, 1020]]))}::jsonb, 'UTC', 1)`;
  const id = await project();
  const sprint = ok(await save("ana", id, { startDate: inDays(1), endDate: inDays(2) })).id;
  await make(id, { sprintId: sprint, assigneeId: "blas", estimatedMinutes: 600 });
  const ask = { scope: { kind: "project", projectId: id }, from: today, unit: "day", count: 4 };
  const { load } = ok(await loads.loadRead!({ as: "ana", data: ask }));
  const blas = load.people.find((one: { id: string }) => one.id === "blas");
  assert.deepEqual(
    blas.cells.map((cell: { here: number }) => cell.here),
    [0, 300, 300, 0],
  );
  assert.equal(blas.undated, 0);
  const found = await read("ana", sprint);
  assert.deepEqual(found.capacity, { people: 1, minutes: 960, without: 0 });
  await sql`delete from work_calendar where id = 'c'`;
});

test("the retrospective is of the team, and nobody writes over another", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id)).id;
  const write = (as: string, version: number, text: string) =>
    sprints.sprintRetro!({ as, data: { id: sprint, version, text } });
  refused(await write("blas", 1, "Antes de tiempo"), /todavía no/);
  ok(await start("ana", sprint));
  refused(await write("carla", 2, "Solo leo"), /papel/);
  ok(await write("blas", 2, "Menos a la vez"));
  refused(await write("ana", 2, "Lo mío"), /mientras lo editabas/);
  assert.equal((await read("carla", sprint)).retro, "Menos a la vez");
});

test("one that did not start is taken out, and its packages go back; the rest stay", async () => {
  const id = await project();
  const sprint = ok(await save("ana", id)).id;
  const pkg = await make(id, { sprintId: sprint });
  refused(await sprints.sprintRemove!({ as: "blas", data: { id: sprint } }), /papel/);
  assert.equal(ok(await sprints.sprintRemove!({ as: "ana", data: { id: sprint } })).moved, 1);
  assert.equal(await sprintOf(pkg), null);
  const { backlog } = await list("ana", id);
  assert.deepEqual(backlog, { packages: 1, unpointed: 1 });
  await person("eva", "miembro");
  refused(await sprints.sprintsList!({ as: "eva", data: { projectId: id } }), /no existe/);
  const other = ok(await save("ana", id)).id;
  refused(await sprints.sprintRead!({ as: "eva", data: { id: other } }), /no existe/);
});
