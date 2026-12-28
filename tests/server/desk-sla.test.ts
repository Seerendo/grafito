import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { count, type Step } from "../../src/domain/desk/clock.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What a queue promises: its clocks, what stops them and what is told when their time is over. */

process.env.GRAFITO_ENCRYPTION_KEY = "only-for-this-test-of-the-service-desk";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let desk: any;
let clock: any;
let rules: any;
let project = "";
let queueId = "";
const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};

before(async () => {
  const projects = await loadFunctions("projects.functions.ts");
  desk = await loadFunctions("desk.functions.ts");
  clock = await loadFunctions("desk/clock.ts");
  rules = await loadFunctions("rules.functions.ts");
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  for (const who of ["ana", "blas"]) await person(who, "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice();
  project = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Soporte",
        code: "SLA",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  ).id;
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id: project, kind: "user", subjectId: "blas", roleId: "integrante" },
    }),
  );
  queueId = ok(
    await desk.deskQueueSave({
      as: "ana",
      data: {
        projectId: project,
        name: "Mesa",
        typeId: "incident",
        teamId: null,
        mailAccountId: null,
        authserv: "",
        portal: false,
        slug: "",
        intro: "",
        portalFields: [],
      },
    }),
  ).id;
});
after(closeDatabase);

const promise = (promises: object[], pauses: string[] = [], as = "ana") =>
  desk.deskSlaSave({ as, data: { queueId, pauses, promises } });
const all = (first: number | null, solve: number | null) => [{ priorityId: null, first, solve }];
async function ticket(): Promise<string> {
  const { ref } = ok(
    await desk.deskTicketOpen({
      as: "ana",
      data: { queueId, email: "a@b.test", name: "A", title: "Uno", description: "" },
    }),
  );
  const [row] =
    await sql<any>`select id from work_package where number = ${Number(ref.split("-")[1])}`;
  return row.id;
}
/** As if it had been opened, and all that came after, so long ago. */
const age = async (id: string, ms: number) => {
  await sql`update desk_state set at = at - ${ms}::bigint where package_id = ${id}`;
  await sql`update desk_clock set look_at = 0 where package_id = ${id} and not ended`;
};
let turn = 0;
const look = async () => {
  await sql`delete from app_setting where key = 'job:desk-clocks'`;
  turn += 1;
  await clock.tendClocks(sql, Date.now() + turn);
};
const clocks = async (id: string) =>
  ok(await desk.deskTicket({ as: "blas", data: { packageId: id } })).ticket.clocks;
const told = async (id: string) =>
  (
    await sql<any>`select kind from work_change where package_id = ${id} and kind like 'sla-%'
      order by id`
  ).map((row: any) => row.kind);

test("only the hours of the calendar, and not while it waits, count", () => {
  const nine = [[540, 1020]] as any;
  const calendar = {
    id: "c",
    name: "C",
    timeZone: "UTC",
    week: [nine, nine, nine, nine, nine, [], []],
    exceptions: [],
  } as any;
  const hours = { calendars: [calendar], zone: "UTC" };
  const at = (day: number, hour: number) => Date.UTC(2027, 0, day, hour);
  // Friday 8 January 2027 at 16:00, one hour before the end of the week.
  const steps: Step[] = [{ at: at(8, 16), statusId: "new", closed: false }];
  const ask = (more: object) =>
    count(hours, steps, new Set(["wait"]), {
      target: 120,
      now: at(9, 12),
      endedAt: null,
      ...more,
    } as any)!;
  assert.equal(ask({}).used, 60);
  assert.equal(ask({}).dueAt, at(11, 10), "the second hour is on Monday");
  assert.deepEqual([ask({}).warned, ask({}).breached], [false, false]);
  assert.equal(ask({ now: at(11, 10) }).breached, false, "in time to the minute");
  assert.equal(ask({ now: at(11, 11) }).breached, true);
  assert.equal(ask({ now: at(20, 10), endedAt: at(11, 9) }).used, 60);

  steps.push({ at: at(8, 16) + 30 * MINUTE, statusId: "wait", closed: false });
  assert.deepEqual(
    [ask({ now: at(20, 10) }).used, ask({}).running, ask({}).dueAt],
    [30, false, null],
  );
  steps.push({ at: at(11, 9), statusId: "new", closed: false });
  assert.equal(ask({ now: at(11, 10) }).used, 90);
  steps.push({ at: at(11, 10), statusId: "done", closed: true });
  steps.push({ at: at(12, 9), statusId: "new", closed: false });
  assert.equal(ask({ now: at(12, 10) }).used, 150, "opened again, it goes on where it was");
  const nowhere = { calendars: [], zone: "UTC" };
  const asked = { target: 1, now: at(12, 10), endedAt: null };
  assert.equal(count(nowhere, steps, new Set(), asked), null);
});

test("who manages says what is promised, for each priority once", async () => {
  assert.equal((await promise(all(60, null), [], "blas")).ok, false);
  assert.equal((await promise([...all(60, null), ...all(30, null)])).ok, false);
  assert.equal((await promise(all(null, null))).ok, false);
  assert.equal((await promise(all(60, null), ["nada"])).ok, false);
  assert.equal((await promise([{ priorityId: "nada", first: 1, solve: 1 }])).ok, false);
  ok(await promise(all(60, 480)));
  const seen = ok(await desk.deskQueues({ as: "blas", data: { projectId: project } }));
  assert.deepEqual(seen.queues[0].sla, { pauses: [], promises: all(60, 480) });
});

test("without a calendar no clock runs, and it says why", async () => {
  await sql`delete from work_calendar`;
  const id = await ticket();
  await look();
  assert.deepEqual(
    (await clocks(id)).map((one: any) => [one.kind, one.blind, one.late]),
    [
      ["first", true, false],
      ["solve", true, false],
    ],
  );
});

test("little left and none left are each told once, and set rules off", async () => {
  const day = [[0, 1440]];
  await sql`insert into work_calendar (id, scope, time_zone, week, updated_at)
    values ('all', 'instance', 'UTC', ${JSON.stringify(Array(7).fill(day))}::jsonb, 0)`;
  const made = await rules.ruleSave({
    as: "ana",
    data: {
      projectId: project,
      name: "Escalar",
      rule: {
        trigger: { on: "sla", what: ["first-breached"] },
        where: [],
        actions: [{ do: "label", label: "escalado" }],
      },
    },
  });
  ok(made);
  await sql`update work_rule set state = 'on', runs_as = 'ana'`;
  const id = await ticket();
  await look();
  const [first] = await clocks(id);
  assert.equal(first.state, "running");
  assert.ok(Math.abs(first.dueAt - Date.now() - HOUR) < MINUTE);
  assert.deepEqual(await told(id), []);
  await age(id, 50 * MINUTE);
  await look();
  await look();
  assert.deepEqual(await told(id), ["sla-first-warned"]);
  await age(id, 20 * MINUTE);
  await look();
  await age(id, 20 * MINUTE);
  await look();
  assert.deepEqual(await told(id), ["sla-first-warned", "sla-first-breached"]);
  assert.equal((await clocks(id))[0].late, true);
  const events = await sql<any>`select kind, fields from work_event where package_id = ${id}
    and kind = 'sla'`;
  assert.equal(events.length, 2);
  await sql`update work_rule set state = 'off'`;
});

test("an answer ends the first one, and what it took stays when the promise changes", async () => {
  const id = await ticket();
  await age(id, 30 * MINUTE);
  await sql`update desk_ticket set first_reply_at = ${Date.now()}::bigint where package_id = ${id}`;
  await look();
  const answered = (await clocks(id))[0];
  assert.deepEqual([answered.state, answered.used, answered.late], ["ended", 30, false]);
  ok(await promise(all(10, 480)));
  await look();
  assert.deepEqual((await clocks(id))[0], answered);

  // Another priority has its own.
  const [priority] = await sql<any>`select id from work_choice where kind = 'priority' limit 1`;
  ok(await promise([...all(10, 480), { priorityId: priority.id, first: 10, solve: 90 }]));
  await sql`update work_package set priority_id = ${priority.id} where id = ${id}`;
  await look();
  const solve = (await clocks(id))[1];
  assert.deepEqual([solve.target, solve.used], [90, 30]);
});

test("a state that waits stops it, closing ends it, and opening it again goes on", async () => {
  const [wait, back] = await sql<any>`select id from work_choice where kind = 'status'
    and category in ('open', 'active') order by position`;
  ok(await promise(all(60, 480), [wait.id]));
  const id = await ticket();
  const move = async (status: string, closed = false) => {
    await sql`update work_package set status_id = ${status},
      closed_at = ${closed ? Date.now() : null}::bigint where id = ${id}`;
    await look();
    return (await clocks(id))[1];
  };
  await move(back.id);
  await age(id, HOUR);
  const paused = await move(wait.id);
  assert.deepEqual([paused.state, paused.used, paused.dueAt], ["paused", 60, null]);
  await age(id, 5 * HOUR);
  const [done] = await sql<any>`select id from work_choice where category = 'done'
    and kind = 'status' limit 1`;
  const closed = await move(done.id, true);
  assert.deepEqual([closed.state, closed.used], ["ended", 60]);
  await age(id, 24 * HOUR);
  const again = await move(back.id);
  assert.deepEqual([again.state, again.used], ["running", 60]);
  // Nobody answered yet: the first one goes on too, whoever looked meanwhile.
  assert.equal((await clocks(id))[0].state === "ended", false);
  // Nor does the time in the trash count.
  await sql`update work_package set deleted_at = ${Date.now()}::bigint where id = ${id}`;
  await look();
  await age(id, 3 * HOUR);
  await sql`update work_package set deleted_at = null where id = ${id}`;
  await look();
  assert.deepEqual([(await clocks(id))[1].state, (await clocks(id))[1].used], ["running", 60]);
});
