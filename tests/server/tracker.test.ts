import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Fields, forms, workflows, approvals, files and reserved packages, through their functions. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let fn: Functions;
let setup: Functions;
let files: typeof import("../../src/server/projects/files.ts");
let sweeps: typeof import("../../src/server/projects/sweeps.ts");
let keys: typeof import("../../src/server/projects/file-keys.ts");
let extensions: { forgetExtensionChoice: (id?: string) => void };

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  setup = await loadFunctions("work-setup.functions.ts");
  files = (await loadFunctions("projects/files.ts")) as never;
  sweeps = (await loadFunctions("projects/sweeps.ts")) as never;
  keys = (await loadFunctions("projects/file-keys.ts")) as never;
  extensions = (await loadFunctions("extensions.ts")) as never;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani", "eva", "quim"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = <T extends Answer>(answer: T): T => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
let codes = 0;
/** Ana runs it; Blas and Eva work in it, Quim is its quality and Carla reads. */
async function project(more: Record<string, unknown> = {}): Promise<string> {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${(codes += 1)}`,
        code: `T${codes}`,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
        ...more,
      },
    }),
  );
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["eva", "integrante"],
    ["quim", "calidad"],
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
const make = async (as: string, projectId: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as, data: { projectId, typeId: "bug", title: "Un error", ...more } }),
  ) as unknown as { id: string; ref: string };
const read = (as: string, ref: string) => fn.packageState!({ as, data: { ref } });
const seen = async (as: string, ref: string) => ok(await read(as, ref)).package as any;
const change = (as: string, id: string, version: number, patch: Record<string, unknown>) =>
  fn.packageUpdate!({ as, data: { id, version, patch } });
const step = (as: string, id: string, transition: string, more: Record<string, unknown> = {}) =>
  fn.packageStep!({ as, data: { id, version: 99, transition, ...more } });

/** From new to doing, to review and, with the vote of quality, to done. */
const APPROVED = {
  start: "status-new",
  statuses: ["status-new", "status-doing", "status-review", "status-done"],
  transitions: [
    { id: "start", name: "Empezar", from: ["status-new"], to: "status-doing" },
    {
      id: "review",
      name: "Pedir revisión",
      from: ["status-doing"],
      to: "status-review",
      people: ["assignee"],
      require: { fields: ["fields.cause"], comment: true, evidence: 1 },
    },
    {
      id: "accept",
      name: "Aceptar",
      from: ["status-review"],
      to: "status-done",
      approval: { votes: 1, roles: ["calidad"], people: [] },
    },
    { id: "back", name: "Devolver", from: ["status-review", "status-done"], to: "status-doing" },
  ],
  readOnly: { "status-review": ["title", "fields.cause"] },
};
let flows = 0;
/** A flow of its own for the errors, published, and the type on it for the projects made after. */
async function withFlow(definition: unknown): Promise<string> {
  const { id, stamp } = ok(
    await setup.flowSave!({ as: "root", data: { name: `Flujo ${(flows += 1)}`, definition } }),
  );
  await sql`update work_type set flow_id = ${id as string} where id = 'bug'`;
  ok(await setup.flowPublish!({ as: "root", data: { id, stamp } }));
  return id;
}

test("only who configures touches what is common, and who is not in a project gets nothing", async () => {
  const projectId = await project();
  const inputs: Record<string, Record<string, unknown>> = {
    workTypeSave: {
      name: "x",
      icon: "task",
      color: "blue",
      planning: "work",
      issue: false,
      flowId: "simple",
    },
    workFieldSave: { name: "x", type: "text", options: {} },
    workFormSave: { typeId: "task", projectId: null, rows: [] },
    flowSave: { name: "x", definition: APPROVED },
    flowReview: { id: "simple", definition: APPROVED },
    flowDrop: { id: "simple" },
    flowPublish: { id: "simple", stamp: 1 },
    flowBehind: {},
  };
  for (const [name, data] of Object.entries(inputs))
    assert.equal((await setup[name]!({ as: "ana", data })).code, "forbidden", name);
  const inside: Record<string, Record<string, unknown>> = {
    workSetup: { projectId },
    workFormSave: { typeId: "task", projectId, rows: [] },
    projectTypeUse: { projectId, typeId: "task", on: false },
    flowBehind: { projectId },
    flowMove: { projectId, typeId: "task", flowId: "simple", number: 1 },
    versionsList: { projectId },
    versionSave: { projectId, name: "1.0", state: "open", dueDate: null },
    versionRemove: { projectId, id: "x" },
  };
  for (const [name, data] of Object.entries(inside)) {
    assert.equal((await setup[name]!({ as: "dani", data })).code, "missing", name);
    if (name !== "workSetup" && name !== "versionsList")
      assert.equal((await setup[name]!({ as: "blas", data })).code, "forbidden", name);
  }
  const doors = [
    ...readFileSync("src/server/work-setup.functions.ts", "utf8").matchAll(
      /export const (\w+) = createServerFn/g,
    ),
  ].map((found) => found[1]!);
  assert.deepEqual(
    [...new Set([...Object.keys(inputs), ...Object.keys(inside)])].sort(),
    doors.sort(),
  );
});

test("custom fields: kept, checked with the form, and an error where it is", async () => {
  const projectId = await project();
  const { id: amount } = ok(
    await setup.workFieldSave!({
      as: "root",
      data: { name: "Coste", type: "decimal", options: { min: 0 } },
    }),
  );
  const { id: tester } = ok(
    await setup.workFieldSave!({
      as: "root",
      data: { name: "Probado por", type: "user", options: {} },
    }),
  );
  const form = (as: string, rows: unknown[]) =>
    setup.workFormSave!({ as, data: { typeId: "request", projectId, rows } });
  ok(await form("ana", [{ fieldId: amount, required: true }, { fieldId: tester }]));

  const lacks = await fn.packageCreate!({
    as: "blas",
    data: { projectId, typeId: "request", title: "x" },
  });
  assert.deepEqual([lacks.ok, lacks.fields[0].field], [false, `fields.${amount}`]);
  const make1 = (fields: unknown) => make("blas", projectId, { typeId: "request", fields });
  const { id, ref } = await make1({ [amount]: 12.5, [tester]: "eva" });
  let one = await seen("carla", ref);
  assert.deepEqual([one.fields[amount], one.links.eva, one.form.length], [12.5, "eva", 2]);

  const wrong = async (fields: unknown) => {
    const answer = await change("blas", id, 1, { fields });
    assert.equal(answer.ok, false, JSON.stringify(fields));
    return answer.fields[0].field;
  };
  assert.equal(await wrong({ [amount]: -1 }), `fields.${amount}`);
  assert.equal(await wrong({ [amount]: null }), `fields.${amount}`);
  assert.equal(await wrong({ steps: "not in this form" }), "fields.steps");
  // Dani is not in the project: naming them would say nothing to anybody.
  assert.equal(await wrong({ [tester]: "dani" }), `fields.${tester}`);

  // Two at once on different fields: both stand.
  ok(await change("blas", id, 1, { fields: { [amount]: 20 } }));
  ok(await change("ana", id, 1, { fields: { [tester]: "blas" } }));
  const clash = await change("eva", id, 1, { fields: { [amount]: 30 } });
  assert.deepEqual([clash.code, clash.fields[0].field], ["conflict", `fields.${amount}`]);
  one = await seen("blas", ref);
  assert.deepEqual([one.fields[amount], one.fields[tester], one.version], [20, "blas", 3]);

  const { changes } = ok(await fn.packageChanges!({ as: "carla", data: { id } }));
  assert.deepEqual(changes[0].changes, [
    { field: `fields.${tester}`, label: "Probado por", from: ["eva"], to: ["blas"] },
  ]);
  // A field in use keeps its type, and the project cannot loosen what the type demands.
  const retyped = await setup.workFieldSave!({
    as: "root",
    data: { id: amount, name: "Coste", type: "text", options: {} },
  });
  assert.equal(retyped.ok, false);
});

test("a project made from another takes its forms and fields, not its people", async () => {
  const from = await project({ template: true });
  ok(
    await setup.workFormSave!({
      as: "ana",
      data: { typeId: "task", projectId: from, rows: [{ fieldId: "component", required: true }] },
    }),
  );
  await make("ana", from, { typeId: "task", title: "Modelo", fields: { component: "api" } });
  await make("ana", from, { title: "Secreto", reserved: true });
  const id = await project({ templateId: from });
  const { packages } = ok(await fn.packagesList!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual(
    packages.map((one: { title: string }) => one.title),
    ["Modelo"],
  );
  const one = await seen("ana", packages[0].ref);
  assert.deepEqual([one.fields, one.form[0].required], [{ component: "api" }, true]);
});

test("only quality approves, at every door", async () => {
  await withFlow(APPROVED);
  const projectId = await project();
  const { id, ref } = await make("blas", projectId, { assigneeId: "blas" });
  ok(await step("blas", id, "start"));

  // What the step asks for is told all at once, and who may not take it is not offered it.
  const lacks = await step("blas", id, "review");
  assert.deepEqual(
    lacks.fields.map((one: { field: string }) => one.field),
    ["fields.cause", "comment", "evidence"],
  );
  assert.equal((await step("eva", id, "review", { comment: "x" })).code, "forbidden");
  assert.deepEqual((await seen("eva", ref)).steps, []);

  const proof = await files.keepWorkFile(sql as never, { id: "blas", name: "Blas" } as never, {
    packageId: id,
    key: "work/blas/1",
    name: "log.txt",
    mime: "text/plain",
    size: 9,
    evidence: true,
  });
  // Written with the step, though the state it goes to protects it.
  ok(
    await step("blas", id, "review", {
      comment: "Listo",
      patch: { fields: { cause: "Una carrera" } },
    }),
  );
  assert.equal((await change("blas", id, 99, { title: "Otro" })).code, "forbidden");
  assert.equal((await change("ana", id, 99, { fields: { cause: "x" } })).code, "forbidden");

  const asked = ok(await step("blas", id, "accept"));
  assert.equal(asked.waiting, true);
  let one = await seen("blas", ref);
  assert.deepEqual([one.status.id, one.steps, one.approval.mayVote], ["status-review", [], false]);
  // Neither who runs the project nor who asked for it; the system's administrator may.
  const approvalId = one.approval.id;
  const vote = (as: string, approves = true, note = "") =>
    fn.packageVote!({ as, data: { id, approvalId, approves, note } });
  for (const who of ["ana", "blas", "eva", "carla"])
    assert.equal((await vote(who)).code, "forbidden", who);
  assert.equal((await seen("root", ref)).approval.mayVote, true);
  assert.equal((await step("ana", id, "back")).code, "conflict");
  assert.deepEqual(
    (await sql<{ user_id: string }>`select user_id from notice where kind = 'work-approval'`).map(
      (row) => row.user_id,
    ),
    ["quim"],
  );

  // Something changes meanwhile: it has to be asked again.
  ok(await fn.packageFileRemove!({ as: "blas", data: { id, partId: proof.file.id } }));
  assert.equal((await vote("quim")).code, "conflict");
  assert.equal((await seen("quim", ref)).approval, null);
  ok(await step("blas", id, "accept"));
  one = await seen("quim", ref);
  assert.equal(one.approval.mayVote, true);
  const second = one.approval.id;
  const answer = (approves: boolean, note = "") =>
    fn.packageVote!({ as: "quim", data: { id, approvalId: second, approves, note } });
  assert.equal((await answer(false)).ok, false, "a rejection says why");
  assert.equal(ok(await answer(false, "Falta probarlo")).ended, "rejected");
  assert.equal((await seen("blas", ref)).status.id, "status-review");

  ok(await step("blas", id, "accept"));
  const third = (await seen("quim", ref)).approval.id;
  ok(await fn.packageVote!({ as: "quim", data: { id, approvalId: third, approves: true } }));
  one = await seen("carla", ref);
  assert.deepEqual(
    [one.status.id, one.approval, one.closedAt === null],
    ["status-done", null, false],
  );
  const { changes } = ok(await fn.packageChanges!({ as: "carla", data: { id } }));
  assert.deepEqual(
    changes.slice(0, 2).map((entry: { kind: string }) => entry.kind),
    ["moved-state", "approval-yes"],
  );
});

test("whoever approves has to be able to open what is given as proof", async () => {
  const projectId = await project();
  const { id, ref } = await make("blas", projectId, { assigneeId: "blas" });
  ok(await step("blas", id, "start"));
  await sql`insert into vault_state (user_id, revision) values ('blas', 1) on conflict do nothing`;
  await sql`insert into vault_doc (id, user_id, title, content, kind, created_at, updated_at, rev)
    values ('proof', 'blas', 'Informe privado', 'uno', 'markdown', 1, 1, 1)`;
  ok(
    await fn.packageDocument!({
      as: "blas",
      data: { id, pick: { kind: "document", id: "proof", shareId: null }, purpose: "evidence" },
    }),
  );
  ok(await step("blas", id, "review", { comment: "x", patch: { fields: { cause: "y" } } }));
  ok(await step("blas", id, "accept"));
  const { approval, documents } = await seen("quim", ref);
  assert.equal(documents[0].view, null);
  const vote = () =>
    fn.packageVote!({ as: "quim", data: { id, approvalId: approval.id, approves: true } });
  assert.equal((await vote()).code, "forbidden");
  // And it says so when it is no longer what was given.
  assert.equal((await seen("blas", ref)).documents[0].changed, false);
  await sql`update vault_doc set content = 'dos' where id = 'proof'`;
  assert.equal((await seen("blas", ref)).documents[0].changed, true);
  // Now quality can open it, but it is not what was given.
  await sql`insert into share_item (id, owner_id, kind, target_id, title, visibility)
    values ('s1', 'blas', 'document', 'proof', 'Informe', 'shared')`;
  await sql`insert into share_grant (share_id, user_id) values ('s1', 'quim')`;
  assert.notEqual((await seen("quim", ref)).documents[0].view, null);
  assert.equal((await vote()).code, "conflict");
  // Whoever asked for it leaves: what they asked for cannot be done in their name.
  ok(await fn.packageDocumentRemove!({ as: "blas", data: { id, partId: documents[0].id } }));
  ok(await step("blas", id, "accept"));
  const again = (await seen("quim", ref)).approval.id;
  await sql`delete from project_member where project_id = ${projectId} and user_id = 'blas'`;
  const late = await fn.packageVote!({
    as: "quim",
    data: { id, approvalId: again, approves: true },
  });
  assert.deepEqual([late.ok, late.ended], [true, "void"]);
  const left = await seen("quim", ref);
  assert.deepEqual([left.status.id, left.approval], ["status-review", null]);
});

test("no way around a flow: another part, another type, another project or giving the work away", async () => {
  await withFlow({
    ...APPROVED,
    transitions: APPROVED.transitions.map((item) =>
      item.id === "accept"
        ? {
            ...item,
            notBy: ["assignee"],
            approval: { votes: 1, roles: ["calidad"], people: ["approver"] },
          }
        : { ...item, require: {} },
    ),
  });
  const projectId = await project();
  const { id, ref } = await make("blas", projectId, { assigneeId: "quim" });
  ok(await step("blas", id, "start"));
  ok(await change("quim", id, 99, { fields: { cause: "y" } }));
  ok(await step("quim", id, "review"));

  const part = (as: string, userId: string, role: string) =>
    fn.packagePerson!({ as, data: { id, userId, role, on: true } });
  assert.equal((await part("eva", "eva", "approver")).code, "forbidden");
  ok(await part("eva", "eva", "collaborator"));
  // Another type or project with looser rules, once it is on its way.
  assert.equal((await change("eva", id, 99, { typeId: "task" })).code, "forbidden");
  const loose = await project();
  await sql`update project_type set flow_id = 'simple' where project_id = ${loose}`;
  const away = await fn.packageMove!({ as: "eva", data: { id, projectId: loose } });
  assert.equal(away.code, "forbidden");
  // While it is at the start, nothing has been skipped.
  const fresh = await make("eva", projectId);
  ok(await change("eva", fresh.id, 1, { typeId: "task" }));

  // Quim did the work: given to another, it is still his.
  ok(await change("quim", id, 99, { assigneeId: "blas" }));
  ok(await step("eva", id, "accept"));
  const { approval } = await seen("quim", ref);
  assert.equal(approval.mayVote, false);
  const vote = (as: string) =>
    fn.packageVote!({ as, data: { id, approvalId: approval.id, approves: true } });
  assert.equal((await vote("quim")).code, "forbidden");
  ok(await fn.packageWithdraw!({ as: "ana", data: { id, partId: approval.id } }));
  ok(await part("ana", "carla", "approver"));
  await sql`update work_type set flow_id = 'simple' where id = 'bug'`;
});

test("a state that protects the result can be opened again", async () => {
  await withFlow({
    ...APPROVED,
    transitions: [
      { id: "end", name: "Cerrar", from: ["status-new", "status-doing"], to: "status-done" },
      { id: "again", name: "Reabrir", from: ["status-done"], to: "status-doing" },
    ],
    statuses: ["status-new", "status-doing", "status-done"],
    readOnly: { "status-done": ["resolution_id"] },
  });
  const { id, ref } = await make("blas", await project());
  ok(await step("blas", id, "end", { patch: { resolutionId: "resolution-done" } }));
  assert.equal((await change("blas", id, 99, { resolutionId: null })).code, "forbidden");
  ok(await step("blas", id, "again"));
  assert.equal((await seen("blas", ref)).resolutionId, null);
  await sql`update work_type set flow_id = 'simple' where id = 'bug'`;
});

test("a flow changes with packages in it, and none is left in a state that is not there", async () => {
  const flowId = await withFlow(APPROVED);
  const projectId = await project();
  const a = await make("blas", projectId, { assigneeId: "blas" });
  const b = await make("blas", projectId, { assigneeId: "blas" });
  for (const one of [a, b]) ok(await step("blas", one.id, "start"));

  // What cannot work is not published, and it says where.
  const broken = { ...APPROVED, transitions: APPROVED.transitions.slice(0, 2) };
  let draft = ok(
    await setup.flowSave!({ as: "root", data: { id: flowId, name: "F", definition: broken } }),
  );
  const refused = await setup.flowPublish!({
    as: "root",
    data: { id: flowId, stamp: draft.stamp },
  });
  assert.equal(refused.ok, false);
  assert.ok(refused.fields.some((one: { field: string }) => one.field.startsWith("status:")));
  // Nor is a draft written over what another wrote since.
  const stale = await setup.flowSave!({
    as: "root",
    data: { id: flowId, name: "F", definition: broken, stamp: null },
  });
  assert.equal(stale.code, "conflict");

  const next = {
    start: "status-new",
    statuses: ["status-new", "status-review", "status-done"],
    transitions: [
      { id: "go", name: "Revisar", from: ["status-new"], to: "status-review" },
      { id: "end", name: "Acabar", from: ["status-review"], to: "status-done" },
      { id: "back", name: "Reabrir", from: ["status-done"], to: "status-review" },
    ],
  };
  draft = ok(
    await setup.flowSave!({
      as: "root",
      data: { id: flowId, name: "F", definition: next, stamp: draft.stamp },
    }),
  );
  const { number } = ok(
    await setup.flowPublish!({ as: "root", data: { id: flowId, stamp: draft.stamp } }),
  );
  assert.equal(number, 2);
  const [told] = await sql<{ detail: string }>`
    select detail from audit_event where detail like 'Publica la versión 2%' order by at desc limit 1
  `;
  assert.match(told!.detail, /estados que se quitan: En curso/);
  // The project stays where it was until somebody takes it.
  assert.equal((await seen("blas", a.ref)).status.id, "status-doing");

  const { uses } = ok(await setup.flowBehind!({ as: "ana", data: { projectId } }));
  assert.deepEqual(uses[0].lost, [{ status: "status-doing", count: 2 }]);
  const move = (map: Record<string, string>) =>
    setup.flowMove!({ as: "ana", data: { projectId, typeId: "bug", flowId, number, map } });
  assert.equal((await move({})).ok, false);
  assert.equal((await move({ "status-doing": "status-cancelled" })).ok, false);
  assert.equal((await move({ "status-doing": "status-done" })).ok, false, "nor closed by the way");
  assert.equal(ok(await move({ "status-doing": "status-review" })).moved, 2);
  const one = await seen("blas", a.ref);
  assert.deepEqual(
    [one.status.id, one.steps.map((s: { id: string }) => s.id)],
    ["status-review", ["end"]],
  );
  const lost = await sql`
    select 1 from work_package w join project_type u on u.project_id = w.project_id and u.type_id = w.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where not f.definition -> 'statuses' @> to_jsonb(w.status_id)
  `;
  assert.equal(lost.length, 0);
  // A state in a flow in use is not put away, nor made to mean another thing.
  const choice = { id: "status-review", kind: "status", name: "En revisión", color: "violet" };
  for (const more of [{ category: "active", archived: true }, { category: "done" }])
    assert.equal(
      (await projects.projectChoiceSave!({ as: "root", data: { ...choice, ...more } })).ok,
      false,
    );
  await sql`update work_type set flow_id = 'simple' where id = 'bug'`;
});

test("a reserved package is not there for who is not of it", async () => {
  const projectId = await project();
  const open = await make("blas", projectId, { title: "Abierto" });
  const hid = await make("blas", projectId, { title: "Vulnerabilidad", reserved: true });
  ok(
    await fn.packageRelate!({
      as: "blas",
      data: { id: open.id, kind: "relates", back: false, otherId: hid.id },
    }),
  );
  const kept = await files.keepWorkFile(sql as never, { id: "blas", name: "Blas" } as never, {
    packageId: hid.id,
    key: "work/blas/2",
    name: "poc.png",
    mime: "image/png",
    size: 5,
    evidence: false,
  });
  for (const who of ["eva", "carla"]) {
    assert.equal((await read(who, hid.ref)).code, "missing");
    const { packages } = ok(await fn.packagesList!({ as: who, data: { projectId, show: "all" } }));
    assert.deepEqual(
      packages.map((one: { ref: string }) => one.ref),
      [open.ref],
    );
    assert.deepEqual(
      ok(await fn.packagesFind!({ as: who, data: { query: hid.ref } })).packages,
      [],
    );
    assert.deepEqual((await seen(who, open.ref)).relations, []);
    assert.equal((await fn.packageChanges!({ as: who, data: { id: hid.id } })).code, "missing");
    assert.doesNotMatch(
      JSON.stringify(await fn.packageChanges!({ as: who, data: { id: open.id } })),
      /Vulnerabilidad/,
    );
    assert.equal(await files.fileToOpen(sql as never, who, kept.file.id), null);
  }
  // At the doors that write, the same.
  assert.equal((await change("eva", hid.id, 1, { title: "x" })).code, "missing");
  assert.equal(
    (await fn.packageComment!({ as: "eva", data: { id: hid.id, body: "x" } })).code,
    "missing",
  );
  const watch = { id: hid.id, userId: "eva", role: "watcher", on: true };
  assert.equal((await fn.packagePerson!({ as: "eva", data: watch })).code, "missing");
  // Put to watch by somebody else, it opens nothing either.
  ok(await fn.packagePerson!({ as: "blas", data: watch }));
  assert.equal((await read("eva", hid.ref)).code, "missing");
  // Who runs the project, and who is given a part in it, do.
  assert.equal((await read("ana", hid.ref)).ok, true);
  ok(await fn.packagePerson!({ as: "blas", data: { ...watch, role: "reviewer" } }));
  assert.equal((await seen("eva", hid.ref)).may.reserve, false);
  assert.equal((await change("eva", hid.id, 99, { reserved: false })).code, "forbidden");
  assert.ok(await files.fileToOpen(sql as never, "eva", kept.file.id));
  // The bell does not say what it is called.
  ok(await fn.packageComment!({ as: "blas", data: { id: hid.id, body: "Mira" } }));
  const [bell] = await sql<{ title: string }>`
    select title from notice where user_id = 'eva' and kind = 'comment' order by created_at desc limit 1
  `;
  assert.equal(bell!.title, hid.ref);
  ok(await change("blas", hid.id, 99, { reserved: false }));
  assert.equal((await read("carla", hid.ref)).ok, true);
});

test("the tracker: what waits to be looked at, versions, and a duplicate in one step", async () => {
  const projectId = await project();
  await make("blas", projectId, { typeId: "task", title: "No es del tracker" });
  const first = await make("blas", projectId, { title: "Primero" });
  const second = await make("blas", projectId, { title: "Segundo" });
  await make("blas", projectId, {
    title: "Atendido",
    assigneeId: "eva",
    priorityId: "priority-high",
  });
  const titles = async (only: string) =>
    ok(await fn.packagesList!({ as: "carla", data: { projectId, only } })).packages.map(
      (one: { title: string }) => one.title,
    );
  assert.deepEqual(await titles("issues"), ["Primero", "Segundo", "Atendido"]);
  assert.deepEqual(await titles("triage"), ["Primero", "Segundo"]);

  const version = async (name: string, more = {}) =>
    ok(
      await setup.versionSave!({
        as: "ana",
        data: { projectId, name, state: "open", dueDate: null, ...more },
      }),
    ).id;
  const v1 = await version("1.0");
  const old = await version("0.9", { state: "closed" });
  assert.equal(
    (
      await setup.versionSave!({
        as: "ana",
        data: { projectId, name: "1.0", state: "open", dueDate: null },
      })
    ).ok,
    false,
  );
  assert.equal((await change("blas", first.id, 1, { targetVersionId: old })).ok, false);
  ok(await change("blas", first.id, 1, { targetVersionId: v1 }));
  const { versions } = ok(await setup.versionsList!({ as: "carla", data: { projectId } }));
  assert.deepEqual([versions[0].name, versions[0].packages, versions[0].closed], ["1.0", 1, 0]);
  assert.equal((await setup.versionRemove!({ as: "ana", data: { projectId, id: v1 } })).ok, false);
  ok(await setup.versionRemove!({ as: "ana", data: { projectId, id: old } }));

  // Both or none: with a step it cannot take, the relation is not left either.
  const twin = (transition: string) =>
    fn.packageDuplicate!({
      as: "blas",
      data: { id: second.id, otherId: first.id, transition, version: 1 },
    });
  assert.equal((await twin("nothing")).ok, false);
  assert.deepEqual((await seen("blas", second.ref)).relations, []);
  ok(await twin("cancel"));
  const one = await seen("blas", second.ref);
  assert.deepEqual(
    [one.resolutionId, one.relations[0].kind, one.relations[0].back, one.closedAt !== null],
    ["resolution-duplicate", "duplicates", false, true],
  );
});

test("a type is given to all, and leaves a project only when it has none", async () => {
  const projectId = await project();
  const { id: typeId } = ok(
    await setup.workTypeSave!({
      as: "root",
      data: {
        name: "Ensayo",
        icon: "task",
        color: "green",
        planning: "work",
        issue: false,
        flowId: "simple",
        everywhere: true,
      },
    }),
  );
  const { id } = await make("blas", projectId, { typeId });
  const off = () => setup.projectTypeUse!({ as: "ana", data: { projectId, typeId, on: false } });
  assert.equal((await off()).ok, false);
  ok(await change("blas", id, 1, { typeId: "task" }));
  ok(await off());
  assert.equal(
    (await fn.packageCreate!({ as: "blas", data: { projectId, typeId, title: "x" } })).ok,
    false,
  );
});

test("the files of a package go with it, and nothing else of the person does", async () => {
  const projectId = await project();
  const { id } = await make("blas", projectId);
  const put = (key: string) =>
    files.keepWorkFile(sql as never, { id: "blas", name: "Blas" } as never, {
      packageId: id,
      key,
      name: "a.png",
      mime: "image/png",
      size: 5,
      evidence: false,
    });
  const first = await put("work/blas/a");
  // Finished twice, because the first answer was lost.
  assert.equal((await put("work/blas/a")).file.id, first.file.id);
  const { file } = await put("work/blas/b");
  assert.equal(await keys.mayUploadWork(sql as never, "blas", "work/blas/a"), false);
  assert.equal(await keys.mayUploadWork(sql as never, "eva", "work/blas/c"), false);
  assert.equal(await keys.mayUploadWork(sql as never, "blas", "work/blas/../eva/c"), false);
  assert.equal(
    (await fn.packageFileRemove!({ as: "eva", data: { id, partId: file.id } })).code,
    "forbidden",
  );
  const gone: string[] = [];
  const erase = async (_: unknown, key: string) => void gone.push(key);
  await sweeps.sweepWorkFiles(sql as never, erase);
  assert.deepEqual(gone, []);
  ok(await fn.packageTrash!({ as: "blas", data: { id } }));
  assert.equal(await files.fileToOpen(sql as never, "carla", file.id), null);
  ok(await fn.packagePurge!({ as: "ana", data: { id } }));
  await sweeps.sweepWorkFiles(sql as never, erase);
  assert.deepEqual(gone.sort(), ["work/blas/a", "work/blas/b"]);
});
