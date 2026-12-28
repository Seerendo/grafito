import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { workedBetween } from "../../src/domain/projects/sla.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** A project's business hours: its calendars from the nearest, and the time zone they are in. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let plans: Functions;
let calendars: typeof import("../../src/server/projects/calendars.ts");

const DAY: [number, number][] = [
  [540, 840],
  [900, 1080],
];
const WEEK = [DAY, DAY, DAY, DAY, DAY, [], []];

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};
const save = async (as: string, data: Record<string, unknown>) =>
  ok(
    await plans.workCalendarSave!({
      as,
      data: { ownerId: null, version: 0, week: null, timeZone: null, exceptions: [], ...data },
    }),
  );

let codes = 0;
const project = async (orgId: string) =>
  ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${(codes += 1)}`,
        code: `H${codes}`,
        kind: "project",
        orgId,
        parentId: null,
        templateId: null,
      },
    }),
  ).id as string;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  calendars = (await loadFunctions("projects/calendars.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org (id, name, parent_id) values ('o2', 'Taller', 'o1')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana'), ('o2', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

test("the project, its organizations and the instance, the nearest first", async () => {
  const bare = await project("o2");
  assert.deepEqual(await calendars.hoursOfProject(sql, bare), { calendars: [], zone: "UTC" });

  await save("root", { scope: "instance", week: WEEK, timeZone: "Europe/Madrid" });
  const holiday = { from: "2027-01-06", to: "2027-01-06", hours: null, label: "Reyes" };
  await save("root", { scope: "org", ownerId: "o1", exceptions: [holiday] });
  await save("root", { scope: "org", ownerId: "o2", timeZone: "Atlantic/Canary" });
  const own = await project("o2");
  await save("ana", {
    scope: "project",
    ownerId: own,
    week: [...WEEK.slice(0, 5), [[600, 720]], []],
  });

  const hours = await calendars.hoursOfProject(sql, own);
  assert.deepEqual(
    hours.calendars.map((item) => [item.scope, item.ownerId]),
    [
      ["project", own],
      ["org", "o2"],
      ["org", "o1"],
      ["instance", null],
    ],
  );
  assert.equal(hours.zone, "Atlantic/Canary");
  // Tuesday 17:00 to Monday 10:00 in the Canaries: 60, the holiday, 480, 480, Saturday 120, 60.
  const from = Date.parse("2027-01-05T17:00Z");
  const to = Date.parse("2027-01-11T10:00Z");
  assert.equal(workedBetween(hours.calendars, hours.zone, from, to), 1200);

  const other = await calendars.hoursOfProject(sql, await project("o1"));
  assert.deepEqual(
    other.calendars.map((item) => item.scope),
    ["org", "instance"],
  );
  assert.equal(other.zone, "Europe/Madrid");
});
