import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Reports: what is crossed, its subtotals, and whose hours each one gets. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let views: Functions;
let work: Functions;
let projects: Functions;
let id = "";
const made: Record<string, string> = {};
const ok = (answer: any): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const make = async (title: string, more: Record<string, unknown>) => {
  made[title] = ok(
    await work.packageCreate!({
      as: "ana",
      data: { projectId: id, typeId: "task", title, ...more },
    }),
  ).id;
};
let entry = 0;
const hours = (title: string, who: string, day: string, minutes: number, state = "open") =>
  sql`insert into work_time_entry (id, project_id, package_id, user_id, user_name, spent_on, minutes, kind, state, created_at, updated_at)
    values (${`e${(entry += 1)}`}, ${id}, ${made[title]!}, ${who}, ${who}, ${day}::date, ${minutes}, 'Diseño', ${state}, 0, 0)`;
const report = (as: string, ask: Record<string, unknown>, query: Record<string, unknown> = {}) =>
  views.workReport!({
    as,
    data: { query: { projects: [id], ...query }, today: "2027-02-01", report: ask },
  });
const figures = (answer: any) =>
  Object.fromEntries(
    answer.cells.map((cell: any) => [
      `${cell.row.join("/")}|${cell.column.join("/")}`,
      cell.values,
    ]),
  );

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  views = await loadFunctions("work-views.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const one of ["blas", "carla", "fuera"]) await person(one, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  id = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Obra",
        code: "OBRA",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  ).id;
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
  await make("Uno", { assigneeId: "ana", priorityId: "priority-high", estimatedMinutes: 60 });
  await make("Dos", { assigneeId: "blas", priorityId: "priority-high", estimatedMinutes: 120 });
  await make("Tres", { assigneeId: "blas", priorityId: "priority-low", endDate: "2027-02-10" });
  await make("Secreto", { assigneeId: "ana", reserved: true, estimatedMinutes: 600 });
  await hours("Uno", "ana", "2027-01-04", 60);
  await hours("Uno", "blas", "2027-01-05", 30);
  await hours("Dos", "blas", "2027-02-01", 90);
  await hours("Dos", "blas", "2027-02-01", 500, "rejected");
  await hours("Secreto", "ana", "2027-01-04", 40);
});
after(async () => {
  // What is written in the audit does not make the answer wait.
  await new Promise((resolve) => setTimeout(resolve, 200));
  await closeDatabase();
});

test("rows, columns, their subtotals and the total, only of what one sees", async () => {
  const answer = ok(
    await report("blas", {
      rows: ["assigneeId", "statusId"],
      columns: ["priorityId"],
      measures: ["count", "estimatedMinutes"],
    }),
  );
  const said = figures(answer);
  assert.deepEqual(said["|"], [3, 180], "without the reserved one");
  assert.deepEqual(said["blas|"], [2, 120]);
  assert.deepEqual(said["blas|priority-high"], [1, 120]);
  assert.deepEqual(said["blas/status-new|priority-low"], [1, null]);
  assert.deepEqual(said["|priority-high"], [2, 180]);
  assert.equal(answer.names.ana, "ana");
  assert.deepEqual(
    answer.order.priorityId,
    ["priority-low", "priority-high"],
    "as they are ordered",
  );
  assert.deepEqual(figures(ok(await report("ana", { rows: ["assigneeId"] })))["ana|"], [2]);
});

test("days go by their month, and those without one apart and last", async () => {
  const answer = ok(await report("blas", { rows: ["due:month"] }));
  assert.deepEqual(answer.order["due:month"], ["2027-02-01", ""]);
  assert.deepEqual(figures(answer)["2027-02-01|"], [1]);
});

test("the hours by person: all of them for who manages, one's own for the rest", async () => {
  const ask = {
    rows: ["person"],
    columns: ["spentOn:month"],
    measures: ["loggedMinutes", "count"],
  };
  const all = ok(await report("ana", ask));
  assert.equal(all.onlyMine, false);
  assert.deepEqual(figures(all)["|"], [220, 3], "without the rejected ones");
  assert.deepEqual(figures(all)["blas|2027-01-01"], [30, 1]);
  assert.deepEqual(figures(all)["blas|2027-02-01"], [90, 1]);
  const own = ok(await report("blas", ask));
  assert.equal(own.onlyMine, true);
  assert.deepEqual(figures(own)["|"], [120, 2]);
  assert.equal(figures(own)["ana|"], undefined);
  assert.deepEqual(
    ok(await report("carla", ask)).cells.map((cell: any) => cell.values[0]),
    [null],
  );
  // The total of each package is of whoever sees it; with days, it would say who and when.
  const total = ok(await report("carla", { rows: ["statusId"], measures: ["loggedMinutes"] }));
  assert.deepEqual(figures(total)["|"], [180]);
  assert.equal(total.onlyMine, false);
  const some = ok(
    await report("carla", { rows: ["statusId"], measures: ["loggedMinutes"], from: "2027-01-05" }),
  );
  assert.deepEqual(figures(some)["|"], [null]);
});

test("what makes no sense is refused, and who is not in the project gets nothing", async () => {
  for (const ask of [
    { rows: ["title"] },
    { rows: ["statusId"], columns: ["statusId"] },
    { rows: ["person"], measures: ["estimatedMinutes"] },
    { rows: ["fields.nada"] },
    { measures: ["title"] },
  ])
    assert.equal((await report("ana", ask)).ok, false, JSON.stringify(ask));
  assert.deepEqual(figures(ok(await report("fuera", { rows: ["statusId"] }))), { "|": [0] });
});

test("to a file goes only what its classification lets out, and it says how many stay", async () => {
  await sql`update work_package set level = 'restricted' where id = ${made.Uno!}`;
  const { readPolicy } = (await loadFunctions("classification.ts")) as any;
  const policy = await readPolicy(sql);
  const answer = ok(
    await views.workReport!({
      as: "ana",
      data: { query: { projects: [id] }, today: "2027-02-01", report: {}, file: true },
    }),
  );
  const stays = Object.values(policy).some((one: any) => !one.download) ? 1 : 0;
  assert.equal(answer.left, policy.restricted?.download === false ? stays : 0);
  assert.equal(answer.cells[0].values[0], 4 - answer.left);
});

test("a template keeps the question, only if it makes sense", async () => {
  const layout = (rows: string[]) => ({
    columns: [],
    report: { form: "cross", rows, columns: [], measures: ["count"], fields: [], from: "", to: "" },
  });
  const save = (as: string, rows: string[], mine = true) =>
    views.workViewSave!({
      as,
      data: {
        projectId: id,
        mine,
        view: { name: "Mío", kind: "report", query: {}, layout: layout(rows) },
      },
    });
  ok(await save("blas", ["statusId"]));
  assert.equal((await save("blas", ["title"])).ok, false);
  assert.equal((await save("blas", ["statusId"], false)).ok, false, "for all, who manages");
  const kept = ok(await views.workViews!({ as: "blas", data: { projectId: id } }));
  assert.deepEqual(kept.views[0].layout.report.rows, ["statusId"]);
});
