import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Work } from "../../../src/domain/federation/trust-messages.ts";
import { closeDatabase, loadFunctions, person, sql } from "../server-functions.ts";

/**
 * The projects a node shows to its Hub: what goes, what never does, and who decides it. The node
 * answers from its own tables (remote.ts and projects/figures.ts), the Hub asks and keeps nothing.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";
process.env.FEDERATION_MODE = "node";

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let progress: Functions;
let shown: Functions;
let federation: Functions;
let forgetExtension: () => void;

// After the hooks of server-functions.ts.
const { OPERATION_VERSION, operation } =
  await import("../../../src/domain/federation/operations.ts");
const inbox = await import("../../../src/server/federation/inbox.ts");
const asking = await import("../../../src/server/federation/asking.ts");
const switchboard = await import("../../../src/server/federation/switchboard.ts");
const { remoteEffects } = await import("../../../src/server/remote.ts");
const { forgetRoleGrants } = await import("../../../src/server/profile.ts");

const HUB = randomUUID();

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  progress = await loadFunctions("progress.functions.ts");
  shown = await loadFunctions("shown.functions.ts");
  federation = await loadFunctions("federation.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  forgetExtension = extensions.forgetExtensionChoice;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  await person("blas", "miembro");
  await person("jefa", "admin");
  for (const [id, name] of [
    ["o1", "Central"],
    ["o2", "Sur"],
  ])
    await sql`insert into app_org (id, name) values (${id}, ${name})`;
  for (const org of ["o1", "o2"])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, 'ana')`;
  await sql`
    insert into federation_link (hub_id, hub_name, hub_url, state)
    values (${HUB}, 'Central', 'https://hub.test', 'active')
  `;
});
after(async () => {
  delete process.env.FEDERATION_MODE;
  await closeDatabase();
});
beforeEach(async () => {
  forgetRoleGrants();
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  forgetExtension();
  await sql`delete from app_setting where key = 'classification_policy'`;
  await sql`delete from project_shown`;
  await delegate(null);
});

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""}`);
  return answer;
};

let codes = 0;
/** Ana runs it, Blas works in it. */
async function project(orgId = "o1", parentId: string | null = null): Promise<string> {
  const code = `F${(codes += 1)}`;
  const data = {
    name: `Proyecto ${code}`,
    code,
    kind: "project",
    orgId,
    parentId,
    templateId: null,
  };
  const { id } = ok(await projects.projectCreate!({ as: "ana", data }));
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "blas", roleId: "integrante" },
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
const finish = async (id: string) =>
  ok(
    await work.packageStep!({
      as: "ana",
      data: { id, version: await version(id), transition: "finish", patch: {} },
    }),
  );
const show = (projectId: string, titles = false, program = "") =>
  shown.projectShow!({ as: "ana", data: { projectId, titles, program } });

async function delegate(orgIds: string[] | null, capability = "federation.projects.read") {
  await sql`delete from federation_delegation`;
  await sql`
    insert into federation_delegation (capability, approval, org_ids, granted_by)
    values (${capability}, false, ${orgIds && JSON.stringify(orgIds)}::jsonb, 'jefa')
  `;
}

const workOf = (name: string, input: Record<string, unknown>): Work => ({
  id: randomUUID(),
  correlationId: randomUUID(),
  operation: name,
  version: OPERATION_VERSION,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  actor: { id: "h1", name: "Olga", secondFactor: true },
  input,
});
type Told = { state: string; code: string; message: string; result: any };
const ask = async (name: string, input: Record<string, unknown> = {}) =>
  (await inbox.answerQuery(sql, workOf(name, input), remoteEffects)) as Told;
const listed = async (query = "") =>
  ((await ask("projects.list", { query })).result?.rows ?? []) as { id: string }[];
const figures = async (projectId: string) => (await ask("projects.figures", { projectId })).result;

/** What says which project it is, and when: the rest must be the same for the same content. */
const bare = (row: Record<string, unknown>) => {
  const { id: _id, code: _code, name: _name, at: _at, ...rest } = row;
  return rest;
};

/** A task, a milestone late, a finished deliverable, an incident and a risk open. */
async function seeded(projectId: string) {
  await make(projectId, { title: "Tarea-secreta-92" });
  const late = await make(projectId, { typeId: "milestone", title: "Hito-secreto-91" });
  await sql`update work_package set deadline = '2000-01-02' where id = ${late}`;
  await finish(await make(projectId, { typeId: "deliverable", title: "Entrega" }));
  await make(projectId, { typeId: "incident", title: "Caída" });
  await make(projectId, { typeId: "risk", title: "Lluvia" });
}

test("a project nobody showed is not there, and neither are its figures", async () => {
  const id = await project();
  await seeded(id);
  assert.deepEqual(await listed(), [], "delegated, but nothing shown");
  const refused = await ask("projects.figures", { projectId: id });
  assert.deepEqual([refused.state, refused.code], ["rejected", "refused"]);
  const none = await ask("projects.figures", { projectId: "nada" });
  assert.equal(none.message, refused.message, "not shown and not there say the same");
  ok(await show(id));
  assert.deepEqual(
    (await listed()).map((row) => row.id),
    [id],
  );
});

test("only in the organizations delegated", async () => {
  const north = await project("o1");
  const south = await project("o2");
  ok(await show(north));
  ok(await show(south));
  await delegate(["o2"]);
  assert.deepEqual(
    (await listed()).map((row) => row.id),
    [south],
  );
  assert.equal((await ask("projects.figures", { projectId: north })).code, "refused");
});

test("what is reserved or may not go out is not counted, and nothing tells it", async () => {
  const plain = await project();
  const more = await project();
  const phases: string[] = [];
  for (const id of [plain, more]) {
    await seeded(id);
    phases.push(await make(id, { typeId: "phase", title: "Fase" }));
    ok(await show(id));
  }
  // The same, and besides what never goes: a phase with only that under it is no parent.
  const below = await make(more, { parentId: phases[1], title: "Debajo" });
  await sql`update work_package set level = 'confidential' where id = ${below}`;
  const hidden = await make(more, { typeId: "incident", title: "Oculta" });
  await sql`update work_package set level = 'confidential' where id = ${hidden}`;
  const closed = await make(more, { typeId: "deliverable", title: "Cerrada" });
  await sql`update work_package set level = 'restricted' where id = ${closed}`;
  await make(more, { typeId: "milestone", title: "Reservado", reserved: true });
  await make(more, { typeId: "risk", reserved: true });
  const [one, other] = [await figures(plain), await figures(more)];
  assert.deepEqual(bare(other), bare(one));
  assert.deepEqual(
    [one.milestones, one.deliverables, one.incidents.open, one.risks.open],
    [
      { total: 1, done: 0, late: 1, next: "2000-01-02" },
      { total: 1, done: 1, approved: 1, late: 0 },
      1,
      1,
    ],
  );

  // A project of a level that does not go out is not there, however shown.
  const secret = await project();
  ok(await show(secret));
  for (const level of ["confidential", "restricted"]) {
    await sql`update project set level = ${level} where id = ${secret}`;
    assert.equal(
      (await listed()).some((row) => row.id === secret),
      false,
      level,
    );
  }
  // Nor when the policy closes its level to other instances.
  const policy = {
    public: { publicLink: true, mcp: true, download: true, index: true, outside: true },
    internal: { publicLink: true, mcp: true, download: true, index: true, outside: false },
    confidential: { publicLink: false, mcp: true, download: true, index: true, outside: false },
    restricted: { publicLink: false, mcp: false, download: false, index: true, outside: false },
  };
  await sql`
    insert into app_setting (key, value) values ('classification_policy', ${JSON.stringify(policy)})
  `;
  assert.deepEqual(await listed(), []);
});

test("milestone titles go only when chosen, and package titles never", async () => {
  const id = await project();
  await seeded(id);
  ok(await show(id));
  const without = JSON.stringify(await figures(id)) + JSON.stringify(await listed());
  for (const title of ["Hito-secreto-91", "Tarea-secreta-92", "Entrega", "Caída", "Lluvia"])
    assert.equal(without.includes(title), false, title);
  ok(await show(id, true));
  const withTitles = JSON.stringify(await figures(id));
  assert.equal(withTitles.includes("Hito-secreto-91"), true);
  for (const title of ["Tarea-secreta-92", "Entrega", "Caída", "Lluvia"])
    assert.equal(withTitles.includes(title), false, title);
  assert.equal(JSON.stringify(await listed()).includes("Hito-secreto-91"), false, "not in lists");
});

test("with nothing left out, the figure is the one its manager sees", async () => {
  const id = await project();
  const done = await make(id, { estimatedMinutes: 600, remainingMinutes: 0 });
  await make(id, { estimatedMinutes: 600, remainingMinutes: 300 });
  await make(id, { typeId: "deliverable" });
  await finish(done);
  ok(await show(id));
  for (const method of ["packages", "weighted", "effort", "deliverables", "manual"]) {
    const { project: read } = ok(await projects.projectState!({ as: "ana", data: { ref: id } }));
    ok(
      await projects.projectUpdate!({
        as: "ana",
        data: { id, version: read.version, patch: { progressMethod: method } },
      }),
    );
    if (method === "manual")
      ok(await progress.projectProgressSet!({ as: "ana", data: { id, percent: 40 } }));
    const mine = ok(await progress.projectProgress!({ as: "ana", data: { id } })).progress;
    const hub = (await figures(id)).progress;
    assert.deepEqual([hub.method, hub.percent, hub.hidden], [method, mine.percent, false], method);
  }
  // A project inside that is not shown: something is missing, not what.
  const inside = await project("o1", id);
  await make(inside);
  const { project: read } = ok(await projects.projectState!({ as: "ana", data: { ref: id } }));
  ok(
    await projects.projectUpdate!({
      as: "ana",
      data: { id, version: read.version, patch: { progressMethod: "packages" } },
    }),
  );
  const told = await figures(id);
  assert.equal(told.progress.hidden, true);
  assert.equal(JSON.stringify(told).includes(inside), false);
  ok(await show(inside));
  assert.equal((await figures(id)).progress.hidden, false);
});

test("against the baseline, and what is late", async () => {
  const id = await project();
  const one = await make(id);
  await sql`update work_package set start_date = '2031-01-01', end_date = '2031-03-10' where id = ${one}`;
  await sql`
    insert into project_baseline (id, project_id, name, reason, end_date, time_zone, created_at)
    values ('b1', ${id}, 'Inicio', 'Firmado', '2031-03-01', 'UTC', 1),
      ('b0', ${id}, 'Antes', 'Borrador', '2030-01-01', 'UTC', 0)
  `;
  ok(await show(id));
  const { schedule } = await figures(id);
  assert.deepEqual(
    [schedule.finish, schedule.baselineFinish, schedule.slipDays, schedule.lateOpen],
    ["2031-03-10", "2031-03-01", 9, 0],
  );
});

test("what a node says is cut, and what cannot be is not trusted", () => {
  const list = operation("projects.list")!.output;
  const row = {
    id: "p",
    name: `<script>${"x".repeat(5000)}</script>`,
    milestones: { total: 2, done: 5, late: -3, next: "mañana" },
    incidents: { open: -1, bySeverity: Array.from({ length: 30 }, () => ({ name: "a" })) },
    progress: { method: "packages", percent: 400, hidden: "sí" },
  };
  const read = list.parse({ rows: [row] }) as { rows: any[] };
  const [got] = read.rows;
  assert.equal(got.name.length, 120);
  assert.deepEqual(got.milestones, { total: 2, done: 5, late: null, next: null }, "as reported");
  assert.deepEqual(got.incidents, { open: null, bySeverity: [] });
  assert.equal(got.progress.percent, null);
  assert.equal(list.safeParse({ rows: Array.from({ length: 101 }, () => row) }).success, false);
});

test("no input of these names another instance, and an id of another is just missing", () => {
  for (const name of ["projects.list", "projects.figures"]) {
    const shape = (operation(name)!.input as any).shape as Record<string, unknown>;
    assert.equal(
      Object.keys(shape).some((key) => /instance|node|hub|url/i.test(key)),
      false,
      name,
    );
  }
  const strict = operation("projects.figures")!.input.safeParse({
    projectId: "p",
    instanceId: randomUUID(),
  });
  assert.equal(strict.success, false);
});

test("a delegation taken back or past its date is none", async () => {
  const id = await project();
  ok(await show(id));
  await sql`update federation_delegation set expires_at = now() - interval '1 second'`;
  assert.equal((await ask("projects.list")).code, "capability_not_delegated");
  await delegate(null, "federation.users.read");
  assert.equal((await ask("projects.figures", { projectId: id })).code, "capability_not_delegated");
});

test("with the projects turned off, nothing is answered", async () => {
  const id = await project();
  ok(await show(id));
  await sql`update app_plugin set enabled = false where id = 'proyectos'`;
  forgetExtension();
  for (const [name, input] of [
    ["projects.list", {}],
    ["projects.figures", { projectId: id }],
  ] as const)
    assert.deepEqual(
      [(await ask(name, input)).state, (await ask(name, input)).code],
      ["rejected", "unavailable"],
    );
});

test("only who runs it shows it; the history says so; whoever administers the node takes it out", async () => {
  const id = await project();
  const refused = await shown.projectShow!({
    as: "blas",
    data: { projectId: id, titles: false, program: "" },
  });
  assert.equal(refused.ok, false);
  ok(await show(id, false, "Interoperabilidad"));
  const state = ok(await shown.projectShown!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual(
    [state.linked, state.delegated, state.may, state.shown.program],
    [true, true, true, "Interoperabilidad"],
  );
  const preview = ok(await shown.projectShownPreview!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual(bare(preview.figures), bare(await figures(id)), "what the Hub would get");
  assert.equal(
    (await shown.projectShownPreview!({ as: "blas", data: { projectId: id } })).ok,
    false,
    "only who runs it",
  );

  const node = ok(await federation.nodeState!({ as: "jefa" }));
  assert.deepEqual(
    node.shown.map((item: { id: string }) => item.id),
    [id],
  );
  ok(await federation.hideShownProject!({ as: "jefa", data: { projectId: id } }));
  assert.equal(
    (await federation.hideShownProject!({ as: "ana", data: { projectId: id } })).ok,
    false,
  );
  assert.deepEqual(await listed(), []);
  const kinds = await sql<{ kind: string; actor_name: string }>`
    select kind, actor_name from work_change where project_id = ${id} and kind like '%hub' order by id
  `;
  assert.deepEqual(
    kinds.map((row) => row.kind),
    ["shown-to-hub", "hidden-from-hub"],
  );
  const events = await sql<{ reason: string }>`
    select reason from federation_event where operation = 'projects.shown' and resource = ${id}
    order by seq
  `;
  assert.deepEqual(
    events.map((row) => row.reason),
    ["shown", "hidden"],
  );
  process.env.FEDERATION_MODE = "standalone";
  try {
    const off = ok(await shown.projectShown!({ as: "ana", data: { projectId: id } }));
    assert.equal(off.linked, false, "not a node: nothing to show");
  } finally {
    process.env.FEDERATION_MODE = "node";
  }
});

test("across nodes: each one as it says, who did not answer, and nothing kept", async () => {
  const id = await project();
  await seeded(id);
  ok(await show(id, false, "Interoperabilidad"));
  const nodes = [randomUUID(), randomUUID(), randomUUID()];
  const delegation = JSON.stringify([{ capability: "federation.projects.read", approval: false }]);
  for (const [index, nodeId] of nodes.entries())
    await sql`
      insert into federation_node (id, name, trust, delegation)
      values (${nodeId}, ${`Sede ${index}`}, 'active', ${delegation}::jsonb)
    `;
  // An operator without that assignment is not even sent.
  const op = { id: "blas", name: "blas", secondFactor: true, everything: false };
  const denied = await asking.askQuery(sql, op, nodes[0]!, "projects.list", { query: "", page: 0 });
  assert.equal(denied.ok, false);

  process.env.FEDERATION_MODE = "hub";
  try {
    const asked = federation.askProjectsEverywhere!({ as: "jefa" });
    let done = false;
    void asked.then(() => (done = true));
    // Two answer from the database here; the third says it failed.
    while (!done) {
      for (const [index, nodeId] of nodes.entries())
        for (const item of switchboard.takeQueries(nodeId, 10)) {
          const answer =
            index < 2
              ? (await inbox.answerQuery(sql, item, remoteEffects))!
              : { id: item.id, state: "failed" as const, code: "error", message: "", result: null };
          await switchboard.answered(nodeId, answer);
        }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const { nodes: answers } = ok(await asked);
    assert.deepEqual(
      answers.map((item: { name: string; ok: boolean }) => [item.name, item.ok]),
      [
        ["Sede 0", true],
        ["Sede 1", true],
        ["Sede 2", false],
      ],
    );
    assert.equal(answers[0].data.rows[0].program, "Interoperabilidad");
    assert.equal((await sql`select 1 from federation_operation`).length, 0);
    const kept = JSON.stringify(await sql`select * from federation_event`);
    assert.equal(kept.includes("Proyecto F"), false, "no name is written");
  } finally {
    process.env.FEDERATION_MODE = "node";
  }
});
