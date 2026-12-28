import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The baselines of a project: what is copied, who may, what is hidden, and that it never changes. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let plans: Functions;
let bases: Functions;
let module: {
  baselineDates: (
    sql: unknown,
    actor: { id: string },
    projectId: string,
    baselineId: string,
  ) => Promise<Map<string, { start: string; finish: string }>>;
};

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  bases = await loadFunctions("baselines.functions.ts");
  module = (await loadFunctions("projects/baselines.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani", "eva"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  const DAY = [
    [480, 720],
    [780, 1020],
  ];
  ok(
    await plans.workCalendarSave!({
      as: "root",
      data: {
        scope: "instance",
        ownerId: null,
        version: 0,
        week: [DAY, DAY, DAY, DAY, DAY, [], []],
        timeZone: "Europe/Madrid",
        exceptions: [],
      },
    }),
  );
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
/** Ana runs it, Blas works in it and Carla reads. It starts on Monday 4 January 2027. */
async function project(code = `B${(codes += 1)}`, members = true): Promise<string> {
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
  if (members)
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
const version = async (id: string) =>
  Number((await sql<{ v: number }>`select version as v from work_package where id = ${id}`)[0]!.v);
const change = (as: string, projectId: string, data: Record<string, unknown>) =>
  plans.planChange!({ as, data: { projectId, ...data } });
/** Ask, and accept what it says. */
async function accept(projectId: string, data: Record<string, unknown>) {
  const asked = ok(await change("ana", projectId, data));
  if (asked.state === "done") return;
  ok(await change("ana", projectId, { ...data, accept: asked.preview.fingerprint }));
}
const baseline = (as: string, projectId: string, name = "Inicial", reason = "Aprobado") =>
  bases.baselineMake!({ as, data: { projectId, name, reason } });
const made = async (projectId: string, name?: string) =>
  ok(await baseline("ana", projectId, name)).id as string;
const compare = async (as: string, projectId: string, id: string) =>
  ok(await bases.baselineCompare!({ as, data: { projectId, id } })).comparison;

test("a baseline never changes in the database, and outlives the account of who made it", async () => {
  const id = await project();
  const [a, b] = [await auto(id, "A", 2), await auto(id, "B", 1)];
  await accept(id, { link: [{ from: a, to: b, type: "FS" }] });
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "eva", roleId: "direccion" },
    }),
  );
  const { id: made } = ok(await baseline("eva", id));
  const [kept] = await sql<{ items: number; links: number }>`
    select (select count(*)::int from project_baseline_item where baseline_id = ${made}) as items,
      (select count(*)::int from project_baseline_dependency where baseline_id = ${made}) as links
  `;
  assert.deepEqual(kept, { items: 2, links: 1 });
  for (const statement of [
    sql`update project_baseline set name = 'Otra' where id = ${made}`,
    sql`update project_baseline set created_by = null, reason = 'x' where id = ${made}`,
    sql`update project_baseline_item set start_date = '2027-02-01' where baseline_id = ${made}`,
    sql`update project_baseline_item set title = title where baseline_id = ${made}`,
    sql`update project_baseline_dependency set lag = 3 where baseline_id = ${made}`,
  ])
    await assert.rejects(statement, /never changed/);
  // Only the foreign key takes who made it away; the name stays.
  await sql`delete from project_member where user_id = 'eva'`;
  await sql`delete from "user" where id = 'eva'`;
  const [left] =
    await sql`select created_by, created_by_name from project_baseline where id = ${made}`;
  assert.deepEqual(left, { created_by: null, created_by_name: "eva" });
  const { baselines } = ok(await bases.baselineList!({ as: "carla", data: { projectId: id } }));
  assert.deepEqual(
    baselines.map((one: any) => [one.name, one.reason, one.by]),
    [["Inicial", "Aprobado", "eva"]],
  );
  // And it goes with its project.
  ok(await projects.projectArchive!({ as: "ana", data: { id, archived: true } }));
  const [{ code }] = await sql<{ code: string }>`
    select code from project_code where project_id = ${id} and current
  `;
  ok(await projects.projectDelete!({ as: "ana", data: { id, code } }));
  const rest = await sql`
    select 1 from project_baseline where id = ${made}
    union all select 1 from project_baseline_item where baseline_id = ${made}
  `;
  assert.equal(rest.length, 0);
});

test("who may make, read and delete one, and what is left written of it", async () => {
  const id = await project();
  await make(id, "A");
  refused(await baseline("blas", id), /papel/);
  refused(await baseline("carla", id), /papel/);
  refused(await baseline("dani", id), /no existe/);
  refused(await baseline("ana", id, "Sin motivo", "   "), /motivo/);
  refused(await baseline("ana", id, " ", "Algo"), /nombre/);
  const first = await made(id, "Contrato");
  refused(await bases.baselineList!({ as: "dani", data: { projectId: id } }), /no existe/);
  refused(
    await bases.baselineCompare!({ as: "dani", data: { projectId: id, id: first } }),
    /no existe/,
  );
  const other = await project();
  refused(
    await bases.baselineCompare!({ as: "ana", data: { projectId: other, id: first } }),
    /línea base no existe/,
  );
  await compare("carla", id, first);
  await compare("blas", id, first);
  const remove = (as: string, reason = "Ya no vale") =>
    bases.baselineRemove!({ as, data: { projectId: id, id: first, reason } });
  refused(await remove("blas"), /papel/);
  refused(await remove("carla"), /papel/);
  refused(await remove("ana", ""), /motivo/);
  ok(await remove("ana"));
  refused(await remove("ana"), /no existe/);
  const audits = await sql<{ detail: string }>`
    select detail from audit_event where target = ${id} and detail like '%línea base%'
  `;
  assert.deepEqual(
    audits.map((one) => one.detail),
    ["Elimina la línea base «Contrato»: Ya no vale"],
  );
  const { changes } = ok(await projects.projectChanges!({ as: "carla", data: { id } }));
  const told = changes
    .filter((one: any) => one.kind.startsWith("baseline-"))
    .map((one: any) => [one.kind, one.changes]);
  assert.deepEqual(told, [
    ["baseline-removed", [{ field: "name", to: "Contrato" }]],
    ["baseline-made", [{ field: "name", to: "Contrato" }]],
  ]);
});

test("the variance is now minus then, in calendar days, working days and minutes", async () => {
  const id = await project();
  const [a, b] = [await auto(id, "A", 3), await auto(id, "B", 2)];
  const still = await make(id, "Quieto", { startDate: "2027-03-01", endDate: "2027-03-05" });
  await accept(id, { link: [{ from: a, to: b, type: "FS" }] });
  const first = await made(id);
  const kept = await compare("carla", id, first);
  assert.deepEqual(kept.counts, { changed: 0, same: 3, added: 0, gone: 0 });
  assert.deepEqual(kept.finish, { then: "2027-03-05", now: "2027-03-05", variance: 0 });

  // Two working days more in A: B goes over a weekend.
  await accept(id, {
    items: [
      { id: a, version: await version(a), patch: { durationDays: 5, estimatedMinutes: 600 } },
    ],
  });
  const late = await make(id, "Nuevo", { startDate: "2027-04-01", endDate: "2027-04-02" });
  const now = await compare("carla", id, first);
  assert.deepEqual(now.counts, { changed: 2, same: 1, added: 1, gone: 0 });
  const [one, two] = now.changed;
  assert.deepEqual(
    [one.title, one.then, one.now, one.variance],
    [
      "A",
      { start: "2027-01-04", finish: "2027-01-06", days: 3, minutes: null },
      { start: "2027-01-04", finish: "2027-01-08", days: 5, minutes: 600 },
      { start: 0, finish: 2, days: 2, minutes: null },
    ],
  );
  assert.deepEqual(
    [two.title, two.then.start, two.now.start, two.variance],
    ["B", "2027-01-07", "2027-01-11", { start: 4, finish: 4, days: 0, minutes: null }],
  );
  assert.deepEqual(
    now.added.map((row: any) => [row.id, row.now.days]),
    [[late, 2]],
  );
  assert.deepEqual(now.finish, { then: "2027-03-05", now: "2027-04-02", variance: 28 });
  assert.equal(now.hidden, false);
  // The minutes, also from a known figure.
  const second = await made(id, "Segunda");
  await accept(id, {
    items: [{ id: a, version: await version(a), patch: { estimatedMinutes: 480 } }],
  });
  const less = await compare("ana", id, second);
  assert.deepEqual(less.changed[0].variance, { start: 0, finish: 0, days: 0, minutes: -120 });
  void still;
});

test("a reserved package is hidden, and nothing in the answer tells of it", async () => {
  const id = await project();
  const open = await make(id, "Abierto", { startDate: "2027-01-04", endDate: "2027-01-05" });
  const plain = await made(id, "Sin secretos");
  assert.equal((await compare("blas", id, plain)).hidden, false);
  const secret = await make(id, "Secreto", {
    reserved: true,
    startDate: "2027-01-04",
    endDate: "2027-01-06",
  });
  const first = await made(id);
  await sql`update work_package set start_date = '2027-01-11', end_date = '2027-01-12' where id = ${secret}`;
  const other = await make(id, "Otro secreto", { reserved: true });
  const theirs = await compare("blas", id, first);
  assert.equal(theirs.hidden, true);
  assert.deepEqual(theirs.counts, { changed: 0, same: 1, added: 0, gone: 0 });
  const whole = JSON.stringify(theirs);
  for (const id of [secret, other]) assert.ok(!whole.includes(id), id);
  // The other ids are made at random: one may have a number of these in it.
  const said = whole.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "");
  for (const word of ["Secreto", "secreto", "0002", "0003"]) assert.ok(!said.includes(word), word);
  const mine = await compare("ana", id, first);
  assert.equal(mine.hidden, false);
  assert.deepEqual(mine.counts, { changed: 1, same: 1, added: 1, gone: 0 });
  // Its dates for the Gantt, also only of what is seen.
  const dates = await module.baselineDates(sql, { id: "blas" }, id, first);
  assert.deepEqual([...dates.keys()], [open]);
  assert.equal((await module.baselineDates(sql, { id: "ana" }, id, first)).size, 2);
  // Made reserved after the baseline, it is hidden too.
  await sql`update work_package set reserved = true where id = ${open}`;
  const now = await compare("blas", id, plain);
  assert.deepEqual([now.hidden, now.counts.same], [true, 0]);
});

test("one moved to another project, one in the trash, and one deleted for good", async () => {
  const id = await project();
  const away = await project(undefined, false);
  const [moved, trashed, purged, secret, stays] = [
    await make(id, "Movido"),
    await make(id, "En la papelera"),
    await make(id, "Borrado"),
    await make(id, "Borrado y reservado", { reserved: true }),
    await make(id, "Se queda"),
  ];
  const first = await made(id);
  ok(await work.packageMove!({ as: "ana", data: { id: moved, projectId: away } }));
  for (const one of [trashed, purged, secret])
    ok(await work.packageTrash!({ as: "ana", data: { id: one } }));
  for (const one of [purged, secret])
    ok(await work.packagePurge!({ as: "ana", data: { id: one } }));
  const theirs = await compare("ana", id, first);
  const [code] = await sql<{
    code: string;
  }>`select code from project_code where project_id = ${away} and current`;
  assert.deepEqual(theirs.gone.map((one: any) => [one.title, one.why]).sort(), [
    ["Borrado", "deleted"],
    ["En la papelera", "trash"],
    ["Movido", "moved"],
  ]);
  assert.ok(theirs.gone.find((one: any) => one.why === "moved").ref.startsWith(code!.code));
  assert.equal(theirs.hidden, true, "the reserved one deleted for good is for nobody");
  assert.ok(!JSON.stringify(theirs).includes("reservado"));
  assert.deepEqual(theirs.counts, { changed: 0, same: 1, added: 0, gone: 3 });
  // Who only reads: not the other project, nor what is gone for good.
  const carla = await compare("carla", id, first);
  assert.deepEqual(
    carla.gone.map((one: any) => one.title),
    ["En la papelera"],
  );
  assert.equal(carla.hidden, true);
  const said = JSON.stringify(carla);
  for (const word of ["Movido", "Borrado", moved, purged, secret]) assert.ok(!said.includes(word));
  void stays;
});

test("twenty at most for each project", async () => {
  const id = await project();
  await make(id, "A");
  for (let n = 1; n <= 20; n += 1) await made(id, `L${n}`);
  refused(await baseline("ana", id, "L21"), /20/);
  const { baselines } = ok(await bases.baselineList!({ as: "ana", data: { projectId: id } }));
  assert.equal(baselines.length, 20);
});

test("an archived project keeps its baselines: they are read, not made nor deleted", async () => {
  const id = await project();
  await make(id, "A");
  const first = await made(id);
  ok(await projects.projectArchive!({ as: "ana", data: { id, archived: true } }));
  refused(await baseline("ana", id, "Otra"), /archivado/);
  refused(
    await bases.baselineRemove!({ as: "ana", data: { projectId: id, id: first, reason: "x" } }),
    /archivado/,
  );
  await compare("carla", id, first);
  const { baselines } = ok(await bases.baselineList!({ as: "carla", data: { projectId: id } }));
  assert.equal(baselines.length, 1);
});

test("the migration can be applied again, and still refuses changes", async () => {
  const file = readFileSync(
    new URL("../../migrations/0108_baselines.sql", import.meta.url),
    "utf8",
  );
  // Its statements one by one: the function body has its own semicolons.
  const statements: string[] = [];
  let current = "";
  let quoted = false;
  for (const line of file.split("\n")) {
    if (line.trim().startsWith("--")) continue;
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2) quoted = !quoted;
    if (!quoted && line.trimEnd().endsWith(";")) {
      statements.push(current);
      current = "";
    }
  }
  for (let round = 0; round < 2; round += 1)
    for (const statement of statements) await sql.query(statement);
  const id = await project();
  await make(id, "A");
  const first = await made(id);
  await assert.rejects(sql`update project_baseline set name = 'x' where id = ${first}`, /never/);
});
