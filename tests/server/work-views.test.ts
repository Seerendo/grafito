import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The one query of the work, saved views, and changing several from them. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let fn: Functions;
let views: Functions;
let approvals: Functions;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  views = await loadFunctions("work-views.functions.ts");
  approvals = await loadFunctions("work-setup.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani", "quim"]) await person(id, "miembro");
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
const TODAY = "2026-06-17"; // A Wednesday.
let codes = 0;
/** Ana runs it, Blas works in it, Quim is its quality and Carla reads. Dani never gets in. */
async function project(members: [string, string][] = MEMBERS): Promise<string> {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${(codes += 1)}`,
        code: `V${codes}`,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  for (const [subjectId, roleId] of members)
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId },
      }),
    );
  return id;
}
const MEMBERS: [string, string][] = [
  ["blas", "integrante"],
  ["quim", "calidad"],
  ["carla", "lectura"],
];
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as { id: string; ref: string };
const find = async (as: string, query: Record<string, unknown>, more = {}) =>
  ok(await views.workFind!({ as, data: { query, today: TODAY, ...more } }));
const titles = async (as: string, query: Record<string, unknown>) =>
  (await find(as, query)).packages.map((item: any) => item.title);
const count = async (as: string, query: Record<string, unknown>) =>
  ok(await views.workCounts!({ as, data: { queries: [query], today: TODAY } })).counts[0];
const is = (field: string, value: unknown, op = "is") => ({ field, op, value });

test("nobody finds, counts, groups or takes out anything of a project they do not reach", async () => {
  const mine = await project();
  const other = await project([]);
  await make(mine, "Visible");
  const secret = await make(other, "Oculto", { assigneeId: "ana" });
  const hidden = await make(mine, "Reservado", { reserved: true });
  const asks = [
    { projects: [other] },
    { projects: [mine, other] },
    {},
    { where: [is("projectId", other)] },
    { where: [is("under", secret.id)] },
    { text: secret.ref },
    { text: "culto" },
  ];
  for (const query of asks) {
    const got = await titles("blas", query);
    assert.ok(!got.includes("Oculto") && !got.includes("Reservado"), JSON.stringify(query));
    assert.equal(await count("blas", query), got.length, JSON.stringify(query));
    for (const group of ["projectId", "statusId", "assigneeId"]) {
      const data = { query, group, today: TODAY };
      const { groups } = ok(await views.workGroups!({ as: "blas", data }));
      const total = groups.reduce((sum: number, one: any) => sum + one.count, 0);
      assert.equal(total, got.length);
      assert.ok(!groups.some((one: any) => one.key === other));
      const { columns } = ok(await views.workBoard!({ as: "blas", data }));
      const cards = columns.flatMap((column: any) => column.packages);
      assert.deepEqual(cards.map((item: any) => item.title).sort(), [...got].sort());
    }
    const out = ok(await views.workExport!({ as: "blas", data: { query, today: TODAY } }));
    assert.equal(out.total, got.length);
  }
  assert.deepEqual(await titles("dani", {}), []);
  assert.deepEqual(await titles("dani", { projects: [mine] }), []);
  assert.ok((await titles("ana", { projects: [mine] })).includes("Reservado"));
  const options = ok(await views.workOptions!({ as: "blas", data: { projectId: null } }));
  assert.ok(!options.projects.some((one: any) => one.id === other));
  assert.equal(
    (await views.workOptions!({ as: "blas", data: { projectId: other } })).code,
    "missing",
  );
  // What a reserved one stops does not say so to who cannot see it.
  const stopped = await make(mine, "Parado");
  ok(
    await fn.packageRelate!({
      as: "ana",
      data: { id: hidden.id, otherId: stopped.id, kind: "blocks", back: false },
    }),
  );
  const blocked = { projects: [mine], where: [is("blocked", true)] };
  assert.deepEqual(await titles("ana", blocked), ["Parado"]);
  assert.deepEqual(await titles("blas", blocked), []);
  // An administrator passes every project: one they name, and all of them at once.
  assert.deepEqual(await titles("root", { projects: [other] }), ["Oculto"]);
  assert.ok((await titles("root", {})).includes("Oculto"));
});

test("each kind of field answers what is asked of it", async () => {
  const id = await project();
  const a = await make(id, "Uno", {
    assigneeId: "blas",
    priorityId: "priority-high",
    endDate: "2026-06-10",
    labels: ["web", "Diseño"],
  });
  const b = await make(id, "Dos", { deadline: "2026-06-17", parentId: a.id });
  await make(id, "Tres", { endDate: "2026-06-21", parentId: b.id, classification: "restricted" });
  await make(id, "Cuatro", { endDate: "2026-06-22", responsibleId: "blas" });
  const ask = async (...where: unknown[]) =>
    (await titles("blas", { projects: [id], where, sort: [{ field: "ref" }] })).join();
  const cases: [unknown[], string][] = [
    [[is("assigneeId", "me")], "Uno"],
    [[is("assigneeId", ["", "blas"])], "Uno,Dos,Tres,Cuatro"],
    [[is("assigneeId", "blas", "not")], "Dos,Tres,Cuatro"],
    [[is("assigneeId", "", "empty")], "Dos,Tres,Cuatro"],
    [[is("assigneeId", "", "filled")], "Uno"],
    [[is("responsibleId", "blas")], "Cuatro"],
    [[is("priorityId", "priority-high")], "Uno"],
    [[is("late", true)], "Uno"],
    [[is("late", false)], "Dos,Tres,Cuatro"],
    [[is("due", "today")], "Dos"],
    [[is("due", "week", "from"), is("due", "week+6", "to")], "Dos,Tres"],
    [[is("endDate", "2026-06-21", "from")], "Tres,Cuatro"],
    [[is("deadline", "", "filled")], "Dos"],
    [[is("labels", "web")], "Uno"],
    [[is("labels", ["web"], "not")], "Dos,Tres,Cuatro"],
    [[is("labels", "", "empty")], "Dos,Tres,Cuatro"],
    [[is("under", a.id)], "Dos,Tres"],
    [[is("parentId", a.id)], "Dos"],
    [[is("title", "UAT", "has")], "Cuatro"],
    [[is("title", "100%", "has")], ""],
    [[is("classification", "restricted")], "Tres"],
    [[is("category", "open")], "Uno,Dos,Tres,Cuatro"],
    [[is("closed", true)], ""],
    [[is("milestone", false)], "Uno,Dos,Tres,Cuatro"],
    [[is("triage", true)], "Uno,Dos,Tres,Cuatro".replace("Uno,", "")],
    [[is("createdAt", "2020-01-01", "from")], "Uno,Dos,Tres,Cuatro"],
    [[is("collaborator", "blas")], ""],
    [[is("ofTeam", "nada", "not")], "Uno,Dos,Tres,Cuatro"],
  ];
  for (const [where, wanted] of cases)
    assert.equal(await ask(...where), wanted, JSON.stringify(where));
});

test("the fields of the forms are asked by their type", async () => {
  const id = await project();
  const field = async (name: string, type: string, options = {}) =>
    ok(
      await approvals.workFieldSave!({
        as: "root",
        data: { name, type, options, multiple: false },
      }),
    ).id as string;
  const effort = await field("Esfuerzo", "integer");
  const when = await field("Entrega", "date");
  const sure = await field("Seguro", "boolean");
  const who = await field("Probador", "user");
  const area = await field("Zona", "select", {
    choices: [
      { id: "n", name: "Norte" },
      { id: "s", name: "Sur" },
    ],
  });
  for (const [position, fieldId] of [effort, when, sure, who, area].entries())
    await sql`insert into work_type_field (id, type_id, field_id, position)
      values (${`task-${fieldId}`}, 'task', ${fieldId}, ${position})`;
  await make(id, "Uno", {
    fields: { [effort]: 9, [when]: "2026-06-17", [sure]: true, [who]: "blas", [area]: "n" },
  });
  await make(id, "Dos", { fields: { [effort]: 10, [area]: "s" } });
  await make(id, "Tres");
  const at = (name: string) => `fields.${name}`;
  const ask = async (...where: unknown[]) =>
    (await titles("blas", { projects: [id], where, sort: [{ field: "ref" }] })).join();
  assert.equal(await ask(is(at(effort), 10, "from")), "Dos");
  assert.equal(await ask(is(at(effort), 9)), "Uno");
  assert.equal(await ask(is(at(when), "today")), "Uno");
  assert.equal(await ask(is(at(sure), true)), "Uno");
  assert.equal(await ask(is(at(sure), false)), "Dos,Tres");
  assert.equal(await ask(is(at(who), "me")), "Uno");
  assert.equal(await ask(is(at(area), ["s", ""])), "Dos,Tres");
  assert.equal(await ask(is(at(area), "n", "not")), "Dos,Tres");
  assert.equal(await ask(is(at(area), "", "empty")), "Tres");
  const sorted = { projects: [id], sort: [{ field: at(effort), down: true }] };
  assert.deepEqual(await titles("blas", sorted), ["Dos", "Uno", "Tres"]);
  const page = await find("blas", { projects: [id], sort: [{ field: "ref" }] }, { fields: [who] });
  assert.deepEqual(page.packages[0].fields, { [who]: "blas" });
  assert.ok(page.names.blas);
  const board = ok(
    await views.workBoard!({
      as: "blas",
      data: { query: { projects: [id] }, group: at(area), today: TODAY },
    }),
  );
  assert.deepEqual(
    board.columns.map((column: any) => [column.key, column.count]),
    [
      ["n", 1],
      ["s", 1],
      ["", 1],
    ],
  );
});

test("what cannot be asked is refused, and nothing written in it reaches the SQL", async () => {
  const id = await project();
  const wrong = [
    { where: [is("nada", "x")] },
    { where: [is("w.id) or true --", "x")] },
    { where: [is("fields.x' or '1'='1", "x")] },
    { where: [is("constructor", "x")] },
    { where: [is("dueDate", "x")] },
    { where: [is("due", "mañana")] },
    { where: [is("due", "2026-02-31")] },
    { where: [is("closed", "true")] },
    { where: [is("assigneeId", "blas", "has")] },
    { sort: [{ field: "w.id desc; drop table x" }] },
    { sort: [{ field: "labels" }] },
  ];
  for (const query of wrong)
    assert.equal(
      (await views.workFind!({ as: "blas", data: { query, today: TODAY } })).code,
      "invalid",
      JSON.stringify(query),
    );
  const board = { query: {}, group: "title", today: TODAY };
  assert.equal((await views.workBoard!({ as: "blas", data: board })).ok, false);
  for (const value of ["'; drop table work_package; --", "a\nb", "%", "\\", "$1"])
    assert.equal(await count("blas", { projects: [id], where: [is("typeId", value)] }), 0);
});

test("pages follow each other without missing nor repeating any, whatever the order", async () => {
  const id = await project();
  for (let n = 0; n < 23; n += 1)
    await make(id, `Tarea ${n % 4}`, {
      ...(n % 3 ? { endDate: `2026-07-0${1 + (n % 5)}` } : {}),
      ...(n % 2 ? { priorityId: "priority-high" } : {}),
      ...(n % 5 ? {} : { assigneeId: "blas" }),
    });
  const orders = [
    [],
    [{ field: "title" }],
    [{ field: "title", down: true }],
    [{ field: "endDate" }, { field: "title", down: true }],
    [{ field: "endDate", down: true }],
    [{ field: "priority" }, { field: "assignee", down: true }],
    [{ field: "updatedAt", down: true }],
    [{ field: "ref", down: true }],
  ];
  for (const sort of orders)
    for (const group of [null, "priorityId", "assigneeId"]) {
      const query = { projects: [id], sort };
      const whole = (await find("blas", query, { group, limit: 200 })).packages;
      const seen: string[] = [];
      let next: string | null = null;
      do {
        const page: any = await find("blas", query, { group, limit: 5, after: next });
        seen.push(...page.packages.map((item: any) => item.id));
        next = page.next;
      } while (next);
      assert.equal(new Set(seen).size, 23);
      assert.deepEqual(
        seen,
        whole.map((item: any) => item.id),
        JSON.stringify({ sort, group }),
      );
    }
  const bad = { query: { projects: [id] }, today: TODAY, after: "bm8" };
  assert.equal((await views.workFind!({ as: "blas", data: bad })).ok, false);
  const { columns } = ok(
    await views.workBoard!({
      as: "blas",
      data: { query: { projects: [id] }, group: "priorityId", each: 3, today: TODAY },
    }),
  );
  assert.deepEqual(
    columns.map((column: any) => [column.packages.length, column.count]),
    [
      [3, 11],
      [3, 12],
    ],
  );
});

test("a project alone or with all that is inside it", async () => {
  const top = await project();
  const inner = await project();
  await sql`update project set parent_id = ${top}, kind = 'project' where id = ${inner}`;
  await make(top, "Arriba");
  await make(inner, "Dentro");
  assert.deepEqual(await titles("blas", { projects: [top] }), ["Arriba"]);
  assert.deepEqual((await titles("blas", { projects: [top], inside: true })).sort(), [
    "Arriba",
    "Dentro",
  ]);
});

test("a file leaves out what its classification does not let out, and says how many", async () => {
  const id = await project();
  await make(id, "Normal");
  await make(id, "Restringido", { classification: "restricted" });
  const out = ok(
    await views.workExport!({ as: "blas", data: { query: { projects: [id] }, today: TODAY } }),
  );
  assert.deepEqual(
    out.packages.map((item: any) => item.title),
    ["Normal"],
  );
  assert.deepEqual([out.total, out.left], [1, 1]);
});

test("of what is drawn, only what may leave does: by its classification and by who asks", async () => {
  const id = await project();
  const { id: plain } = await make(id, "Normal");
  const { id: closed } = await make(id, "Restringido", { classification: "restricted" });
  const { id: secret } = await make(id, "Reservado", { reserved: true });
  const leave = async (as: string) =>
    ok(await views.workLeave!({ as, data: { ids: [plain, closed, secret, "otro"] } })).ids;
  assert.deepEqual((await leave("ana")).sort(), [plain, secret].sort());
  assert.deepEqual(await leave("blas"), [plain]);
  assert.deepEqual(await leave("dani"), []);
});

test("what is only looked at leaves out the same, and is not written down as gone", async () => {
  const id = await project();
  const { id: plain } = await make(id, "Normal");
  const { id: closed } = await make(id, "Restringido", { classification: "restricted" });
  const gone = async () =>
    Number((await sql`select count(*) as n from app_log where message like 'Exporta %'`)[0]!.n);
  const asks = { query: { projects: [id] }, today: TODAY };
  const before = await gone();
  const out = async (draft: boolean) => {
    const leave = ok(
      await views.workLeave!({ as: "blas", data: { ids: [plain, closed], projectId: id, draft } }),
    );
    const list = ok(await views.workExport!({ as: "blas", data: { ...asks, draft } }));
    const report = ok(
      await views.workReport!({
        as: "blas",
        data: { ...asks, report: { rows: ["statusId"] }, file: true, draft },
      }),
    );
    return [leave.ids, leave.project, list.total, list.left, report.left];
  };
  assert.deepEqual(await out(true), [[plain], true, 1, 1, 1]);
  assert.equal(await gone(), before);
  assert.deepEqual(await out(false), [[plain], true, 1, 1, 1]);
  assert.equal(await gone(), before + 3);
  // The project itself has a level, and only who reaches it is told.
  await sql`update project set level = 'restricted' where id = ${id}`;
  assert.equal(
    ok(await views.workLeave!({ as: "blas", data: { ids: [], projectId: id } })).project,
    false,
  );
  const dani = await views.workLeave!({ as: "dani", data: { ids: [], projectId: id } });
  assert.equal(dani.ok, false);
});

test("through a door that a level closes, what stops a package does not say so", async () => {
  const id = await project();
  const stopped = await make(id, "Parado");
  const secret = await make(id, "Cerrado", { classification: "restricted" });
  await sql`insert into work_relation (id, from_id, to_id, kind, created_at)
    values ('r-level', ${secret.id}, ${stopped.id}, 'blocks', 1)`;
  const query = (await loadFunctions("projects/query.ts")) as never as {
    findWork: (...args: unknown[]) => Promise<{ packages: { title: string; blocked: boolean }[] }>;
  };
  const read = async (levels?: string[]) =>
    (
      await query.findWork(
        { sql, actor: { id: "ana" }, today: TODAY, levels },
        {
          projects: [id],
          inside: false,
          where: [],
          text: "",
          sort: [{ field: "title", down: true }],
        },
      )
    ).packages.map((item) => [item.title, item.blocked]);
  assert.deepEqual(await read(), [
    ["Parado", true],
    ["Cerrado", false],
  ]);
  assert.deepEqual(await read(["public", "internal", "confidential"]), [["Parado", false]]);
});

test("a saved view keeps the question: each one gets their own answer", async () => {
  const id = await project();
  const view = (name: string, query = {}) => ({
    name,
    kind: "board",
    query,
    layout: { group: "statusId", limits: { "status-doing": { most: 1, hard: true } } },
  });
  const save = (as: string, data: Record<string, unknown>) => views.workViewSave!({ as, data });
  const list = async (as: string, projectId: string | null) =>
    ok(await views.workViews!({ as, data: { projectId } })).views.map((item: any) => item.name);
  assert.equal(
    (await save("blas", { projectId: id, mine: false, view: view("De todos") })).code,
    "forbidden",
  );
  assert.equal(
    (await save("dani", { projectId: id, mine: true, view: view("Mía") })).code,
    "missing",
  );
  assert.equal((await save("blas", { projectId: null, mine: false, view: view("x") })).ok, false);
  const shared = ok(await save("ana", { projectId: id, mine: false, view: view("De todos") }));
  ok(await save("carla", { projectId: id, mine: true, view: view("De Carla") }));
  ok(await save("carla", { projectId: null, mine: true, view: view("En todos") }));
  assert.deepEqual(await list("carla", id), ["De todos", "De Carla"]);
  assert.deepEqual(await list("blas", id), ["De todos"]);
  assert.deepEqual(await list("carla", null), ["En todos"]);
  assert.equal((await views.workViews!({ as: "dani", data: { projectId: id } })).code, "missing");
  const again = { id: shared.id, projectId: id, mine: false, view: view("Otra") };
  ok(await save("ana", { ...again, version: 1 }));
  assert.equal((await save("ana", { ...again, version: 1 })).code, "conflict");
  assert.equal(
    (await views.workViewRemove!({ as: "blas", data: { id: shared.id } })).code,
    "forbidden",
  );
  assert.equal(
    (await views.workViewRemove!({ as: "dani", data: { id: shared.id } })).code,
    "missing",
  );
  const [own] = await sql<{
    id: string;
  }>`select id from work_view where owner_id = 'carla' limit 1`;
  assert.equal((await views.workViewRemove!({ as: "ana", data: { id: own!.id } })).code, "missing");
  assert.equal(
    (await save("blas", { projectId: id, mine: true, view: view("x", { where: [is("no", 1)] }) }))
      .code,
    "invalid",
  );
  ok(await views.workViewRemove!({ as: "ana", data: { id: shared.id } }));
  assert.deepEqual(await list("blas", id), []);
});

test("a timeline is kept as a view, with its scale and its rows, and asks for those without dates", async () => {
  // The change of the check can be run again.
  const change = readFileSync(
    new URL("../../migrations/0109_timeline.sql", import.meta.url),
    "utf8",
  );
  for (const statement of change.replace(/--.*$/gm, "").split(";"))
    if (statement.trim()) await sql.query(statement);
  const id = await project();
  const { id: viewId } = ok(
    await views.workViewSave!({
      as: "blas",
      data: {
        projectId: id,
        mine: true,
        view: {
          name: "En el tiempo",
          kind: "timeline",
          query: {},
          layout: {
            group: "assigneeId",
            zoom: "month",
            limits: { x: { most: 1, hard: true } },
          },
        },
      },
    }),
  );
  const saved = ok(await views.workViews!({ as: "blas", data: { projectId: id } })).views.find(
    (one: any) => one.id === viewId,
  );
  assert.deepEqual(
    [saved.kind, saved.layout.zoom, saved.layout.group, saved.layout.limits],
    ["timeline", "month", "assigneeId", {}],
  );
  // A scale that does not exist does not get past the shape of the request.
  await assert.rejects(
    views.workViewSave!({
      as: "blas",
      data: {
        projectId: id,
        mine: true,
        view: { name: "x", kind: "timeline", query: {}, layout: { zoom: "century" } },
      },
    }),
  );
  await make(id, "Con fechas", { startDate: "2026-06-01", endDate: "2026-06-05" });
  await make(id, "Solo el fin", { endDate: "2026-06-09" });
  await make(id, "Sin fechas");
  const undated = [is("startDate", "", "empty"), is("endDate", "", "empty")];
  assert.deepEqual(await titles("blas", { projects: [id], where: undated }), ["Sin fechas"]);
});

test("the design of a report on paper is kept with its parts, and what it cannot ask is refused", async () => {
  // The change of the check can be run again.
  const change = readFileSync(new URL("../../migrations/0134_paper.sql", import.meta.url), "utf8");
  for (const statement of change.replace(/--.*$/gm, "").split(";"))
    if (statement.trim()) await sql.query(statement);
  const id = await project();
  const table = (query: object, report: object) => ({ id: "t", kind: "table", query, report });
  const save = (as: string, paper: unknown, more: object = {}) =>
    views.workViewSave!({
      as,
      data: {
        projectId: id,
        mine: true,
        view: { name: "Avance", kind: "paper", query: {}, layout: { paper } },
        ...more,
      },
    });
  const paper = {
    size: "a3",
    landscape: true,
    blocks: [
      { id: "c", kind: "cover" },
      { id: "g", kind: "gantt", time: "month", facts: ["progress"] },
      table({}, { form: "list", rows: ["statusId"], fields: ["ref", "title"] }),
    ],
  };
  const { id: viewId } = ok(await save("blas", paper));
  const kept = async (as: string) =>
    ok(await views.workViews!({ as, data: { projectId: id } })).views.find(
      (one: any) => one.id === viewId,
    );
  const { kind, layout } = await kept("blas");
  assert.deepEqual(
    [kind, layout.paper.size, layout.paper.blocks.map((one: any) => one.kind)],
    ["paper", "a3", ["cover", "gantt", "table"]],
  );
  assert.equal(await kept("ana"), undefined);
  for (const wrong of [
    undefined,
    { blocks: [table({ where: [{ field: "nada", op: "is", value: 1 }] }, {})] },
    { blocks: [table({}, { rows: ["nada"] })] },
  ])
    assert.equal((await save("blas", wrong)).ok, false);
  // For the whole project, only who runs it.
  assert.equal((await save("blas", paper, { mine: false })).ok, false);
  ok(await save("ana", paper, { mine: false }));
  // Another kind of view does not carry one.
  const plain = ok(
    await save("blas", paper, {
      view: { name: "Tabla", kind: "table", query: {}, layout: { paper } },
    }),
  );
  const all = ok(await views.workViews!({ as: "blas", data: { projectId: id } })).views;
  assert.equal(all.find((one: any) => one.id === plain.id).layout.paper, undefined);
});

test("several at once: each with its own permission, and what fails does not stop the rest", async () => {
  const id = await project();
  const other = await project([["blas", "lectura"]]);
  const [a, b, c] = [await make(id, "A"), await make(id, "B"), await make(other, "C")];
  const many = async (as: string, data: Record<string, unknown>) =>
    ok(await views.workMany!({ as, data }));
  const items = [a, b, c].map((item) => ({ id: item.id, version: 1 }));
  const got = await many("blas", { items, patch: { priorityId: "priority-high" } });
  assert.equal(got.done, 2);
  assert.deepEqual(
    got.refused.map((one: any) => [one.id, one.code]),
    [[c.id, "forbidden"]],
  );
  const moved = await many("blas", { items, status: "status-doing" });
  assert.equal(moved.done, 2);
  const nobody = await many("dani", { items, patch: { title: "x" } });
  assert.deepEqual([nobody.done, nobody.refused.length], [0, 3]);
  assert.ok(nobody.refused.every((one: any) => one.code === "missing"));
});

test("on a board: its place leaves no trace, a full column refuses, and a state goes by its step", async () => {
  const id = await project();
  const made = [];
  for (const title of ["A", "B", "C", "D"]) made.push(await make(id, title));
  const [a, b, c, d] = made as { id: string }[];
  const drop = (as: string, item: { id: string }, more: Record<string, unknown>) =>
    views.workDrop!({
      as,
      data: { id: item.id, version: 1, projectId: id, today: TODAY, ...more },
    });
  const order = async () => (await titles("blas", { projects: [id] })).join("");
  assert.equal(await order(), "ABCD");
  ok(await drop("blas", d!, { after: a!.id, before: b!.id }));
  assert.equal(await order(), "ADBC");
  ok(await drop("blas", c!, { before: a!.id }));
  assert.equal(await order(), "CADB");
  // With no room between two, all of them move apart and it still fits.
  await sql`update work_package set position = 5 where project_id = ${id}`;
  ok(await drop("blas", d!, { after: a!.id, before: b!.id }));
  assert.equal(await order(), "ADBC");
  const [row] = await sql<{
    version: number;
  }>`select version from work_package where id = ${d!.id}`;
  assert.equal(row!.version, 1);
  assert.equal((await drop("carla", d!, { after: a!.id })).code, "forbidden");
  const elsewhere = await make(await project(), "Z");
  assert.equal((await drop("blas", d!, { after: elsewhere.id })).ok, false);

  const { id: viewId } = ok(
    await views.workViewSave!({
      as: "ana",
      data: {
        projectId: id,
        mine: false,
        view: {
          name: "Tablero",
          kind: "board",
          query: {},
          layout: { group: "statusId", limits: { "status-doing": { most: 1, hard: true } } },
        },
      },
    }),
  );
  const { steps } = ok(await views.workSteps!({ as: "blas", data: { id: a!.id } }));
  const step = steps.find((one: any) => one.to.id === "status-doing").id;
  assert.equal((await views.workSteps!({ as: "carla", data: { id: a!.id } })).code, "forbidden");
  const there = { viewId, key: "status-doing", transition: step };
  ok(await drop("blas", a!, there));
  const full = await drop("blas", b!, there);
  assert.deepEqual(
    [full.code, full.error],
    ["conflict", "Esa columna está llena: saca algo antes."],
  );
  const board = ok(
    await views.workBoard!({
      as: "carla",
      data: { query: { projects: [id] }, group: "statusId", today: TODAY },
    }),
  );
  const doing = board.columns.find((column: any) => column.key === "status-doing");
  assert.equal(doing.packages[0].title, "A");
});

test("«Mis tareas»: what waits for me to approve it, and nothing of what waits for others", async () => {
  const id = await project();
  const definition = {
    start: "status-new",
    statuses: ["status-new", "status-done"],
    transitions: [
      {
        id: "close",
        name: "Cerrar",
        from: ["status-new"],
        to: "status-done",
        approval: { votes: 1, roles: ["calidad"], people: [] },
      },
    ],
  };
  const flow = ok(
    await approvals.flowSave!({ as: "root", data: { name: "Con visto bueno", definition } }),
  );
  ok(await approvals.flowPublish!({ as: "root", data: { id: flow.id, stamp: flow.stamp } }));
  await sql`update work_type set flow_id = ${flow.id as string} where id = 'task'`;
  ok(
    await approvals.flowMove!({
      as: "ana",
      data: { projectId: id, typeId: "task", flowId: flow.id, number: 1 },
    }),
  );
  const asked = await make(id, "Por aprobar", { assigneeId: "blas" });
  await make(id, "Sin pedir");
  ok(
    await fn.packageStep!({
      as: "blas",
      data: { id: asked.id, version: 1, transition: "close" },
    }),
  );
  const waiting = { where: [is("toApprove", true)] };
  assert.deepEqual(await titles("quim", waiting), ["Por aprobar"]);
  for (const as of ["blas", "carla", "dani", "ana"])
    assert.deepEqual(await titles(as, waiting), []);
  assert.equal(await count("quim", waiting), 1);
});

test("who configures sees where each field is asked for, and names only what they reach", async () => {
  const [one, two] = [await project(), await project()];
  const insert = (id: string, projectId: string | null, required: boolean, hidden: boolean) =>
    sql`insert into work_type_field (id, type_id, project_id, field_id, position, required, hidden)
      values (${id}, 'task', ${projectId}, 'seen', 0, ${required}, ${hidden})`;
  await sql`insert into work_field (id, name, type, multiple, options, position)
    values ('seen', 'Dónde', 'text', false, '{}', 0), ('added', 'Aparte', 'text', false, '{}', 1)`;
  await insert("seen-all", null, false, false);
  await insert("seen-two", two, false, true);
  await sql`insert into work_type_field (id, type_id, project_id, field_id, position)
    values ('added-one', 'task', ${one}, 'added', 0)`;
  const uses = async (as: string, field: string) =>
    ok(await approvals.workSetup!({ as, data: {} })).uses.find(
      (use: { fieldId: string }) => use.fieldId === field,
    );
  const all = Number(
    (
      await sql<{ n: number }>`select count(*)::int as n from project_type where type_id = 'task'`
    )[0]!.n,
  );
  const seen = await uses("root", "seen");
  assert.equal(seen.everywhere, true);
  assert.equal(seen.required, false);
  assert.equal(seen.count, all - 1, "all but the one that hides it");
  const added = await uses("root", "added");
  assert.deepEqual([added.everywhere, added.count, added.projects.length], [false, 1, 1]);
  // Required for everybody: a project does not hide it.
  await sql`update work_type_field set required = true where id = 'seen-all'`;
  assert.equal((await uses("root", "seen")).count, all);
  // Who only configures is told how many, and the names of those they are in.
  await sql`insert into app_role (id, name) values ('config', 'Configura') on conflict do nothing`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('config', 'projects.use'), ('config', 'projects.admin') on conflict do nothing`;
  await person("clara", "config");
  const hers = await uses("clara", "added");
  assert.deepEqual([hers.count, hers.projects], [1, []]);
  assert.deepEqual(ok(await approvals.workSetup!({ as: "carla", data: {} })).uses, []);
});
