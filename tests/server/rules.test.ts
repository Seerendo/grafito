import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The rules: what sets them off, with whose access, once each, and what they never do. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let setup: Functions;
let fn: Functions;
let engine: {
  runEvents: (on: typeof sql, most?: number) => Promise<number>;
  putDates: (on: typeof sql) => Promise<void>;
};

const FLOW = {
  start: "status-new",
  statuses: ["status-new", "status-doing", "status-review", "status-done"],
  transitions: [
    { id: "start", name: "Empezar", from: ["status-new"], to: "status-doing", rules: true },
    { id: "review", name: "Revisar", from: ["status-doing"], to: "status-review" },
    {
      id: "accept",
      name: "Aceptar",
      from: ["status-doing", "status-review"],
      to: "status-done",
      rules: true,
      approval: { votes: 1, roles: [], people: [] },
    },
    { id: "back", name: "Devolver", from: ["status-done"], to: "status-doing" },
  ],
  readOnly: {},
};

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  setup = await loadFunctions("work-setup.functions.ts");
  fn = await loadFunctions("rules.functions.ts");
  engine = (await loadFunctions("projects/rules.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await person("dora", "jefe");
  for (const id of ["blas", "carla"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  const made = ok(
    await setup.flowSave!({ as: "root", data: { name: "Con reglas", definition: FLOW } }),
  );
  await sql`update work_type set flow_id = ${made.id} where id = 'task'`;
  ok(await setup.flowPublish!({ as: "root", data: { id: made.id, stamp: made.stamp } }));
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
};

let codes = 0;
/** Ana and Dora run it, Blas works in it and Carla reads. */
async function project(): Promise<string> {
  const code = `G${(codes += 1)}`;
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
    ["dora", "direccion"],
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
  ok(
    await work.packageCreate!({
      as: "blas",
      data: { projectId, typeId: "task", title: "Algo", ...more },
    }),
  ).id as string;
const row = async (id: string) => (await sql<any>`select * from work_package where id = ${id}`)[0]!;
const change = async (id: string, patch: Record<string, unknown>) =>
  ok(
    await work.packageUpdate!({
      as: "blas",
      data: { id, version: Number((await row(id)).version), patch },
    }),
  );
const step = async (id: string, transition: string) =>
  ok(
    await work.packageStep!({
      as: "blas",
      data: { id, version: Number((await row(id)).version), transition },
    }),
  );
type Asked = { trigger: unknown; where?: unknown[]; actions: unknown[] };
const save = (as: string, projectId: string, name: string, rule: Asked, more = {}) =>
  fn.ruleSave!({ as, data: { projectId, name, rule: { where: [], ...rule }, ...more } });
const turn = (as: string, id: string, on = true) => fn.ruleSwitch!({ as, data: { id, on } });
/** One that is saved and on. */
async function rule(projectId: string, name: string, asked: Asked): Promise<string> {
  const { id } = ok(await save("ana", projectId, name, asked));
  ok(await turn("ana", id));
  return id;
}
const run = () => engine.runEvents(sql);
const runs = async (id: string) =>
  ok(await fn.ruleRuns!({ as: "ana", data: { id } })).runs as {
    state: string;
    detail: { text: string }[];
  }[];
const listed = async (projectId: string, id: string) =>
  ok(await fn.rulesList!({ as: "ana", data: { projectId } })).rules.find(
    (one: { id: string }) => one.id === id,
  );
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("only who manages the project sees or touches them", async () => {
  const id = await project();
  const asked = { trigger: { on: "created" }, actions: [{ do: "label", label: "nuevo" }] };
  const mine = await rule(id, "Etiqueta", asked);
  for (const as of ["blas", "carla"]) {
    refused(await save(as, id, "Otra", asked), /papel/);
    refused(await turn(as, mine), /papel/);
    refused(await fn.ruleRemove!({ as, data: { id: mine } }), /papel/);
    refused(await fn.ruleRuns!({ as, data: { id: mine } }), /papel/);
    refused(await fn.rulesList!({ as, data: { projectId: id } }), /papel/);
    refused(
      await fn.ruleTry!({ as, data: { projectId: id, name: "x", rule: { where: [], ...asked } } }),
      /papel/,
    );
  }
});

test("an event, its conditions and its actions, once and in the history as a rule", async () => {
  const id = await project();
  const high = (
    await sql<{ id: string }>`
    select id from work_choice where kind = 'priority' order by position limit 1`
  )[0]!.id;
  const mine = await rule(id, "Lo urgente", {
    trigger: { on: "changed", fields: ["priorityId"] },
    where: [{ field: "priorityId", op: "is", value: [high] }],
    actions: [
      { do: "assign", userId: "blas" },
      { do: "label", label: "urgente" },
      { do: "deadline", days: 2 },
      { do: "comment", text: "Hay que mirarlo ya." },
      { do: "tell", who: ["managers"] },
    ],
  });
  const other = await make(id);
  await change(other, { title: "Otro nombre" });
  const one = await make(id);
  await change(one, { priorityId: high });
  await run();
  const now = await row(one);
  assert.equal(now.assignee_id, "blas");
  assert.deepEqual(now.labels, ["urgente"]);
  assert.ok(now.deadline);
  assert.equal((await row(other)).assignee_id, null);
  const done = await runs(mine);
  assert.equal(done.length, 1);
  assert.equal(done[0]!.state, "done");
  assert.equal(done[0]!.detail.length, 5);
  const said = await sql<{ via: string; actor_name: string }>`
    select via, actor_name from work_change where package_id = ${one} and via = 'rule'`;
  assert.equal(said.length, 3);
  assert.equal(said[0]!.actor_name, "Regla: Lo urgente");
  const told = await sql<{ user_id: string }>`select user_id from notice where kind = 'work-rule'`;
  assert.deepEqual(told.map((item) => item.user_id).sort(), ["ana", "dora"]);
  await run();
  assert.equal((await runs(mine)).length, 1, "nothing is done twice");
  assert.equal((await sql`select 1 from work_event where project_id = ${id}`).length, 0);
});

test("a flow lets rules in only where it says so, and an approval is asked, not given", async () => {
  const id = await project();
  const start = await rule(id, "Empieza", {
    trigger: { on: "changed", fields: ["assigneeId"] },
    actions: [{ do: "move", to: "status-doing" }],
  });
  const one = await make(id);
  await change(one, { assigneeId: "blas" });
  await run();
  assert.equal((await row(one)).status_id, "status-doing");
  ok(await turn("ana", start, false));

  const review = await rule(id, "Revisa", {
    trigger: { on: "commented" },
    actions: [
      { do: "label", label: "x" },
      { do: "move", to: "status-review" },
    ],
  });
  ok(await work.packageComment!({ as: "blas", data: { id: one, body: "Hola", replyTo: null } }));
  await run();
  assert.equal((await row(one)).status_id, "status-doing");
  assert.deepEqual((await row(one)).labels, [], "all of it or nothing");
  const [refusal] = await runs(review);
  assert.equal(refusal!.state, "refused");
  assert.match(refusal!.detail[0]!.text, /no deja que una regla/);
  ok(await turn("ana", review, false));

  await rule(id, "Termina", {
    trigger: { on: "changed", fields: ["title"] },
    actions: [{ do: "move", to: "status-done" }],
  });
  await change(one, { title: "Listo" });
  await run();
  assert.equal((await row(one)).status_id, "status-doing");
  assert.equal(
    (await sql`select 1 from work_approval where package_id = ${one} and state = 'waiting'`).length,
    1,
  );
});

test("rules that set each other off end", async () => {
  const id = await project();
  const high = await sql<{ id: string }>`
    select id from work_choice where kind = 'priority' order by position limit 2`;
  const [a, b] = await Promise.all(
    [0, 1].map((at) =>
      rule(id, `Va ${at}`, {
        trigger: { on: "changed", fields: ["priorityId"] },
        actions: [{ do: "priority", priorityId: high[at]!.id }],
      }),
    ),
  );
  const one = await make(id);
  await change(one, { priorityId: high[0]!.id });
  assert.ok((await run()) < 20);
  for (const which of [a!, b!]) assert.ok((await runs(which)).length <= 2);
  // Seven in a row, each one with its label: it stops at five.
  const chained = await project();
  const all = [];
  for (let at = 0; at < 7; at += 1)
    all.push(
      await rule(chained, `Paso ${at}`, {
        trigger: { on: "changed", fields: ["labels"] },
        where: [
          { field: "labels", op: "is", value: [`p${at}`] },
          { field: "labels", op: "not", value: [`p${at + 1}`] },
        ],
        actions: [{ do: "label", label: `p${at + 1}` }],
      }),
    );
  // Rules look at an event in the order they were made: backwards, each one needs an event of its own.
  for (const [at, one] of all.entries())
    await sql`update work_rule set created_at = ${1000 - at} where id = ${one}`;
  const long = await make(chained);
  await change(long, { labels: ["p0"] });
  await run();
  assert.deepEqual((await row(long)).labels, ["p0", "p1", "p2", "p3", "p4", "p5"]);
  assert.equal((await runs(all[5]!))[0]!.state, "skipped");
});

test("with the access of who answers for it: gone from the project, it stops and says so", async () => {
  const id = await project();
  const { id: mine } = ok(
    await save("dora", id, "De Dora", {
      trigger: { on: "created" },
      actions: [{ do: "label", label: "d" }],
    }),
  );
  ok(await turn("dora", mine));
  const [member] = await sql<{ id: string }>`
    update project_member set role_id = 'integrante' where project_id = ${id} and user_id = 'dora'
    returning id`;
  assert.ok(member);
  const one = await make(id);
  await run();
  assert.deepEqual((await row(one)).labels, []);
  const now = await listed(id, mine);
  assert.equal(now.state, "paused");
  assert.match(now.reason, /ya no dirige/);
  assert.equal(
    (await sql`select 1 from notice where kind = 'work-rule-paused' and user_id = 'ana'`).length,
    1,
  );
  // Another one who manages it turns it on and answers for it.
  ok(await turn("ana", mine));
  assert.equal((await listed(id, mine)).runsAs, "ana");
});

test("trying it says what it would do and writes nothing", async () => {
  const id = await project();
  const one = await make(id, { title: "Uno" });
  await step(one, "start");
  const all = async () =>
    JSON.stringify([
      await sql`select * from work_package where project_id = ${id} order by id`,
      await sql`select count(*) from work_change`,
      await sql`select count(*) from work_comment`,
      await sql`select count(*) from notice`,
      await sql`select count(*) from work_event`,
      await sql`select last_number from project where id = ${id}`,
    ]);
  const before = await all();
  const tried = async (actions: unknown[]) =>
    ok(
      await fn.ruleTry!({
        as: "ana",
        data: {
          projectId: id,
          name: "Prueba",
          rule: { trigger: { on: "moved", to: [] }, where: [], actions },
        },
      }),
    );
  const good = await tried([
    { do: "create", typeId: "task", title: "Repasar", inside: true },
    { do: "comment", text: "Hola" },
    { do: "tell", who: ["assignee", "managers"] },
  ]);
  assert.equal(good.trials.length, 1);
  assert.equal(good.trials[0].ok, true);
  assert.equal(good.trials[0].detail.length, 3);
  const bad = await tried([{ do: "move", to: "status-review" }]);
  assert.equal(bad.trials[0].ok, false);
  assert.equal(await all(), before);
});

test("a date that comes, once; and one before the rule was on is not looked at", async () => {
  const id = await project();
  const soon = await make(id, { deadline: day(2) });
  const late = await make(id, { deadline: day(-4) });
  const mine = await rule(id, "Vence", {
    trigger: { on: "due", days: -2 },
    actions: [{ do: "label", label: "vence" }],
  });
  for (let times = 0; times < 2; times += 1) {
    await engine.putDates(sql);
    await run();
  }
  assert.deepEqual((await row(soon)).labels, ["vence"]);
  assert.deepEqual((await row(late)).labels, []);
  assert.equal((await runs(mine)).length, 1);
});

test("on its days of the week, once a day for each package", async () => {
  const id = await project();
  const one = await make(id);
  const mine = await rule(id, "Cada día", {
    trigger: { on: "weekly", days: [0, 1, 2, 3, 4, 5, 6] },
    where: [{ field: "closed", op: "is", value: false }],
    actions: [{ do: "comment", text: "¿Cómo va?" }],
  });
  for (let times = 0; times < 2; times += 1) {
    await engine.putDates(sql);
    await run();
  }
  assert.equal((await runs(mine)).length, 1);
  assert.equal((await sql`select 1 from work_comment where package_id = ${one}`).length, 1);
});

test("what comes out of a reserved package is reserved too", async () => {
  const id = await project();
  await rule(id, "Desglosa", {
    trigger: { on: "created" },
    where: [{ field: "reserved", op: "is", value: true }],
    actions: [{ do: "create", typeId: "task", title: "Seguimiento", inside: false }],
  });
  await make(id, { reserved: true });
  await run();
  const found = await sql<{ reserved: boolean }>`
    select reserved from work_package where project_id = ${id} and title = 'Seguimiento'`;
  assert.deepEqual(found, [{ reserved: true }]);
});

test("what waited too long is told and not done; too many in an hour stop it", async () => {
  const id = await project();
  const mine = await rule(id, "Marca", {
    trigger: { on: "created" },
    actions: [{ do: "label", label: "m" }],
  });
  const one = await make(id);
  await sql`update work_event set at = ${Date.now() - 25 * 3_600_000} where project_id = ${id}`;
  await run();
  assert.equal((await runs(mine))[0]!.state, "expired");
  assert.deepEqual((await row(one)).labels, []);
  await sql`
    insert into work_rule_run (rule_id, number, key, at, state)
    select ${mine}, 1, 'many:' || n, ${Date.now()}::bigint, 'done' from generate_series(1, 200) n`;
  await make(id);
  await run();
  assert.match((await listed(id, mine)).reason, /200 veces/);
});

test("what cannot work is not kept, and saving over another is refused", async () => {
  const id = await project();
  const created = { on: "created" };
  const label = [{ do: "label", label: "a" }];
  refused(
    await save("ana", id, "Yo", {
      trigger: created,
      where: [{ field: "assigneeId", op: "is", value: "me" }],
      actions: label,
    }),
    /«yo»/,
  );
  refused(
    await save("ana", id, "Rara", {
      trigger: created,
      where: [{ field: "nada", op: "is", value: "x" }],
      actions: label,
    }),
    /condiciones/,
  );
  refused(
    await save("ana", id, "Estado", {
      trigger: created,
      actions: [{ do: "move", to: "status-otro" }],
    }),
    /ningún flujo/,
  );
  refused(
    await save("ana", id, "Ajena", {
      trigger: created,
      actions: [{ do: "assign", userId: "root2" }],
    }),
    /no participa/,
  );
  const { id: mine } = ok(await save("ana", id, "Buena", { trigger: created, actions: label }));
  const again = { trigger: created, actions: [{ do: "label", label: "b" }] };
  ok(await save("dora", id, "Buena", again, { id: mine, number: 1 }));
  refused(await save("ana", id, "Buena", again, { id: mine, number: 1 }), /Otra persona/);
  refused(await save("ana", id, "BUENA", again), /Ya hay una regla/);
  ok(await fn.ruleRemove!({ as: "ana", data: { id: mine } }));
});
