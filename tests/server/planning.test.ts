import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The plan of a project: calendars, what waits for what, the preview and what is written. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let plans: Functions;
let setup: Functions;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  setup = await loadFunctions("work-setup.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani"]) await person(id, "miembro");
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

const DAY: [number, number][] = [
  [480, 720],
  [780, 1020],
];
const WEEK = [DAY, DAY, DAY, DAY, DAY, [], []];
const holiday = (from: string, to = from, label = "Fiesta") => ({ from, to, hours: null, label });
const saveCalendar = async (as: string, data: Record<string, unknown>) => {
  const { scope, ownerId = null } = data;
  const read = await plans.workCalendar!({ as, data: { scope, ownerId } });
  const version = read.ok ? (read as any).calendar.own.version : 0;
  return plans.workCalendarSave!({
    as,
    data: { ownerId, version, week: null, timeZone: null, exceptions: [], ...data },
  });
};
const instance = async () =>
  ok(await saveCalendar("root", { scope: "instance", week: WEEK, timeZone: "Europe/Madrid" }));

let codes = 0;
/** Ana runs it, Blas works in it and Carla reads. It starts on Monday 4 January 2027. */
async function project(code = `P${(codes += 1)}`): Promise<string> {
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
  await sql`update project set start_date = '2027-01-04' where id = ${id}`;
  return id;
}
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  (
    ok(
      await work.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
    ) as { id: string }
  ).id;
const auto = (projectId: string, title: string, durationDays: number, more = {}) =>
  make(projectId, title, { scheduleMode: "auto", durationDays, ...more });
const row = async (id: string) =>
  (
    await sql<{ start: string | null; end: string | null; version: number }>`
      select start_date as start, end_date as "end", version from work_package where id = ${id}
    `
  )[0]!;
const dates = async (id: string) => {
  const { start, end } = await row(id);
  return `${start?.slice(5) ?? "-"} ${end?.slice(5) ?? "-"}`;
};
const change = (as: string, projectId: string, data: Record<string, unknown>) =>
  plans.planChange!({ as, data: { projectId, ...data } });
const after1 = (from: string, to: string, more = {}) => ({ from, to, type: "FS", ...more });
/** Ask, and accept what it says. */
async function accept(as: string, projectId: string, data: Record<string, unknown>) {
  const asked = ok(await change(as, projectId, data));
  assert.equal(asked.state, "preview", "it moves others");
  const done = ok(await change(as, projectId, { ...data, accept: asked.preview.fingerprint }));
  assert.equal(done.state, "done");
  return { preview: asked.preview, done };
}
const kinds = async (id: string) =>
  (
    await sql<{ kind: string }>`select kind from work_change where package_id = ${id} order by id`
  ).map((one) => one.kind);

test("without a calendar dates are written by hand, and nothing is worked out", async () => {
  const id = await project();
  const [a, b] = [await make(id, "A"), await make(id, "B")];
  const patch = { startDate: "2027-01-04", endDate: "2027-01-08" };
  const done = ok(await change("ana", id, { items: [{ id: a, version: 1, patch }] }));
  assert.equal(done.state, "done");
  assert.equal(await dates(a), "01-04 01-08");
  refused(await change("ana", id, { link: [after1(a, b)] }), /qué días se trabaja/);
  refused(await change("ana", id, { replan: true }), /qué días se trabaja/);
  assert.equal((await sql`select 1 from work_dependency`).length, 0, "nothing is left of it");
  const { plan } = ok(await plans.planRead!({ as: "carla", data: { projectId: id } }));
  assert.equal(plan.noCalendar, true);
  assert.equal(plan.rows.length, 2);
});

test("calendars: who may change them, what they refuse, and the version they are changed on", async () => {
  const id = await project();
  for (const as of ["ana", "blas"])
    refused(
      await saveCalendar(as, { scope: "instance", week: WEEK, timeZone: "Europe/Madrid" }),
      /rol/,
    );
  refused(await saveCalendar("root", { scope: "instance", week: WEEK }), /zona horaria/);
  await instance();
  refused(await saveCalendar("ana", { scope: "org", ownerId: "o1" }), /rol/);
  refused(await saveCalendar("root", { scope: "org", ownerId: "nada" }), /no existe/);
  refused(await saveCalendar("blas", { scope: "project", ownerId: id }), /papel/);
  refused(await saveCalendar("dani", { scope: "project", ownerId: id }), /no existe|acceso/);
  refused(await saveCalendar("ana", { scope: "person", ownerId: "blas" }), /propio/);
  for (const week of [
    [[[600, 500]], [], [], [], [], [], []],
    [
      [
        [480, 720],
        [700, 800],
      ],
      [],
      [],
      [],
      [],
      [],
      [],
    ],
    [[], [], [], [], [], [], []],
  ])
    refused(await saveCalendar("ana", { scope: "project", ownerId: id, week }), /horas|laborable/);
  refused(
    await saveCalendar("ana", {
      scope: "project",
      ownerId: id,
      exceptions: [holiday("2027-01-08", "2027-01-04")],
    }),
    /anterior/,
  );
  ok(
    await saveCalendar("ana", {
      scope: "project",
      ownerId: id,
      exceptions: [holiday("2027-01-06")],
    }),
  );
  const data = {
    scope: "project",
    ownerId: id,
    version: 0,
    week: null,
    timeZone: null,
    exceptions: [],
  };
  refused(await plans.workCalendarSave!({ as: "ana", data }), /Alguien cambió/);
  const { calendar } = ok(
    await plans.workCalendar!({ as: "carla", data: { scope: "project", ownerId: id } }),
  );
  assert.deepEqual(calendar.own.exceptions, [holiday("2027-01-06")]);
  assert.deepEqual(calendar.above.week, WEEK);
  assert.equal(calendar.above.timeZone, "Europe/Madrid");
  // Of a person no reason is kept.
  ok(
    await saveCalendar("blas", {
      scope: "person",
      ownerId: "blas",
      exceptions: [holiday("2027-03-01", "2027-03-05", "Operación")],
    }),
  );
  const kept = await sql<{ label: string }>`
    select x.label from work_calendar_exception x join work_calendar c on c.id = x.calendar_id
    where c.user_id = 'blas'
  `;
  assert.deepEqual(kept, [{ label: "" }]);
  await sql`delete from work_calendar where user_id = 'blas'`;
});

test("what moves others is shown first, and is written exactly as it was shown", async () => {
  await instance();
  const id = await project();
  const [a, b, c] = [await auto(id, "A", 3), await auto(id, "B", 2), await auto(id, "C", 1)];
  const link = [after1(a, b), after1(b, c, { lag: 1 })];
  const asked = ok(await change("ana", id, { link }));
  assert.equal(asked.state, "preview");
  assert.equal(asked.preview.may, true);
  assert.deepEqual(
    asked.preview.changes.map((one: any) => [one.title, one.after.start, one.after.finish]),
    [
      ["A", "2027-01-04", "2027-01-06"],
      ["B", "2027-01-07", "2027-01-08"],
      ["C", "2027-01-12", "2027-01-12"],
    ],
  );
  assert.equal(await dates(a), "- -", "a preview writes nothing");
  assert.equal((await sql`select 1 from work_dependency where to_id = ${b}`).length, 0);
  assert.equal((await row(a)).version, 1);

  const done = ok(await change("ana", id, { link, accept: asked.preview.fingerprint }));
  assert.equal(done.state, "done");
  assert.equal(done.moved.length, 3);
  assert.deepEqual(
    [await dates(a), await dates(b), await dates(c)],
    ["01-04 01-06", "01-07 01-08", "01-12 01-12"],
  );
  assert.deepEqual(await kinds(b), ["created", "dependency-added", "dependency-added", "planned"]);

  // Two days more in the first one: the rest goes two working days further.
  const longer = { items: [{ id: a, version: 2, patch: { durationDays: 5 } }] };
  const { preview } = await accept("ana", id, longer);
  assert.deepEqual(preview.finish, { before: "2027-01-12", after: "2027-01-14" });
  assert.deepEqual(
    [await dates(a), await dates(b), await dates(c)],
    ["01-04 01-08", "01-11 01-12", "01-14 01-14"],
  );
  const { plan } = ok(await plans.planRead!({ as: "carla", data: { projectId: id } }));
  assert.equal(plan.pending, 0);
  assert.ok(plan.rows.every((one: any) => one.critical && one.float === 0));
  assert.ok(plan.links.every((one: any) => one.critical));
});

test("if something changes between seeing it and accepting it, nothing is written", async () => {
  await instance();
  const id = await project();
  const [a, b] = [await auto(id, "A", 3), await auto(id, "B", 2)];
  const ask = { link: [after1(a, b)] };
  const { preview } = ok(await change("ana", id, ask));
  ok(
    await saveCalendar("ana", {
      scope: "project",
      ownerId: id,
      exceptions: [holiday("2027-01-05")],
    }),
  );
  const again = ok(await change("ana", id, { ...ask, accept: preview.fingerprint }));
  assert.equal(again.state, "preview");
  assert.equal(again.preview.stale, true);
  assert.equal(await dates(a), "- -");
  assert.equal((await sql`select 1 from work_dependency where to_id = ${b}`).length, 0);
  ok(await change("ana", id, { ...ask, accept: again.preview.fingerprint }));
  assert.deepEqual([await dates(a), await dates(b)], ["01-04 01-07", "01-08 01-11"]);
});

test("a holiday moves nothing by itself: the project says it has to be reviewed", async () => {
  await instance();
  const id = await project();
  const a = await auto(id, "A", 3);
  await accept("ana", id, { replan: true });
  const read = async () => ok(await plans.planRead!({ as: "ana", data: { projectId: id } })).plan;
  assert.equal((await read()).calendarChanged, false);
  ok(
    await saveCalendar("root", {
      scope: "org",
      ownerId: "o1",
      exceptions: [holiday("2027-01-05")],
    }),
  );
  const plan = await read();
  assert.equal(plan.calendarChanged, true);
  assert.equal(plan.pending, 1);
  assert.deepEqual(plan.rows[0].next, { start: "2027-01-04", finish: "2027-01-07", days: 3 });
  assert.equal(await dates(a), "01-04 01-06");
  // Those of another organization have nothing to do with it.
  ok(await saveCalendar("root", { scope: "org", ownerId: "o1" }));
});

test("who works in it moves what is theirs; what moves others waits for who runs it", async () => {
  await instance();
  const id = await project();
  const [a, b, alone] = [await auto(id, "A", 3), await auto(id, "B", 2), await auto(id, "C", 1)];
  await accept("ana", id, { link: [after1(a, b)] });
  const patch = { durationDays: 4 };
  const mine = ok(await change("blas", id, { items: [{ id: alone, version: 2, patch }] }));
  assert.equal(mine.state, "done");
  assert.equal(await dates(alone), "01-04 01-07");
  const ask = { items: [{ id: a, version: 2, patch }] };
  const { preview } = ok(await change("blas", id, ask));
  assert.equal(preview.may, false);
  refused(await change("blas", id, { ...ask, accept: preview.fingerprint }), /quien dirige/);
  refused(await change("blas", id, { from: "2027-02-01" }), /quien dirige/);
  refused(await change("blas", id, { replan: true }), /quien dirige/);
  assert.equal(await dates(a), "01-04 01-06");
  refused(await change("carla", id, ask), /papel/);
  refused(await change("dani", id, ask), /no existe|acceso/);
  refused(await plans.planRead!({ as: "dani", data: { projectId: id } }), /no existe|acceso/);
});

test("moved from a day, what is left stays there, and the next change does not take it back", async () => {
  await instance();
  const id = await project();
  const [a, b, c] = [await auto(id, "A", 3), await auto(id, "B", 2), await auto(id, "C", 1)];
  await accept("ana", id, { link: [after1(a, b)] });
  await accept("ana", id, { from: "2027-02-01" });
  assert.deepEqual([await dates(a), await dates(b)], ["02-01 02-03", "02-04 02-05"]);
  const { plan } = ok(await plans.planRead!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual([plan.pending, plan.plannedFrom], [0, "2027-02-01"]);
  const { version } = await row(c);
  const done = ok(
    await change("ana", id, { items: [{ id: c, version, patch: { durationDays: 2 } }] }),
  );
  assert.deepEqual(done.moved, [c]);
  assert.equal(await dates(c), "02-01 02-02");
  refused(await change("blas", id, { free: true }), /quien dirige/);
  await accept("ana", id, { free: true });
  assert.equal(await dates(a), "01-04 01-06");
});

test("a circle is refused with its path, also when it is closed by moving one inside another", async () => {
  await instance();
  const id = await project("CIR");
  const [a, b, c] = [await auto(id, "A", 1), await auto(id, "B", 1), await auto(id, "C", 1)];
  await accept("ana", id, { link: [after1(a, b), after1(b, c)] });
  const no = refused(await change("ana", id, { link: [after1(c, a)] }), /círculo/);
  const path = no.fields[0].message.split(" → ");
  assert.deepEqual(path.slice(1).sort(), ["CIR-0001", "CIR-0002", "CIR-0003"]);
  assert.equal(path[0], path[3]);
  const turned = `${path.join(" ")} ${path.slice(1).join(" ")}`;
  assert.ok(turned.includes("CIR-0001 CIR-0002 CIR-0003 CIR-0001"), turned);
  // C waits for B: inside A, that comes before B, it would wait for itself.
  const moved = await work.packageUpdate!({
    as: "ana",
    data: { id: c, version: (await row(c)).version, patch: { parentId: a } },
  });
  refused(moved, /círculo/);
  const own = await make(id, "Dentro", { parentId: a });
  refused(await change("ana", id, { link: [after1(a, own)] }), /en lo que está/);
  assert.equal((await sql`select 1 from work_dependency where from_id = ${c}`).length, 0);
});

test("a circle through another project, or through packages without dates, is refused too", async () => {
  await instance();
  const [one, two] = [await project(), await project()];
  const [a, b, x] = [await auto(one, "A", 1), await auto(one, "B", 1), await auto(two, "X", 1)];
  await accept("ana", one, { replan: true });
  await accept("ana", two, { link: [after1(a, x)] });
  await accept("ana", one, { link: [after1(x, b)] });
  refused(await change("ana", one, { link: [after1(b, a)] }), /círculo/);
  // The same, closed by putting one inside another.
  const inside = await work.packageUpdate!({
    as: "ana",
    data: { id: b, version: (await row(b)).version, patch: { parentId: a } },
  });
  refused(inside, /círculo/);
  // And brought back from the trash.
  ok(await work.packageTrash!({ as: "ana", data: { id: x, inside: "with" } }));
  await accept("ana", one, { link: [after1(b, a)] });
  refused(await work.packageRestore!({ as: "ana", data: { id: x } }), /círculo/);
  const [c, d] = [await make(one, "C"), await make(one, "D")];
  ok(await change("ana", one, { link: [after1(c, d)] }));
  refused(await change("ana", one, { link: [after1(d, c)] }), /círculo/);
});

test("with one that has others inside only its finish is waited for, dated or not", async () => {
  await instance();
  const [id, other] = [await project(), await project()];
  const [a, phase] = [await auto(id, "A", 1), await make(id, "Fase")];
  const child = await make(id, "Dentro", { parentId: phase });
  refused(await change("ana", id, { link: [{ from: a, to: phase, type: "FF" }] }), /otros dentro/);
  const far = await auto(other, "Lejos", 1);
  refused(
    await change("ana", other, { link: [{ from: phase, to: far, type: "SS" }] }),
    /otros dentro/,
  );
  const leaf = await make(id, "Hoja");
  ok(await change("ana", id, { link: [{ from: a, to: leaf, type: "FF" }] }));
  const data = { projectId: id, typeId: "task", title: "Más", parentId: leaf };
  refused(await work.packageCreate!({ as: "ana", data }), /otros dentro/);
  const moved = await work.packageUpdate!({
    as: "ana",
    data: { id: child, version: 1, patch: { parentId: leaf } },
  });
  refused(moved, /otros dentro/);
});

test("naming the packages of others is not a way to move them", async () => {
  await instance();
  const id = await project();
  const [a, b, c] = [await auto(id, "A", 3), await auto(id, "B", 2), await auto(id, "C", 1)];
  await accept("ana", id, { link: [after1(a, b)] });
  await sql`update project set start_date = '2027-01-11' where id = ${id}`;
  const all = await Promise.all(
    [a, b, c].map(async (one) => ({ id: one, version: (await row(one)).version, patch: {} })),
  );
  const nothing = ok(await change("blas", id, { items: all }));
  assert.deepEqual([nothing.state, nothing.moved], ["done", []]);
  assert.equal(await dates(a), "01-04 01-06");
  // Their own is written, and what already waited to be moved goes on waiting.
  const { version } = await row(c);
  const mine = ok(
    await change("blas", id, { items: [{ id: c, version, patch: { durationDays: 2 } }] }),
  );
  assert.deepEqual([mine.state, mine.moved], ["done", [c]]);
  assert.deepEqual([await dates(a), await dates(c)], ["01-04 01-06", "01-11 01-12"]);
  const { plan } = ok(await plans.planRead!({ as: "ana", data: { projectId: id } }));
  assert.equal(plan.pending, 2);
  // A phase of others, dated by hand before it was ever planned, is not theirs either.
  const phase = await make(id, "Fase", { startDate: "2027-03-01", endDate: "2027-03-31" });
  const inside = { parentId: phase, startDate: "2027-03-02", endDate: "2027-03-03" };
  await make(id, "Dentro", inside);
  const again = { id: c, version: (await row(c)).version, patch: { durationDays: 3 } };
  ok(await change("blas", id, { items: [again] }));
  assert.equal(await dates(phase), "03-01 03-31");
});

test("days of another century, or that have not come, are refused", async () => {
  await instance();
  const id = await project();
  const a = await make(id, "A");
  const set = (patch: Record<string, unknown>) =>
    work.packageUpdate!({ as: "blas", data: { id: a, version: 1, patch } });
  refused(await set({ notBefore: "9999-12-31" }), /demasiado lejos/);
  refused(await set({ actualStart: "2050-01-01" }), /futura/);
  refused(await set({ actualStart: "2026-06-10", actualEnd: "2026-06-01" }), /anterior/);
  const data = { projectId: id, typeId: "task", title: "X" };
  const made = (more: Record<string, unknown>) =>
    work.packageCreate!({ as: "blas", data: { ...data, ...more } });
  refused(await made({ endDate: "0001-01-01" }), /demasiado lejos/);
  refused(await made({ scheduleMode: "auto", startDate: "2027-01-04" }), /las pone el plan/);
  // One that was there before does not take the server down: the plan says it.
  await sql`update work_package set end_date = '9999-12-31' where id = ${a}`;
  const { plan } = ok(await plans.planRead!({ as: "ana", data: { projectId: id } }));
  assert.match(plan.problem.message, /veinte años/);
  assert.equal(plan.noCalendar, false);
});

test("the history of a package does not tell of a dependency with one out of reach", async () => {
  await instance();
  const id = await project();
  const [a, secret] = [await auto(id, "A", 1), await auto(id, "S", 1, { reserved: true })];
  await accept("ana", id, { link: [after1(secret, a)] });
  const read = async (as: string) =>
    ok(await work.packageChanges!({ as, data: { id: a } })).changes.map((one: any) => one.kind);
  assert.ok((await read("ana")).includes("dependency-added"));
  assert.ok(!(await read("blas")).includes("dependency-added"));
});

test("a parent has the dates of what is inside it, and nobody writes them", async () => {
  await instance();
  const id = await project();
  const phase = await make(id, "Fase");
  const a = await auto(id, "A", 3, { parentId: phase });
  const b = await auto(id, "B", 2, { parentId: phase });
  await accept("ana", id, { link: [after1(a, b)] });
  assert.equal(await dates(phase), "01-04 01-08");
  // The parent goes with it: that is not moving others.
  const patch = { durationDays: 4 };
  const { version } = await row(b);
  const done = ok(await change("blas", id, { items: [{ id: b, version, patch }] }));
  assert.equal(done.state, "done");
  assert.equal(await dates(phase), "01-04 01-12");
  const by = async (one: string, startDate: string) =>
    work.packageUpdate!({
      as: "ana",
      data: { id: one, version: (await row(one)).version, patch: { startDate } },
    });
  refused(await by(phase, "2027-01-01"), /lo que tiene dentro/);
  refused(await by(a, "2027-01-01"), /las pone el plan/);
});

test("the dates of a manual one are never moved, only said; and turned automatic it stays there", async () => {
  await instance();
  const id = await project();
  const a = await auto(id, "A", 5);
  const b = await make(id, "B", { startDate: "2027-01-06", endDate: "2027-01-08" });
  const { preview } = await accept("ana", id, { link: [after1(a, b)], replan: true });
  assert.deepEqual(
    preview.warnings.map((one: any) => [one.code, one.title]),
    [["conflict", "B"]],
  );
  assert.equal(await dates(b), "01-06 01-08");
  const c = await make(id, "C", { startDate: "2027-01-13", endDate: "2027-01-18" });
  const patch = { scheduleMode: "auto" };
  ok(await change("ana", id, { items: [{ id: c, version: 1, patch }] }));
  assert.equal(await dates(c), "01-13 01-18");
  const [kept] =
    await sql`select duration_days as days, not_before from work_package where id = ${c}`;
  assert.deepEqual(kept, { days: 4, not_before: "2027-01-13" });
});

test("by effort, the days are those of whoever does it", async () => {
  await instance();
  const id = await project();
  const more = { durationFrom: "effort", estimatedMinutes: 960, assigneeId: "blas" };
  const a = await make(id, "A", { scheduleMode: "auto", ...more });
  await accept("ana", id, { replan: true });
  assert.equal(await dates(a), "01-04 01-05");
  const { version } = await row(a);
  ok(await change("ana", id, { items: [{ id: a, version, patch: { allocationPercent: 50 } }] }));
  assert.equal(await dates(a), "01-04 01-07");
  ok(
    await saveCalendar("blas", {
      scope: "person",
      ownerId: "blas",
      exceptions: [holiday("2027-01-05")],
    }),
  );
  await accept("ana", id, { replan: true });
  assert.equal(await dates(a), "01-04 01-08");
  await sql`delete from work_calendar where user_id = 'blas'`;
});

test("another project holds with its dates, and is never moved", async () => {
  await instance();
  const [one, two] = [await project(), await project()];
  const a = await auto(one, "A", 3);
  await accept("ana", one, { replan: true });
  const b = await auto(two, "B", 2);
  const { preview } = await accept("ana", two, { link: [after1(a, b)] });
  assert.equal(preview.total, 1);
  assert.equal(await dates(b), "01-07 01-08");
  assert.equal(await dates(a), "01-04 01-06");
  refused(await change("ana", one, { link: [after1(b, a)] }), /otro proyecto/);
  // The dependency is of the project of the one that waits.
  refused(await change("ana", one, { link: [after1(a, b)] }), /no existe|acceso/);
  // It moves there: here it is only said.
  const { version } = await row(a);
  ok(await change("ana", one, { items: [{ id: a, version, patch: { durationDays: 5 } }] }));
  assert.equal(await dates(b), "01-07 01-08");
  const { plan } = ok(await plans.planRead!({ as: "ana", data: { projectId: two } }));
  assert.equal(plan.pending, 1);
});

test("a reserved package counts, and nobody else is told of it", async () => {
  await instance();
  const id = await project();
  const [a, secret, c] = [
    await auto(id, "A", 1),
    await auto(id, "Secreto", 5, { reserved: true }),
    await auto(id, "C", 1),
  ];
  await accept("ana", id, { link: [after1(a, secret), after1(secret, c)] });
  assert.equal(await dates(c), "01-12 01-12");
  const { version } = await row(a);
  const { preview } = ok(
    await change("blas", id, { items: [{ id: a, version, patch: { durationDays: 2 } }] }),
  );
  assert.equal(preview.may, false);
  assert.equal(preview.hidden, true);
  assert.equal(preview.total, 2);
  assert.ok(!JSON.stringify(preview).includes("Secreto"));
  const { plan } = ok(await plans.planRead!({ as: "blas", data: { projectId: id } }));
  assert.equal(plan.rows.length, 2);
  assert.equal(plan.links.length, 0);
  assert.ok(!JSON.stringify(plan).includes(secret));
  const { package: item } = ok(await work.packageState!({ as: "blas", data: { ref: a } }));
  assert.equal(item.dependencies.length, 0);
});

test("starting and finishing write the day they happen, and opening it again takes the end away", async () => {
  await instance();
  const id = await project();
  const a = await make(id, "A");
  const step = async (transition: string) => {
    const { package: item } = ok(await work.packageState!({ as: "ana", data: { ref: a } }));
    const found = item.steps.find((one: any) => one.to.id === transition);
    assert.ok(found, JSON.stringify(item.steps));
    ok(
      await work.packageStep!({
        as: "ana",
        data: { id: a, version: item.version, transition: found.id },
      }),
    );
    const [now] = await sql<{ from: string | null; to: string | null }>`
      select actual_start as from, actual_end as to from work_package where id = ${a}
    `;
    return now!;
  };
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
  assert.deepEqual(await step("status-doing"), { from: today, to: null });
  const { from, to } = await step("status-done").catch(async () => {
    await step("status-review");
    return step("status-done");
  });
  assert.deepEqual([from, to], [today, today]);
});

test("where the flow keeps the dates, the plan does not write them either", async () => {
  await instance();
  const id = await project();
  const a = await auto(id, "A", 2);
  await accept("ana", id, { replan: true });
  await sql`update work_flow_version set definition = jsonb_set(definition, '{readOnly}',
    jsonb_build_object(definition->>'start', jsonb_build_array('start_date', 'end_date')))`;
  await sql`update project set start_date = '2027-02-01' where id = ${id}`;
  const { preview } = ok(await change("ana", id, { replan: true }));
  assert.equal(preview.total, 0);
  await sql`update work_flow_version set definition = definition - 'readOnly'`;
  const again = ok(await change("ana", id, { replan: true }));
  assert.equal(again.preview.total, 1);
  assert.equal(await dates(a), "01-04 01-05");
});

test("a simulation leaves every row as it was", async () => {
  await instance();
  const id = await project();
  const [a, b] = [await auto(id, "A", 3), await auto(id, "B", 2)];
  await accept("ana", id, { link: [after1(a, b)] });
  const photo = async () =>
    JSON.stringify([
      await sql`select * from work_package where project_id = ${id} order by id`,
      await sql`select * from work_dependency order by id`,
      await sql`select count(*)::int as n from work_change`,
      await sql`select * from project where id = ${id}`,
    ]);
  const before = await photo();
  const { version } = await row(b);
  const { state, preview } = ok(
    await change("ana", id, {
      items: [{ id: b, version, patch: { durationDays: 9 } }],
      simulate: true,
    }),
  );
  assert.equal(state, "preview");
  assert.equal(preview.total, 1);
  assert.equal(await photo(), before);
});

test("one that is dragged keeps its working days, and one that is pulled changes them", async () => {
  await instance();
  const id = await project();
  const place = async (one: string, where: Record<string, unknown>) =>
    change("blas", id, { items: [{ id: one, version: (await row(one)).version, place: where }] });
  const hand = await make(id, "A mano", { startDate: "2027-01-04", endDate: "2027-01-06" });
  // From a Friday, three working days end on Tuesday.
  ok(await place(hand, { start: "2027-01-08" }));
  assert.equal(await dates(hand), "01-08 01-12");
  ok(await place(hand, { finish: "2027-01-13" }));
  assert.equal(await dates(hand), "01-08 01-13");

  const a = await auto(id, "A", 2);
  await accept("ana", id, { replan: true });
  ok(await place(a, { finish: "2027-01-12", since: "2027-01-04" }));
  assert.equal(await dates(a), "01-04 01-12");
  assert.equal(
    (await sql<{ n: number }>`select duration_days as n from work_package where id = ${a}`)[0]!.n,
    7,
  );
  ok(await place(a, { start: "2027-01-05" }));
  assert.equal(await dates(a), "01-05 01-13");

  const point = await make(id, "Hito", { typeId: "milestone", endDate: "2027-01-15" });
  ok(await place(point, { start: "2027-01-18" }));
  assert.equal(await dates(point), "01-18 01-18");

  const effort = { scheduleMode: "auto", durationFrom: "effort", estimatedMinutes: 960 };
  const hours = await make(id, "Por esfuerzo", effort);
  await accept("ana", id, { replan: true }).catch(() => null);
  refused(await place(hours, { finish: "2027-01-20", since: "2027-01-04" }), /esfuerzo/);
  refused(await change("carla", id, { items: [] }), /./);
  const { plan } = ok(await plans.planRead!({ as: "blas", data: { projectId: id } }));
  const can = Object.fromEntries(
    plan.rows.map((one: any) => [one.title, [one.movable, one.resizable]]),
  );
  assert.deepEqual(can["A"], [true, true]);
  assert.deepEqual(can["Hito"], [true, false]);
  assert.deepEqual(can["Por esfuerzo"], [true, false]);
  // Saturday and Sunday are not worked, whatever day it is counted from.
  const at = (day: string) =>
    plan.worked.days[(Date.parse(day) - Date.parse(plan.worked.from)) / 86_400_000];
  assert.deepEqual(["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"].map(at), [
    "1",
    "0",
    "0",
    "1",
  ]);
});

test("a simulation comes back whole, and can be gone on with and asked for real", async () => {
  await instance();
  const id = await project();
  const [a, b] = [await auto(id, "A", 3), await auto(id, "B", 2)];
  const secret = await auto(id, "Secreto", 1, { reserved: true });
  await accept("ana", id, { link: [after1(a, b), after1(b, secret)] });
  const versions = [(await row(a)).version, (await row(b)).version];
  const first = ok(
    await change("blas", id, {
      items: [
        { id: a, version: versions[0], place: { finish: "2027-01-08", since: "2027-01-04" } },
      ],
      simulate: true,
    }),
  );
  assert.equal(first.preview.hidden, true);
  assert.ok(!JSON.stringify(first).includes("Secreto"));
  const next = (answer: any, one: string) =>
    answer.simulated.plan.rows.find((item: any) => item.id === one).next;
  assert.deepEqual(next(first, b), { start: "2027-01-11", finish: "2027-01-12", days: 2 });
  assert.deepEqual(first.simulated.items, [
    { id: a, version: versions[0], patch: { durationDays: 5 } },
  ]);
  const items = [
    ...first.simulated.items,
    { id: b, version: versions[1], place: { start: "2027-01-14" } },
  ];
  const second = ok(await change("ana", id, { items, simulate: true }));
  assert.equal(next(second, b).start, "2027-01-14");
  assert.equal(await dates(b), "01-07 01-08");
  await accept("ana", id, { items: second.simulated.items });
  assert.deepEqual([await dates(a), await dates(b)], ["01-04 01-08", "01-14 01-15"]);
});

test("without a calendar a simulation writes nothing either", async () => {
  await sql`delete from work_calendar`;
  const id = await project();
  const a = await make(id, "A", { startDate: "2027-01-04", endDate: "2027-01-05" });
  const items = [{ id: a, version: 1, patch: { endDate: "2027-01-08" } }];
  refused(await change("ana", id, { items, simulate: true }), /qué días se trabaja/);
  assert.equal(await dates(a), "01-04 01-05");
  // Dragged by hand it keeps its days as they are counted by everybody.
  const drag = [{ id: a, version: 1, place: { start: "2027-01-08" } }];
  ok(await change("ana", id, { items: drag }));
  assert.equal(await dates(a), "01-08 01-09");
});

test("what is blocked is only told of what the reader may see", async () => {
  await instance();
  const id = await project();
  const [a, secret] = [await auto(id, "A", 1), await auto(id, "S", 1, { reserved: true })];
  await sql`insert into work_relation (id, from_id, to_id, kind, created_at)
    values ('rel-b', ${secret}, ${a}, 'blocks', 0)`;
  const read = async (as: string) =>
    ok(await plans.planRead!({ as, data: { projectId: id } })).plan.rows.find(
      (one: any) => one.id === a,
    ).blocked;
  assert.deepEqual([await read("ana"), await read("blas")], [true, false]);
});

test("a template takes along how long each one is and what it waits for", async () => {
  await instance();
  const template = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Plantilla",
        code: "PLT",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
        template: true,
      },
    }),
  ).id;
  const [a, b] = [await auto(template, "A", 3), await auto(template, "B", 2)];
  await accept("ana", template, { link: [after1(a, b, { lag: 2 })] });
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Nuevo",
        code: "NVO",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: template,
      },
    }),
  );
  const { plan } = ok(await plans.planRead!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual(
    plan.links.map((link: any) => [link.type, link.lag]),
    [["FS", 2]],
  );
  assert.ok(plan.rows.every((one: any) => one.mode === "auto" && one.start === null));
  void setup;
});
