import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Writing in the projects and reading their plan through MCP (server/mcp/tools/projects-write.ts
 * and projects-plan.ts). What a level keeps from assistants does not exist for them, also to
 * write; what would move other packages of the plan is only shown; and a simulation writes nothing.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Tools = typeof import("../../src/server/mcp/tools.ts");
let projects: Functions;
let fn: Functions;
let plans: Functions;
let mcp: Tools;
let proposals: Functions;
let profileOf: (sql: unknown, id: string) => Promise<any>;
const WRITES = [
  "create_project",
  "create_work_package",
  "update_work_package",
  "transition_work_package",
  "comment_work_package",
  "link_work_packages",
  "link_project_document",
  "log_work_time",
  "propose_work_plan",
  "set_work_calendar",
  "set_project_member",
];
const READS = [
  "read_project_schedule",
  "read_workload",
  "simulate_schedule_change",
  "read_work_calendar",
];

const DAY: [number, number][] = [
  [480, 720],
  [780, 1020],
];
const WEEK = [DAY, DAY, DAY, DAY, DAY, [], []];

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  proposals = await loadFunctions("proposals.functions.ts");
  mcp = (await loadFunctions("mcp/tools.ts")) as never as Tools;
  const forget = (
    (await loadFunctions("extensions.ts")) as never as { forgetExtensionChoice: () => void }
  ).forgetExtensionChoice;
  profileOf = (
    (await loadFunctions("profile.ts")) as never as { readUserProfile: typeof profileOf }
  ).readUserProfile;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await person("blas", "miembro");
  await person("ciro", "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana'), ('o1', 'ciro')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  forget();
  ok(
    await plans.workCalendarSave!({
      as: "root",
      data: {
        scope: "instance",
        ownerId: null,
        version: 0,
        week: WEEK,
        timeZone: "Europe/Madrid",
        exceptions: [],
      },
    }),
  );
});
after(closeDatabase);

async function assistant(who: string, readOnly = false) {
  const tools = mcp.vaultTools(sql, who, await profileOf(sql, who), "es", {
    readOnly,
    extensions: await mcp.activeExtensions(sql),
  });
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const outcome = await tools.run({ name, arguments: args });
    return { ...JSON.parse(outcome.text), isError: outcome.isError };
  };
  return { names: tools.tools.map((one) => one.spec.name), run };
}

const ok = (answer: { ok: boolean; error?: string }): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};
let codes = 0;
/** Ana runs it and Blas works in it; it starts on Monday 4 January 2027. */
async function project(name = "Proyecto") {
  const code = `W${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "blas", roleId: "integrante" },
    }),
  );
  await sql`update project set start_date = '2027-01-04' where id = ${id}`;
  return { id: id as string, code };
}
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as { id: string; ref: string };
const versionOf = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from work_package where id = ${id}`)[0]!.version,
  );
const count = async (table: string, where: string, value: string) =>
  Number(
    (
      await sql.query<{ n: number }>(
        `select count(*)::int as n from ${table} where ${where} = $1`,
        [value],
      )
    )[0]!.n,
  );
/** All of what a project has written: nothing of it changes with what is only shown. */
const snapshot = async (projectId: string) =>
  JSON.stringify([
    await sql`select id, version, start_date, end_date, not_before, duration_days from work_package
      where project_id = ${projectId} order by id`,
    await sql`select count(*)::int as n from work_change where project_id = ${projectId}`,
    await sql`select count(*)::int as n from work_dependency d join work_package w on w.id = d.to_id
      where w.project_id = ${projectId}`,
    await sql`select planned_at from project where id = ${projectId}`,
  ]);

test("the write tools are writes, never destructive, and a read-only token does not get them", async () => {
  const full = await assistant("ana");
  for (const name of [...WRITES, ...READS]) assert.ok(full.names.includes(name), name);
  const reading = await assistant("ana", true);
  assert.ok(!reading.names.some((name) => WRITES.includes(name)));
  for (const name of READS) assert.ok(reading.names.includes(name), name);
  for (const tool of mcp.ALL_TOOLS) {
    if (WRITES.includes(tool.spec.name))
      assert.deepEqual([tool.writes, tool.destructive], [true, undefined]);
    if (READS.includes(tool.spec.name)) assert.equal(tool.writes, undefined);
    if (![...WRITES, ...READS].includes(tool.spec.name)) continue;
    for (const property of Object.values(tool.spec.parameters.properties))
      assert.ok(["string", "number", "boolean"].includes(property.type));
  }
  const got = await reading.run("create_work_package", { project: "W1", title: "No" });
  assert.equal(got.isError, true);
});

test("a project and a package, made once even when sent twice, and the history says mcp", async () => {
  const { run } = await assistant("ana");
  const made = await run("create_project", { name: "Desde un asistente", code: "mcpa" });
  assert.equal(made.isError, false, made.error);
  assert.equal(made.code, "MCPA");
  const [own] = await sql<{ org_id: string; via: string }>`
    select p.org_id, c.via from project p join work_change c on c.project_id = p.id
    where p.id = ${made.id} and c.package_id is null and c.kind = 'created'`;
  assert.deepEqual(own, { org_id: "o1", via: "mcp" });

  const id = randomUUID();
  const ask = {
    project: "MCPA",
    title: "Tarea del asistente",
    assignee: "me",
    labels: "uno, dos",
    estimated_hours: 1.5,
    deadline: "2027-02-01",
    id,
  };
  const first = await run("create_work_package", ask);
  assert.equal(first.isError, false, first.error);
  assert.deepEqual(
    [first.id, first.ref, first.version, first.again],
    [id, "MCPA-0001", 1, undefined],
  );
  const again = await run("create_work_package", ask);
  assert.deepEqual([again.id, again.again], [id, true]);
  assert.equal(await count("work_package", "project_id", made.id), 1);
  const [row] = await sql<{ assignee_id: string; labels: string[]; estimated_minutes: number }>`
    select assignee_id, labels, estimated_minutes from work_package where id = ${id}`;
  assert.deepEqual(
    [row!.assignee_id, row!.labels, Number(row!.estimated_minutes)],
    ["ana", ["uno", "dos"], 90],
  );
  const milestone = await run("create_work_package", {
    project: made.id,
    type: "milestone",
    title: "Hito",
    parent: first.ref,
    end_date: "2027-03-01",
  });
  assert.equal(milestone.isError, false, milestone.error);

  const changed = await run("update_work_package", {
    ref: first.ref,
    version: 1,
    title: "Tarea cambiada",
    deadline: "none",
    labels: "none",
  });
  assert.equal(changed.isError, false, changed.error);
  assert.equal(changed.version, 2);
  assert.deepEqual(changed.changed.sort(), ["deadline", "labels", "title"]);
  const step = await run("transition_work_package", {
    ref: first.ref,
    version: 2,
    transition: "start",
    comment: "Empiezo",
  });
  assert.deepEqual([step.isError, step.version, step.waiting], [false, 3, undefined]);
  const vias = await sql<{
    via: string;
  }>`select distinct via from work_change where package_id = ${id}`;
  assert.deepEqual(
    vias.map((one) => one.via),
    ["mcp"],
  );
});

test("a comment through an assistant is of the person, and says MCP", async () => {
  const { id } = await project();
  const item = await make(id, "Para comentar");
  const { run } = await assistant("ana");
  const got = await run("comment_work_package", { ref: item.ref, body: "Hecho por el asistente" });
  assert.equal(got.isError, false, got.error);
  const [comment] = await sql<{ id: string; author_id: string; author_name: string }>`
    select id, author_id, author_name from work_comment where package_id = ${item.id}`;
  const name = (await profileOf(sql, "ana")).displayName || "ana";
  assert.deepEqual([comment!.author_id, comment!.author_name], ["ana", `${name} (MCP)`]);
  const reply = await run("comment_work_package", {
    ref: item.ref,
    body: "Y otra",
    reply_to: comment!.id,
  });
  assert.equal(reply.isError, false, reply.error);
  assert.equal(await count("work_comment", "package_id", item.id), 2);
});

test("relations, documents and logged time", async () => {
  const { id } = await project();
  const a = await make(id, "Uno");
  const b = await make(id, "Dos");
  const { run } = await assistant("ana");
  const linked = await run("link_work_packages", { ref: a.ref, other: b.ref, kind: "blocks" });
  assert.equal(linked.isError, false, linked.error);
  const [relation] = await sql<{ from_id: string; to_id: string; kind: string }>`
    select from_id, to_id, kind from work_relation where from_id = ${a.id}`;
  assert.deepEqual(relation, { from_id: a.id, to_id: b.id, kind: "blocks" });
  assert.equal(
    (await run("link_work_packages", { ref: a.ref, other: b.ref, kind: "loves" })).isError,
    true,
  );

  await sql`insert into vault_portfolio (user_id, id, name, parent_id, rev) values ('ana', 'w-closed', 'Cerrada', null, 1)`;
  await sql`insert into folder_class (owner_id, portfolio_id, level) values ('ana', 'w-closed', 'restricted')`;
  for (const [doc, folder] of [
    ["w-open", null],
    ["w-shut", "w-closed"],
  ])
    await sql`insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at, updated_at, rev)
      values ('ana', ${doc}, ${doc}, 'markdown', '', ${folder}, 1, 1, 1)`;
  await sql`insert into vault_state (user_id, revision) values ('ana', 1) on conflict (user_id) do nothing`;
  const cited = await run("link_project_document", { ref: a.ref, document_id: "w-open" });
  assert.equal(cited.isError, false, cited.error);
  const shut = await run("link_project_document", { ref: a.ref, document_id: "w-shut" });
  assert.equal(shut.isError, true);
  const none = await run("link_project_document", { ref: a.ref, document_id: "no-such" });
  assert.equal(shut.error, none.error);
  assert.equal(await count("work_document", "package_id", a.id), 1);

  const entry = randomUUID();
  const time = { ref: a.ref, day: "2026-01-05", hours: 1.5, id: entry };
  const logged = await run("log_work_time", time);
  assert.equal(logged.isError, false, logged.error);
  assert.deepEqual([logged.id, logged.minutes, logged.again], [entry, 90, undefined]);
  assert.equal((await run("log_work_time", time)).again, true);
  const [mine] = await sql<{ user_id: string; minutes: number; n: number }>`
    select user_id, minutes, count(*) over ()::int as n from work_time_entry where package_id = ${a.id}`;
  assert.deepEqual([mine!.user_id, Number(mine!.minutes), Number(mine!.n)], ["ana", 90, 1]);
});

test("a level kept from assistants does not exist to write either, and nothing is written", async () => {
  const { id, code } = await project("Con secretos");
  const open = await make(id, "Abierto");
  const secret = await make(id, "Secreto", { classification: "restricted" });
  const closed = await project("Cerrado");
  await sql`update project set level = 'restricted' where id = ${closed.id}`;
  const { run } = await assistant("ana");
  const noPackage = (await run("comment_work_package", { ref: "ZZ-0001", body: "x" })).error;
  const noProject = (await run("create_work_package", { project: "NADA", title: "x" })).error;
  const version = await versionOf(secret.id);
  for (const [name, args, error] of [
    ["update_work_package", { ref: secret.ref, version, title: "Visto" }, noPackage],
    ["transition_work_package", { ref: secret.ref, version, transition: "start" }, noPackage],
    ["comment_work_package", { ref: secret.ref, body: "Hola" }, noPackage],
    ["link_work_packages", { ref: open.ref, other: secret.ref, kind: "relates" }, noPackage],
    ["link_work_packages", { ref: secret.ref, other: open.ref, kind: "depends_on" }, noPackage],
    ["log_work_time", { ref: secret.ref, day: "2026-01-05", minutes: 30 }, noPackage],
    ["create_work_package", { project: code, title: "Hijo", parent: secret.ref }, noPackage],
    ["update_work_package", { ref: open.ref, version: 1, parent: secret.ref }, noPackage],
    ["create_work_package", { project: closed.code, title: "Dentro" }, noProject],
    ["create_project", { name: "Debajo", code: "DEBAJO", parent: closed.code }, noProject],
    ["read_project_schedule", { project: closed.code }, noProject],
    ["read_workload", { project: closed.code }, noProject],
    [
      "simulate_schedule_change",
      { project: code, package: secret.ref, duration_days: 3 },
      noPackage,
    ],
  ] as const) {
    const got = await run(name, args);
    assert.deepEqual([got.isError, got.error], [true, error], `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(await versionOf(secret.id), version);
  assert.equal(await versionOf(open.id), 1);
  assert.equal(await count("work_comment", "package_id", secret.id), 0);
  assert.equal(await count("work_relation", "from_id", open.id), 0);
  assert.equal(await count("work_time_entry", "package_id", secret.id), 0);
  assert.equal(await count("work_package", "project_id", closed.id), 0);
  assert.equal(await count("work_package", "project_id", id), 2);
  assert.equal(await count("project_code", "code", "DEBAJO"), 0);
});

test("of others: a reserved package and a project of somebody else are missing", async () => {
  const { id, code } = await project();
  const reserved = await make(id, "Reservado", { reserved: true });
  const blas = await assistant("blas");
  const noPackage = (await blas.run("comment_work_package", { ref: "ZZ-0001", body: "x" })).error;
  for (const [name, args] of [
    ["comment_work_package", { ref: reserved.ref, body: "Hola" }],
    ["update_work_package", { ref: reserved.ref, version: 1, title: "Mío" }],
  ] as const)
    assert.deepEqual([(await blas.run(name, args)).error], [noPackage]);
  assert.equal(await count("work_comment", "package_id", reserved.id), 0);
  assert.equal(await versionOf(reserved.id), 1);

  const ciro = await assistant("ciro");
  const noProject = (await ciro.run("create_work_package", { project: "NADA", title: "x" })).error;
  const open = await make(id, "Abierto");
  assert.equal(
    (await ciro.run("create_work_package", { project: code, title: "Intruso" })).error,
    noProject,
  );
  assert.equal((await ciro.run("read_project_schedule", { project: code })).error, noProject);
  assert.equal(
    (await ciro.run("update_work_package", { ref: open.ref, version: 1, title: "Intruso" })).error,
    noPackage,
  );
  assert.equal(await count("work_package", "project_id", id), 2);
});

test("a wrong version is a conflict, and a transition that may not be taken is refused", async () => {
  const { id } = await project();
  const item = await make(id, "Disputado");
  ok(
    await fn.packageUpdate!({
      as: "ana",
      data: { id: item.id, version: 1, patch: { title: "Antes" } },
    }),
  );
  const { run } = await assistant("blas");
  const late = await run("update_work_package", { ref: item.ref, version: 1, title: "Después" });
  assert.equal(late.isError, true);
  assert.match(late.error, /Alguien lo cambió/);
  assert.equal(
    (await run("update_work_package", { ref: item.ref, title: "Sin versión" })).isError,
    true,
  );
  const refused = await run("transition_work_package", {
    ref: item.ref,
    version: 2,
    transition: "reopen",
  });
  assert.equal(refused.isError, true);
  const [row] = await sql<{ title: string; status_id: string; version: number }>`
    select title, status_id, version from work_package where id = ${item.id}`;
  assert.deepEqual([row!.title, row!.status_id, Number(row!.version)], ["Antes", "status-new", 2]);
});

/** A, then B after it, both placed by the plan; C after A is of a level kept from assistants. */
async function planned() {
  const { id, code } = await project("Con plan");
  const auto = (title: string, days: number, more = {}) =>
    make(id, title, { scheduleMode: "auto", durationDays: days, ...more });
  const a = await auto("A", 5);
  const b = await auto("B", 3);
  const c = await auto("C secreta", 2, { classification: "restricted" });
  const link = (from: string, to: string) => ({ from, to, type: "FS" });
  const asked = ok(
    await plans.planChange!({
      as: "ana",
      data: { projectId: id, link: [link(a.id, b.id), link(a.id, c.id)] },
    }),
  );
  if (asked.state === "preview")
    ok(
      await plans.planChange!({
        as: "ana",
        data: {
          projectId: id,
          link: [link(a.id, b.id), link(a.id, c.id)],
          accept: asked.preview.fingerprint,
        },
      }),
    );
  return { id, code, a, b, c };
}

test("the schedule leaves out what assistants may not read, and its links", async () => {
  const { code, a, b, c } = await planned();
  const { run } = await assistant("ana");
  const plan = await run("read_project_schedule", { project: code });
  assert.equal(plan.isError, false, plan.error);
  assert.deepEqual(plan.packages.map((one: any) => one.ref).sort(), [a.ref, b.ref].sort());
  assert.ok(!JSON.stringify(plan).includes(c.ref) && !JSON.stringify(plan).includes("secreta"));
  assert.deepEqual(
    plan.dependencies.map((one: any) => [one.from, one.to, one.type]),
    [[a.ref, b.ref, "FS"]],
  );
  assert.equal(plan.packages.find((one: any) => one.ref === b.ref).start_date, "2027-01-11");
  assert.ok(plan.critical.includes(a.ref));
  assert.ok(plan.progress.method);
  assert.equal(plan.packages[0].untrusted_content.title.length > 0, true);
});

test("a simulation writes nothing, and says something hidden moves", async () => {
  const { id, code, a, b } = await planned();
  const before = await snapshot(id);
  const { run } = await assistant("ana");
  const got = await run("simulate_schedule_change", {
    project: code,
    package: a.ref,
    duration_days: 10,
  });
  assert.equal(got.isError, false, got.error);
  assert.equal(got.written, false);
  assert.equal(got.hidden, true);
  assert.deepEqual(got.moves.map((one: any) => one.ref).sort(), [a.ref, b.ref].sort());
  assert.ok(!JSON.stringify(got).includes("secreta"));
  assert.equal(got.fingerprint, undefined);
  assert.notEqual(got.finish.before, got.finish.after);
  assert.equal(await snapshot(id), before);
});

test("dates and dependencies that move others are only shown", async () => {
  const { id, a, b } = await planned();
  const before = await snapshot(id);
  const { run } = await assistant("ana");
  const moved = await run("update_work_package", {
    ref: a.ref,
    version: await versionOf(a.id),
    start_date: "2027-01-18",
  });
  assert.equal(moved.isError, false, moved.error);
  assert.equal(moved.written, false);
  assert.ok(moved.message);
  assert.ok(moved.preview.moves.some((one: any) => one.ref === b.ref));
  assert.equal(moved.preview.hidden, true);
  const d = await make(id, "D", { scheduleMode: "auto", durationDays: 2 });
  const middle = await snapshot(id);
  const linked = await run("link_work_packages", { ref: d.ref, other: b.ref, kind: "depends_on" });
  assert.equal(linked.isError, false, linked.error);
  assert.equal(linked.written, false);
  assert.ok(linked.preview.moves.some((one: any) => one.ref === d.ref));
  assert.equal(await snapshot(id), middle);
  assert.notEqual(middle, before);
});

test("the workload: one's own by default, figures only, with the rules of the load", async () => {
  const { code } = await project();
  const ana = await assistant("ana");
  const mine = await ana.run("read_workload", { weeks: 4 });
  assert.equal(mine.isError, false, mine.error);
  assert.ok(mine.note);
  assert.deepEqual(
    mine.people.map((one: any) => [one.id, one.weeks.length]),
    [["ana", 4]],
  );
  assert.equal((await ana.run("read_workload", { weeks: 13 })).isError, true);
  const theirs = await ana.run("read_workload", { project: code });
  assert.equal(theirs.isError, false, theirs.error);
  assert.ok(theirs.unassigned);
  const blas = await assistant("blas");
  assert.equal((await blas.run("read_workload", { project: code })).isError, true);
  assert.equal((await blas.run("read_workload", { person: "ana" })).isError, true);
});

test("a plan is only proposed: a person sees what it would do, and applies all of it or nothing", async () => {
  const { id, code, a, b } = await planned();
  const before = await snapshot(id);
  const { run } = await assistant("ana");
  const items = [
    { do: "create", key: "zanja", title: "Abrir la zanja", days: 2, assignee: "ana" },
    { do: "create", key: "cable", title: "Tender el cable", parent: "zanja", hours: 6 },
    { do: "change", package: a.ref, days: 10 },
    { do: "link", from: "zanja", to: a.ref },
  ];
  const refused = async (what: unknown, project = code) =>
    assert.equal(
      (await run("propose_work_plan", { project, title: "Plan", items: what })).isError,
      true,
      JSON.stringify(what),
    );
  await refused("no es una lista");
  await refused([]);
  await refused([{ do: "delete", package: a.ref }]);
  await refused([{ do: "change", package: a.ref }]);
  await refused([{ do: "change", package: a.ref, reserved: false }]);
  await refused([{ do: "create", key: "x", title: "X", assignee: "ciro" }]);
  await refused([{ do: "link", from: a.ref, to: "NADA-0001" }]);
  const made = await run("propose_work_plan", {
    project: code,
    title: "Zanja antes",
    reason: "Hace falta",
    items: JSON.stringify(items),
  });
  assert.equal(made.isError, false, made.error);
  assert.equal(made.written, false);
  assert.equal(await snapshot(id), before);

  const [open] = ok(
    await proposals.proposalsRead!({ as: "ana", data: { projectId: id } }),
  ).proposals;
  assert.deepEqual([open.title, open.state, open.size], ["Zanja antes", "open", 4]);
  const look = async (as = "ana") =>
    ok(await proposals.proposalLook!({ as, data: { id: open.id } })).effects;
  const seen = await look();
  assert.equal(seen.problem, null, seen.problem?.message);
  assert.deepEqual(
    seen.items.map((one: any) => [one.do, one.title]),
    [
      ["create", "Abrir la zanja"],
      ["create", "Tender el cable"],
      ["change", "A"],
      ["link", "A"],
    ],
  );
  assert.ok(seen.moves.changes.some((one: any) => one.ref === b.ref));
  // Looking writes nothing, not even a number of the project.
  assert.equal(await snapshot(id), before);
  assert.equal((await look()).fingerprint, seen.fingerprint);

  const apply = (as: string, accept: string) =>
    proposals.proposalApply!({ as, data: { id: open.id, accept } }) as Promise<any>;
  assert.equal((await apply("blas", seen.fingerprint)).ok, false);
  assert.equal(
    ((await proposals.proposalLook!({ as: "ciro", data: { id: open.id } })) as any).ok,
    false,
  );
  await sql`update work_package set version = version + 1 where id = ${a.id}`;
  assert.equal((await apply("ana", seen.fingerprint)).ok, false);
  const done = ok(await apply("ana", (await look()).fingerprint));
  assert.equal(done.made, 2);
  const [dug] = await sql`select w.assignee_id, d.to_id, c.title as inside from work_package w
    join work_dependency d on d.from_id = w.id join work_package c on c.parent_id = w.id
    where w.project_id = ${id} and w.title = 'Abrir la zanja'`;
  assert.deepEqual([dug!.assignee_id, dug!.to_id, dug!.inside], ["ana", a.id, "Tender el cable"]);
  assert.equal((await apply("ana", seen.fingerprint)).ok, false);
  const [told] = await sql`select actor_id, via from work_change
    where project_id = ${id} and kind = 'proposal-applied'`;
  assert.deepEqual({ ...told }, { actor_id: "ana", via: "web" });
});

test("what no longer fits in a proposal is said, and nothing of it is written", async () => {
  const { id, code } = await project();
  const one = await make(id, "Uno");
  const { run } = await assistant("ana");
  await run("propose_work_plan", {
    project: code,
    title: "Tarde",
    items: [
      { do: "create", key: "dos", title: "Dos" },
      { do: "change", package: one.ref, parent: "dos" },
    ],
  });
  await sql`update work_package set deleted_at = 1 where id = ${one.id}`;
  const before = await snapshot(id);
  const [{ id: proposal }] = ok(
    await proposals.proposalsRead!({ as: "ana", data: { projectId: id } }),
  ).proposals;
  const { effects } = ok(await proposals.proposalLook!({ as: "ana", data: { id: proposal } }));
  assert.equal(effects.problem.at, 1);
  assert.equal(effects.items[1].title, null);
  const applied: any = await proposals.proposalApply!({
    as: "ana",
    data: { id: proposal, accept: effects.fingerprint },
  });
  assert.equal(applied.ok, false);
  assert.equal(await snapshot(id), before);
  ok(await proposals.proposalDiscard!({ as: "ana", data: { id: proposal } }));
  const [now] = await sql`select state from work_proposal where id = ${proposal}`;
  assert.equal(now!.state, "discarded");
});

test("a proposal about a package somebody may not see does not exist for them", async () => {
  const { id, code } = await project();
  const secret = await make(id, "Reservado");
  const { run } = await assistant("ana");
  const made = await run("propose_work_plan", {
    project: code,
    title: "Sobre lo reservado",
    items: [{ do: "change", package: secret.ref, parent: null, assignee: "ana" }],
  });
  assert.equal(made.isError, false, made.error);
  await sql`update work_package set reserved = true where id = ${secret.id}`;
  const read = async (as: string) =>
    ok(await proposals.proposalsRead!({ as, data: { projectId: id } })).proposals;
  const [mine] = await read("ana");
  assert.equal(mine.title, "Sobre lo reservado");
  assert.deepEqual(await read("blas"), []);
  for (const door of [proposals.proposalLook!, proposals.proposalDiscard!]) {
    const answer: any = await door({ as: "blas", data: { id: mine.id } });
    assert.equal(answer.ok, false);
    assert.equal(answer.error, "Esa propuesta ya no está.");
  }
});

test("a proposal moves one that the plan places", async () => {
  const { code, a } = await planned();
  const { run } = await assistant("ana");
  const made = await run("propose_work_plan", {
    project: code,
    title: "Más tarde",
    items: [{ do: "change", package: a.ref, start: "2027-01-18" }],
  });
  const { effects } = ok(await proposals.proposalLook!({ as: "ana", data: { id: made.id } }));
  assert.equal(effects.problem, null, effects.problem?.message);
  assert.ok(effects.moves);
  ok(
    await proposals.proposalApply!({
      as: "ana",
      data: { id: made.id, accept: effects.fingerprint },
    }),
  );
  const [now] = await sql`select start_date::text as day from work_package where id = ${a.id}`;
  assert.equal(now!.day, "2027-01-18");
});

test("the ids it asks for can be read, and the organization goes by its name or that of the one above", async () => {
  await sql`insert into app_org (id, name) values ('o2', 'Gestión  Interna'), ('o3', 'Ajena'), ('o4', 'Igual'), ('o5', 'igual')`;
  await sql`insert into app_role (id, name) values ('solo', 'Solo mira')`;
  await sql`insert into app_role_permission (role_id, permission_key) values ('solo', 'projects.use')`;
  await person("dora", "jefe");
  await person("eva", "solo");
  await sql`insert into app_org_member (org_id, user_id)
    values ('o1', 'dora'), ('o2', 'dora'), ('o4', 'dora'), ('o5', 'dora'), ('o1', 'eva')`;
  const { run } = await assistant("dora");
  const all = await run("list_project_options");
  assert.deepEqual(all.organizations.map((one: any) => one.id).sort(), ["o1", "o2", "o4", "o5"]);
  assert.deepEqual([all.can_create_projects, all.types, all.people], [true, undefined, undefined]);
  const looking = await (await assistant("eva")).run("list_project_options");
  assert.deepEqual([looking.can_create_projects, looking.organizations], [false, []]);

  const none = await run("create_project", { name: "Sin decirla", code: "SINORG" });
  assert.match(none.error, /puedes usar varias/);
  const same = await run("create_project", { name: "X", code: "SAME", organization: "Igual" });
  assert.match(same.error, /varias organizaciones con ese nombre/);
  // One that is not theirs is answered as one that does not exist.
  const [other, gone] = await Promise.all(
    ["Ajena", "No existe"].map((organization) =>
      run("create_project", { name: "X", code: "AJENA", organization }),
    ),
  );
  assert.match(other.error, /list_project_options/);
  assert.equal(other.error, gone.error);

  const top = await run("create_project", {
    name: "Cronogramas",
    code: "CRO",
    kind: "program",
    organization: "gestión interna",
  });
  assert.equal(top.isError, false, top.error);
  const under = await run("create_project", { name: "Pies", code: "PIES", parent: "CRO" });
  assert.equal(under.isError, false, under.error);
  const [row] = await sql`select org_id, parent_id from project where id = ${under.id}`;
  assert.deepEqual({ ...row }, { org_id: "o2", parent_id: top.id });

  const inside = await run("list_project_options", { project: "PIES" });
  assert.ok(inside.types.some((one: any) => one.id === "task"));
  assert.ok(inside.priorities.length && inside.resolutions.length);
  assert.deepEqual(
    inside.people.map((one: any) => one.id),
    ["dora"],
  );
  // Of others, or of a level kept from assistants, it does not exist.
  const { run: ana } = await assistant("ana");
  const missing = (await ana("list_project_options", { project: "NADA" })).error;
  assert.equal((await ana("list_project_options", { project: "PIES" })).error, missing);
  await sql`update project set level = 'restricted' where id = ${under.id}`;
  assert.equal((await run("list_project_options", { project: "PIES" })).error, missing);
});

test("a schedule made elsewhere is brought whole: tree, dates, hours, order and what is done", async () => {
  await person("fede", "jefe");
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'fede')`;
  const { run } = await assistant("fede");
  const good = async (name: string, args: Record<string, unknown>) => {
    const got = await run(name, args);
    assert.equal(got.isError, false, `${name} ${JSON.stringify(args)}: ${JSON.stringify(got)}`);
    return got;
  };
  await good("create_project", { name: "Traído", code: "TRAE" });
  const of = async (title: string, more: Record<string, unknown> = {}) =>
    (await good("create_work_package", { project: "TRAE", title, id: randomUUID(), ...more })).ref;
  const top = await of("Módulo", { start_date: "2027-01-04", end_date: "2027-01-29" });
  const refs: string[] = [];
  // One after another, as «follows» left them; one starts the very day the one before ends.
  for (const [start_date, end_date] of [
    ["2027-01-04", "2027-01-08"],
    ["2027-01-11", "2027-01-15"],
    ["2027-01-15", "2027-01-20"],
    ["2027-01-25", "2027-01-29"],
  ] as const)
    refs.push(
      await of(`Tarea ${start_date}`, {
        parent: top,
        start_date,
        end_date,
        estimated_hours: 8,
        labels: "Funcionalidad",
        assignee: "me",
      }),
    );
  const links = [];
  for (let n = 1; n < refs.length; n += 1)
    links.push(
      await run("link_work_packages", { ref: refs[n], other: refs[n - 1], kind: "depends_on" }),
    );
  // The dates it came with are the ones it keeps: nothing waits for a person.
  assert.deepEqual(
    links.map((one) => [one.isError, one.written]),
    [
      [false, true],
      [false, true],
      [false, true],
    ],
  );
  const kept = await sql<{ day: string; until: string }>`
    select w.start_date::text as day, w.end_date::text as until from work_package w
    join project_code c on c.project_id = w.project_id where c.code = 'TRAE' order by w.number`;
  assert.deepEqual(
    kept.map((one) => `${one.day} ${one.until}`),
    [
      "2027-01-04 2027-01-29",
      "2027-01-04 2027-01-08",
      "2027-01-11 2027-01-15",
      "2027-01-15 2027-01-20",
      "2027-01-25 2027-01-29",
    ],
  );
  const read = await good("read_work_package", { ref: refs[0] });
  const finish = read.transitions.find((one: any) => one.id === "finish");
  await good("transition_work_package", {
    ref: refs[0],
    version: read.version,
    transition: finish.id,
  });
  const all = await good("list_work_packages", { project: "TRAE", closed: "all" });
  assert.deepEqual([all.total, all.packages.filter((one: any) => one.closed).length], [5, 1]);
});

test("the work calendar is read and changed by whoever may, and nobody else", async () => {
  const { code, id } = await project("Con calendario");
  const root = await assistant("root");
  const ana = await assistant("ana");
  const now = await root.run("read_work_calendar");
  assert.equal(now.isError, false, now.error);
  assert.deepEqual(
    [now.ready, now.time_zone, now.week.split("; ")[0]],
    [true, "Europe/Madrid", "mon 08:00-12:00 13:00-17:00"],
  );
  // Only its holidays change; sent twice, they are still one each.
  let { version } = now;
  for (let time = 0; time < 2; time += 1) {
    const set = await root.run("set_work_calendar", {
      version,
      add_holidays: "2030-12-25 Navidad; 2031-02-24..2031-02-25 Carnaval",
    });
    assert.equal(set.isError, false, set.error);
    assert.deepEqual([set.week, set.time_zone, set.holidays.length], [now.week, now.time_zone, 2]);
    version = set.version;
  }
  const stale = await root.run("set_work_calendar", {
    version: now.version,
    time_zone: "Asia/Tokyo",
  });
  assert.match(stale.error, /Alguien cambió este calendario/);
  const less = await root.run("set_work_calendar", { version, remove_holidays: "2030-12-25" });
  assert.deepEqual(
    less.holidays.map((one: any) => [one.from, one.to, one.untrusted_content.name]),
    [["2031-02-24", "2031-02-25", "Carnaval"]],
  );

  // Who does not configure the projects: neither the installation nor an organization.
  for (const args of [{}, { organization: "Central" }, { organization: "No existe" }]) {
    for (const got of [
      await ana.run("read_work_calendar", args),
      await ana.run("set_work_calendar", { ...args, version: 0, week: "mon 08:00-09:00" }),
    ])
      assert.match(got.error, /no permite configurar/);
  }
  // Whoever runs a project, its own; whoever works in it only reads it, once they may use them.
  const own = await ana.run("read_work_calendar", { project: code });
  assert.deepEqual([own.version, own.week, own.ready], [0, undefined, true]);
  assert.equal(own.from_above.week, now.week);
  const set = await ana.run("set_work_calendar", {
    project: code,
    version: 0,
    week: "Mon-Thu 07:00-15:30; sat 09:00-13:00",
  });
  assert.equal(set.isError, false, set.error);
  assert.equal(
    set.week,
    "mon 07:00-15:30; tue 07:00-15:30; wed 07:00-15:30; thu 07:00-15:30; sat 09:00-13:00",
  );
  const [told] = await sql`select count(*)::int as n from work_calendar where project_id = ${id}`;
  assert.equal(told!.n, 1);
  const ciro = await assistant("ciro");
  assert.equal(
    (await ciro.run("read_work_calendar", { project: code })).error,
    (await ciro.run("read_work_calendar", { project: "NADA" })).error,
  );

  // An organization, by its name.
  const org = await root.run("set_work_calendar", {
    organization: "central",
    version: 0,
    add_holidays: "2030-07-25 Fundación",
  });
  assert.equal(org.isError, false, org.error);
  assert.deepEqual([org.week, org.holidays.length, org.ready], [undefined, 1, true]);

  for (const [args, error] of [
    [{ week: "lunes 08:00-12:00" }, /Escribe la semana/],
    [{ week: "mon 8-12" }, /Escribe la semana/],
    [{ week: "mon 08:00-12:00; mon 13:00-14:00" }, /Escribe la semana/],
    [{ week: "fri-mon 08:00-12:00" }, /Escribe la semana/],
    [{ week: "mon 12:00-08:00" }, /Revisa las horas/],
    [{ time_zone: "Marte/Norte" }, /zona horaria no existe/],
    [{ add_holidays: "25/12/2030" }, /Escribe los festivos/],
    [{ add_holidays: "2030-02-31" }, /Escribe los festivos/],
    [{ remove_holidays: "2030-01-01" }, /Ningún festivo/],
    [{}, /Indica qué cambia/],
  ] as const) {
    const got = await ana.run("set_work_calendar", { project: code, version: 1, ...args });
    assert.match(got.error ?? "", error, JSON.stringify(args));
  }
  const same = await ana.run("read_work_calendar", { project: code });
  assert.deepEqual([same.version, same.week], [1, set.week]);
});

test("without a work calendar it is said, and set from the assistant the dependencies go in", async () => {
  await sql`delete from work_calendar`;
  const { code } = await project("Sin calendario");
  const root = await assistant("root");
  const { run } = await assistant("ana");
  const one = await run("create_work_package", { project: code, title: "Antes" });
  const two = await run("create_work_package", { project: code, title: "Después" });
  const link = { ref: two.ref, other: one.ref, kind: "depends_on" };
  assert.equal((await run("list_project_options", { project: code })).work_calendar, false);
  assert.match((await run("link_work_packages", link)).error, /Calendario laboral/);
  const none = await root.run("read_work_calendar");
  assert.deepEqual([none.version, none.ready], [0, false]);
  const half = await root.run("set_work_calendar", { version: 0, week: "mon-fri 08:00-17:00" });
  assert.match(half.error, /necesita sus horas y su zona horaria/);
  const set = await root.run("set_work_calendar", {
    version: 0,
    week: "mon-fri 08:00-13:00 14:00-17:00",
    time_zone: "America/Guayaquil",
  });
  assert.deepEqual([set.isError, set.ready, set.version], [false, true, 1]);
  assert.equal((await run("list_project_options", { project: code })).work_calendar, true);
  const linked = await run("link_work_packages", link);
  assert.deepEqual([linked.isError, linked.written], [false, true], linked.error);
});

test("whoever runs a project gives a role in it, to exactly who was named, and nobody else does", async () => {
  await person("oscar", "miembro");
  await person("renato", "miembro");
  await person("renato2", "miembro");
  await sql`insert into app_role (id, name) values ('sinnada', 'Sin proyectos')`;
  await person("fuera", "sinnada");
  await sql`update "user" set name = 'Oscar Guillermo Paredes' where id = 'oscar'`;
  await sql`update "user" set name = 'Renato Vinicio Sosa' where id = 'renato'`;
  await sql`update "user" set name = 'Renato José Sosa' where id = 'renato2'`;
  const { code, id } = await project("Con gente");
  const { run } = await assistant("ana");
  const roles = (await run("list_project_options")).roles;
  assert.deepEqual(roles[0], { id: "direccion", name: "Dirección", role_level: 3 });
  const put = (more: Record<string, unknown>) =>
    run("set_project_member", { project: code, role: "Dirección", ...more });
  const rolesOf = async (who: string) =>
    (
      await sql<{ role_id: string }>`
        select role_id from project_member where project_id = ${id} and user_id = ${who}`
    ).map((one) => one.role_id);

  const made = await put({ member: "oscar guillermo  paredes" });
  assert.deepEqual([made.isError, made.written, made.role_level], [false, true, 3], made.error);
  assert.deepEqual(await rolesOf("oscar"), ["direccion"]);
  const [told] = await sql<{ via: string }>`
    select via from work_change where project_id = ${id} and kind = 'member-added'
    order by at desc limit 1`;
  assert.equal(told!.via, "mcp");
  // Twice is once; another role takes the place of the one there was.
  assert.equal((await put({ member: "oscar" })).written, false);
  const less = await put({ member: "oscar", role: "integrante" });
  assert.deepEqual([less.written, less.before], [true, "Dirección"]);
  assert.deepEqual(await rolesOf("oscar"), ["integrante"]);

  // Not exact: who it may be, and nothing written.
  const which = await put({ member: "Renato Sosa" });
  assert.deepEqual(which.candidates.map((one: any) => one.id).sort(), ["renato", "renato2"]);
  assert.equal(which.written, false);
  // Without its accent, and with a name in between left out.
  const jose = await put({ member: "sosa renato jose" });
  assert.deepEqual(
    jose.candidates.map((one: any) => one.id),
    ["renato2"],
  );
  const only = await put({ member: "Renato Vinicio" });
  assert.deepEqual([only.written, only.candidates.length], [false, 1]);
  assert.deepEqual([...(await rolesOf("renato")), ...(await rolesOf("renato2"))], []);
  assert.equal((await put({ member: which.candidates[0].id })).written, true);
  assert.equal(
    (await put({ member: "Central", kind: "organization", role: "lectura" })).written,
    true,
  );

  for (const [args, error] of [
    [{ member: "Nadie Así" }, /Nadie que puedas añadir/],
    [{ member: "fuera" }, /Su rol no permite usar los proyectos/],
    [{ member: "me", role: "lectura" }, /Tu propio papel/],
    [{ member: "ana", role: "lectura" }, /Tu propio papel/],
    [{ member: "oscar", role: "Jefazo" }, /Ese papel no existe/],
    [{ member: "oscar", kind: "grupo" }, /Usa person/],
  ] as const)
    assert.match((await put(args)).error ?? "", error, JSON.stringify(args));

  // Who works in it does not, and to who is not in it, it does not exist.
  const blas = await assistant("blas");
  const no = await blas.run("set_project_member", {
    project: code,
    member: "blas",
    role: "direccion",
  });
  assert.match(no.error, /Tu papel en el proyecto no lo permite/);
  const { code: other } = await project("Ajeno");
  await sql`delete from project_member where user_id = 'blas' and project_id =
    (select project_id from project_code where code = ${other})`;
  const gone = await blas.run("set_project_member", {
    project: other,
    member: "oscar",
    role: "lectura",
  });
  const none = await blas.run("set_project_member", {
    project: "NADA",
    member: "oscar",
    role: "lectura",
  });
  assert.equal(gone.error, none.error);
  const readOnly = await assistant("ana", true);
  assert.ok(!readOnly.names.includes("set_project_member"));
});
