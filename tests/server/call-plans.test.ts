import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PlannedCall } from "../../src/domain/call-plans.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Video calls for a day and an hour: who sees them, who is told and who enters. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Plans = typeof import("../../src/server/call-plans.ts");
let plans: Plans;
let notices: typeof import("../../src/server/notices.ts");
let calls: typeof import("../../src/server/calls.ts");
let projects: Functions;
let packages: Functions;
let projectId = "";
let shown = "";
let reserved = "";

const HOUR = 3_600_000;
const soon = Date.now() + 2 * HOUR;
const asks = (id: string) => ({ id, projects: id !== "eva" });
const actor = (id: string) => ({ id, name: id });
const input = (more: Record<string, unknown> = {}) => ({
  name: "Revisión",
  description: "Lo de **siempre**",
  start: soon,
  end: soon + HOUR,
  alert: 10,
  projectId: null as string | null,
  people: ["blas"] as string[],
  packages: [] as string[],
  ...more,
});
const make = async (more: Record<string, unknown> = {}, who = "ana") =>
  plans.createPlan(sql, actor(who), asks(who), input(more));
const read = (who: string, id: string) => plans.readPlan(sql, asks(who), id);
const names = async (who: string, asked: Parameters<Plans["readPlans"]>[2]) =>
  (await plans.readPlans(sql, asks(who), asked)).map((one: PlannedCall) => one.id);
const told = async (who: string) =>
  (
    await sql<{ kind: string }>`
      select kind from notice where user_id = ${who} and kind like 'call-%' order by created_at, id
    `
  ).map((row) => row.kind);

before(async () => {
  plans = (await loadFunctions("call-plans.ts")) as never;
  notices = (await loadFunctions("notices.ts")) as never;
  calls = (await loadFunctions("calls.ts")) as never;
  projects = await loadFunctions("projects.functions.ts");
  packages = await loadFunctions("packages.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe'), ('nadie', 'Nadie')`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('jefe', 'projects.use'), ('jefe', 'projects.create'), ('jefe', 'calls.use')`;
  for (const id of ["ana", "blas", "carla", "dani", "eva"]) await person(id, "jefe");
  await person("sin", "nadie");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  const made = await projects.projectCreate!({
    as: "ana",
    data: {
      name: "Obra",
      code: "OBR",
      kind: "project",
      orgId: "o1",
      parentId: null,
      templateId: null,
    },
  });
  projectId = made.id;
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["carla", "lectura"],
  ])
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id: projectId, kind: "user", subjectId, roleId },
    });
  const pack = async (title: string) =>
    (await packages.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title } })).id;
  shown = await pack("Cimientos");
  reserved = await pack("Reservado");
  await sql`update work_package set reserved = true where id = ${reserved}`;
});
after(closeDatabase);

test("those invited are told once, and who may not use the calls is left out and said", async () => {
  const { id, left } = await make({ people: ["blas", "sin", "ana", "blas"] });
  assert.deepEqual(left, ["sin"]);
  const plan = await read("blas", id);
  assert.deepEqual([plan.me, plan.people.map((one) => one.id)], ["none", ["blas"]]);
  assert.deepEqual(
    [await told("blas"), await told("ana"), await told("sin")],
    [["call-planned"], [], []],
  );
  assert.equal((await notices.listNotices(sql, "blas"))[0]!.when, soon);
  await assert.rejects(read("dani", id), /ya no está agendada/);
  await assert.rejects(plans.answerPlan(sql, "dani", id, "yes"), /ya no está agendada/);
  await plans.answerPlan(sql, "blas", id, "yes");
  assert.equal((await read("ana", id)).people[0]!.answer, "yes");
});

test("in a project its people see it, and of its work only what each may see", async () => {
  const { id } = await make({ projectId, packages: [shown, reserved] });
  const refs = async (who: string) => (await read(who, id)).packages.map((one) => one.title);
  assert.deepEqual(await refs("ana"), ["Cimientos", "Reservado"]);
  assert.deepEqual(await refs("blas"), ["Cimientos"]);
  assert.equal((await read("carla", id)).me, null);
  assert.ok((await names("carla", { projectId })).includes(id));
  assert.ok((await names("carla", { packageId: shown })).includes(id));
  assert.deepEqual(await names("carla", { packageId: reserved }), []);
  assert.deepEqual(await names("dani", { projectId }), []);
  // In one's own list and calendar, only what is for them.
  assert.ok(!(await names("carla", {})).includes(id));
  await assert.rejects(plans.openPlan(sql, actor("carla"), id), /no es para ti/);
  // Who has no projects is invited all the same, and nothing of them is said.
  const { id: other } = await make({ projectId, packages: [shown], people: ["eva"] });
  const forEva = await read("eva", other);
  assert.deepEqual([forEva.project, forEva.packages], [null, []]);
  assert.deepEqual(await names("eva", { projectId }), []);
  assert.deepEqual(await names("eva", { packageId: shown }), []);
  // Who only reads the project plans nothing in it, nor who is not in it.
  await assert.rejects(make({ projectId }, "carla"), /no puedes agendar/);
  await assert.rejects(make({ projectId }, "dani"), /no existe/);
});

test("only who planned it changes it, and what changes is told to whom it is for", async () => {
  const { id } = await make({ projectId, people: ["blas", "dani"], packages: [shown] });
  await sql`delete from notice`;
  await plans.answerPlan(sql, "blas", id, "yes");
  const save = (who: string, version: number, more: Record<string, unknown>) =>
    plans.changePlan(sql, actor(who), asks(who), id, version, input({ projectId, ...more }));
  await assert.rejects(save("blas", 1, {}), /Solo quien agendó/);
  await save("ana", 1, { people: ["blas", "carla"], packages: [shown], description: "Otra" });
  assert.deepEqual(
    [await told("blas"), await told("carla"), await told("dani")],
    [[], ["call-planned"], ["call-out"]],
  );
  assert.equal((await read("ana", id)).people.find((one) => one.id === "blas")!.answer, "yes");
  await assert.rejects(save("ana", 1, {}), /cambió mientras/);
  await save("ana", 2, { people: ["blas", "carla"], start: soon + HOUR, end: soon + 2 * HOUR });
  assert.deepEqual(await told("blas"), ["call-moved"]);
  assert.equal((await read("ana", id)).people.find((one) => one.id === "blas")!.answer, "none");
  await assert.rejects(plans.cancelPlan(sql, actor("blas"), asks("blas"), id), /Solo quien/);
  await plans.cancelPlan(sql, actor("ana"), asks("ana"), id);
  assert.deepEqual(await told("blas"), ["call-moved", "call-off"]);
  assert.ok(!(await names("ana", {})).includes(id));
  assert.equal((await read("blas", id)).cancelled, true);
  await assert.rejects(plans.openPlan(sql, actor("ana"), id), /ya no está agendada/);
});

test("the hour is checked, and one that is over is not planned", async () => {
  await assert.rejects(make({ name: "  " }), /nombre/);
  await assert.rejects(make({ start: 1000, end: 2000 }), /ya pasó/);
  await assert.rejects(make({ end: soon }), /termina después/);
  await assert.rejects(make({ end: soon + 25 * HOUR }), /un día como mucho/);
});

test("at its hour they enter without ringing nor knocking, all in the same one", async () => {
  const { id } = await make({ people: ["blas", "carla"] });
  await assert.rejects(plans.openPlan(sql, actor("blas"), id), /quince minutos/);
  const now = Date.now();
  await sql`update call_plan set start_at = ${now + 60_000}, end_at = ${now + HOUR} where id = ${id}`;
  const { callId } = await plans.openPlan(sql, actor("blas"), id);
  assert.equal((await plans.openPlan(sql, actor("ana"), id)).callId, callId);
  const listed = (await calls.listCalls(sql, "carla")).find((one) => one.id === callId);
  assert.equal(listed!.ringing, null);
  const media = { open: async () => undefined };
  assert.deepEqual(await calls.enterCall(sql, actor("carla"), callId, media), { in: true });
  assert.equal((await calls.enterCall(sql, actor("dani"), callId, media)).in, false);
  const [host] = await sql<{ user_id: string }>`
    select user_id from call_person where call_id = ${callId} and role = 'host'
  `;
  assert.equal(host!.user_id, "ana");
  // Put out, they do not come back by planning's door.
  await sql`update call_person set state = 'removed' where call_id = ${callId} and user_id = 'blas'`;
  await plans.openPlan(sql, actor("blas"), id);
  assert.equal((await calls.enterCall(sql, actor("blas"), callId, media)).in, false);
  // Over and entered again within its hours, it is another room.
  await sql`update call_room set ended_at = ${now} where id = ${callId}`;
  assert.notEqual((await plans.openPlan(sql, actor("ana"), id)).callId, callId);
});

test("they are told before it begins, once, but not who said no", async () => {
  await sql`delete from call_plan`;
  await sql`delete from notice`;
  const { id } = await make({ people: ["blas", "carla"] });
  await make({ alert: null });
  await plans.answerPlan(sql, "carla", id, "no");
  await sql`delete from notice`;
  await plans.tellSoon(sql, soon - 11 * 60_000);
  assert.deepEqual(await told("ana"), []);
  await plans.tellSoon(sql, soon - 10 * 60_000);
  await plans.tellSoon(sql, soon - 9 * 60_000);
  assert.deepEqual(
    [await told("ana"), await told("blas"), await told("carla")],
    [["call-soon"], ["call-soon"], []],
  );
});

test("in the calendar while it is wanted", async () => {
  const at = (who: string) => plans.plansInCalendar(sql, asks(who), soon - HOUR, soon + HOUR);
  assert.equal((await at("blas")).calls.length, 2);
  assert.equal((await at("dani")).calls.length, 0);
  assert.equal(
    (await plans.plansInCalendar(sql, asks("blas"), soon + HOUR, soon + 2 * HOUR)).calls.length,
    0,
  );
  await plans.showPlans(sql, "blas", false);
  assert.deepEqual(await at("blas"), { shown: false, calls: [] });
});
