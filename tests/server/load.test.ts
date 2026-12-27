import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The load of people: that it adds up, and who reads what of it. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let plans: Functions;
let time: Functions;
let loads: Functions;
let sweeps: {
  sweepPackages: (db: typeof sql, now?: number) => Promise<number>;
  sweepAbsences: (db: typeof sql, now?: number) => Promise<void>;
};
let profile: { forgetRoleGrants: () => void };
let periodsOf: (from: string, unit: string, count: number) => { from: string; to: string }[];

const DAY: [number, number][] = [
  [480, 720],
  [780, 1020],
];
// Every day is worked: the tests say the same whatever day they run on.
const WEEK = Array(7).fill(DAY);
const TODAY = new Date().toLocaleDateString("sv-SE", { timeZone: "UTC" });
const day = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false, "it was done");
  assert.match(answer.error ?? "", says);
};
const calendar = (as: string, data: Record<string, unknown>) =>
  plans.workCalendarSave!({
    as,
    data: { ownerId: null, version: 0, week: null, timeZone: null, exceptions: [], ...data },
  });

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  time = await loadFunctions("time.functions.ts");
  loads = await loadFunctions("load.functions.ts");
  sweeps = (await loadFunctions("projects/sweeps.ts")) as never;
  ({ periodsOf } = (await loadFunctions("projects/load.ts")) as never as {
    periodsOf: typeof periodsOf;
  });
  profile = (await loadFunctions("profile.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  for (const [role, ...keys] of [
    ["jefe", "projects.create"],
    ["mira", "resources.view"],
    ["lleva", "resources.manage"],
  ]) {
    await sql`insert into app_role (id, name) values (${role!}, ${role!})`;
    for (const key of ["projects.use", ...keys])
      await sql`insert into app_role_permission (role_id, permission_key) values (${role!}, ${key})`;
  }
  await person("root", "admin");
  for (const id of ["ana", "eva"]) await person(id, "jefe");
  for (const id of ["blas", "carla", "dani"]) await person(id, "miembro");
  await person("vera", "mira");
  await person("luis", "lleva");
  await sql`insert into app_org (id, name) values ('o1', 'Central'), ('o2', 'Otra')`;
  await sql`insert into app_org (id, name, parent_id) values ('o3', 'Taller', 'o1')`;
  await sql`insert into app_org_member (org_id, user_id)
    values ('o1', 'ana'), ('o3', 'blas'), ('o1', 'carla'), ('o2', 'dani'), ('o2', 'eva')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  ok(await calendar("root", { scope: "instance", week: WEEK, timeZone: "UTC" }));
});
after(closeDatabase);
beforeEach(async () => {
  await sql`delete from work_time_entry`;
  await sql`delete from work_calendar where scope = 'person'`;
  await sql`delete from project`;
  await sql`delete from share_grant`;
});

let codes = 0;
async function project(as = "ana", orgId = "o1", members = ["blas"]): Promise<string> {
  codes += 1;
  const { id } = ok(
    await projects.projectCreate!({
      as,
      data: {
        name: `Proyecto ${codes}`,
        code: `L${codes}`,
        kind: "project",
        orgId,
        parentId: null,
        templateId: null,
      },
    }),
  );
  for (const subjectId of members)
    ok(
      await projects.projectMemberAdd!({
        as,
        data: { id, kind: "user", subjectId, roleId: "integrante" },
      }),
    );
  return id;
}
/** Work for Blas in the first days, unless it says otherwise. */
const make = async (projectId: string, title: string, more: object = {}, as = "ana") =>
  (
    ok(
      await work.packageCreate!({
        as,
        data: { projectId, typeId: "task", title, assigneeId: "blas", ...more },
      }),
    ) as { id: string }
  ).id;
const read = async (as: string, scope: object, more: object = {}) =>
  ok(await loads.loadRead!({ as, data: { scope, unit: "day", count: 5, from: TODAY, ...more } }))
    .load;
const of = (load: any, id: string) => load.people.find((one: any) => one.id === id);
const spread = { startDate: TODAY, endDate: day(4) };

test("periods are whole days, weeks from Monday and months", () => {
  assert.deepEqual(periodsOf("2027-01-06", "week", 2), [
    { from: "2027-01-04", to: "2027-01-10" },
    { from: "2027-01-11", to: "2027-01-17" },
  ]);
  assert.deepEqual(periodsOf("2027-01-31", "month", 3), [
    { from: "2027-01-01", to: "2027-01-31" },
    { from: "2027-02-01", to: "2027-02-28" },
    { from: "2027-03-01", to: "2027-03-31" },
  ]);
  assert.deepEqual(periodsOf("2027-12-31", "day", 2).at(-1), {
    from: "2028-01-01",
    to: "2028-01-01",
  });
});

test("what is left adds up over the days there are, and what has no day is said apart", async () => {
  const id = await project();
  await make(id, "Repartido", { ...spread, remainingMinutes: 1201 });
  await make(id, "Atrasado", { startDate: day(-9), endDate: day(-2), remainingMinutes: 60 });
  await make(id, "Sin fechas", { remainingMinutes: 90 });
  await make(id, "Sin estimar", spread);
  const parent = await make(id, "Padre", { ...spread, remainingMinutes: 5000 });
  await make(id, "Hijo", { ...spread, parentId: parent, estimatedMinutes: 100 });
  ok(
    await calendar("blas", {
      scope: "person",
      ownerId: "blas",
      exceptions: [{ from: day(1), to: day(1), hours: null, label: "" }],
      reservedPercent: 50,
    }),
  );
  const blas = of(await read("ana", { kind: "project", projectId: id }), "blas");
  const cells = blas.cells as { capacity: number; here: number; away: number }[];
  assert.equal(
    cells.reduce((all, cell) => all + cell.here, 0),
    1301,
    "that of the parent is that of its child",
  );
  assert.deepEqual(
    cells.map((cell) => cell.capacity),
    [240, 0, 240, 240, 240],
  );
  assert.deepEqual(
    cells.map((cell) => cell.away),
    [0, 1, 0, 0, 0],
  );
  assert.equal(cells[1]!.here, 0);
  assert.deepEqual([blas.overdue, blas.undated, blas.unestimated, blas.unplaced], [60, 90, 1, 0]);
});

test("the work that the reader does not reach is one figure, without a name", async () => {
  const mine = await project();
  const hidden = await project("eva", "o2");
  const seen = await make(mine, "Visible", { ...spread, remainingMinutes: 500 });
  await make(hidden, "Secreto", { ...spread, remainingMinutes: 1000 }, "eva");
  const scope = { kind: "project", projectId: mine };
  const load = await read("ana", scope);
  const blas = of(load, "blas");
  // Who runs the project is told what is free: 480 but the 200 of elsewhere, and not why.
  const { here, other, capacity } = blas.cells[0];
  assert.deepEqual([here, other, capacity], [100, 0, 280]);
  assert.deepEqual(blas.projects.length, 1);
  assert.doesNotMatch(JSON.stringify(load), /Secreto|Proyecto \d+.*Proyecto/);
  const { behind } = ok(
    await loads.loadBehind!({
      as: "ana",
      data: { scope, personId: "blas", period: { from: TODAY, to: TODAY } },
    }),
  );
  assert.deepEqual([behind.items.map((one: any) => one.id), behind.other], [[seen], 0]);
  assert.equal(behind.items[0].minutes, 100);
  // With the key, one figure without a name.
  await runs("vera", "o1");
  const theirs = of(await read("vera", { kind: "people" }), "blas");
  assert.deepEqual([theirs.cells[0].here, theirs.cells[0].other], [0, 300]);
  assert.deepEqual(theirs.projects, []);
  // Blas sees all of his.
  const own = (await read("blas", { kind: "me" })).people[0];
  assert.deepEqual([own.cells[0].here, own.cells[0].other, own.projects.length], [300, 0, 2]);
});

test("only who runs the project, or has the key for the people they run, reads the load", async () => {
  const id = await project();
  const scope = { kind: "project", projectId: id };
  const ask = (as: string, about: object) => loads.loadRead!({ as, data: { scope: about } });
  refused(await ask("blas", scope), /papel/);
  refused(await ask("dani", scope), /no existe/);
  refused(await ask("ana", { kind: "people" }), /permiso/);
  refused(await loads.loadBehind!({ as: "ana", data: { scope, personId: "dani" } }), /esa persona/);
  refused(
    await loads.loadBehind!({ as: "blas", data: { scope: { kind: "me" }, personId: "ana" } }),
    /esa persona/,
  );
  // The administrator needs the key too: having it is something that is written down.
  refused(await ask("root", { kind: "people" }), /permiso/);
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('admin', 'resources.view')`;
  profile.forgetRoleGrants();
  // With the key but without an organization, nobody; the administrator, everybody.
  assert.deepEqual((await read("vera", { kind: "people" })).people, []);
  const all = (await read("root", { kind: "people" })).people.map((one: any) => one.id);
  assert.deepEqual(all.sort(), ["ana", "blas", "carla", "dani", "eva"]);
  await runs("vera", "o1");
  const people = (await read("vera", { kind: "people" })).people.map((one: any) => one.id);
  assert.deepEqual(people.sort(), ["ana", "blas", "carla"], "also of the ones below");
  assert.deepEqual(
    (await read("vera", { kind: "people", query: "BLA" })).people.map((one: any) => one.id),
    ["blas"],
  );
  refused(
    await loads.loadBehind!({
      as: "vera",
      data: { scope: { kind: "people" }, personId: "dani" },
    }),
    /esa persona/,
  );
});

/** As the administrator of an organization's space. */
async function runs(userId: string, orgId: string): Promise<void> {
  const share = `share-${orgId}`;
  await sql`insert into "user" (id, name, email, "emailVerified") values
    (${`space-${orgId}`}, 'Espacio', ${`${orgId}@space.local`}, true) on conflict do nothing`;
  await sql`insert into share_item (id, owner_id, kind, target_id, visibility)
    values (${share}, ${`space-${orgId}`}, 'portfolio', ${`root-${orgId}`}, 'shared') on conflict do nothing`;
  await sql`insert into workspace (org_id, owner_id, root_portfolio_id, share_id, created_at)
    values (${orgId}, ${`space-${orgId}`}, ${`root-${orgId}`}, ${share}, 0) on conflict do nothing`;
  await sql`insert into share_grant (share_id, user_id, access) values (${share}, ${userId}, 'admin')
    on conflict do nothing`;
}

test("calendars of others: only with their key, of the people one runs, and it is written down", async () => {
  const away = [{ from: day(1), to: day(2), hours: null, label: "Médico" }];
  const save = (as: string, ownerId: string) =>
    calendar(as, { scope: "person", ownerId, exceptions: away });
  await runs("vera", "o1");
  await runs("luis", "o1");
  refused(await save("vera", "blas"), /propio calendario/);
  refused(await save("luis", "dani"), /propio calendario/);
  refused(await save("ana", "blas"), /propio calendario/);
  ok(await save("luis", "blas"));
  const seen = ok(
    await plans.workCalendar!({ as: "luis", data: { scope: "person", ownerId: "blas" } }),
  );
  assert.equal(seen.calendar.own.exceptions[0].label, "", "no reason is kept");
  refused(
    await plans.workCalendar!({ as: "vera", data: { scope: "person", ownerId: "blas" } }),
    /propio calendario/,
  );
  const [told] = await sql<{ n: number }>`
    select count(*)::int as n from audit_event where actor_id = 'luis' and target = 'blas'
  `;
  assert.equal(Number(told!.n), 1);
  assert.equal((await read("luis", { kind: "people" })).may.calendars, true);
});

test("what if somebody else did it: nothing is written, and what is not seen is not moved", async () => {
  const id = await project("ana", "o1", ["blas", "carla"]);
  const hidden = await project("eva", "o2");
  const one = await make(id, "Cambiable", { ...spread, remainingMinutes: 500 });
  const other = await make(hidden, "Ajeno", { ...spread, remainingMinutes: 1000 }, "eva");
  const moves = [
    { packageId: one, to: "carla" },
    { packageId: other, to: "carla" },
  ];
  const load = await read("ana", { kind: "project", projectId: id }, { moves });
  const figures = (who: string) => {
    const { here, capacity } = of(load, who).cells[0];
    return [here, capacity];
  };
  assert.deepEqual(figures("carla"), [100, 480]);
  assert.deepEqual(figures("blas"), [0, 280]);
  const [row] = await sql<{ assignee_id: string }>`
    select assignee_id from work_package where id = ${one}
  `;
  assert.equal(row!.assignee_id, "blas");
});

test("hours of the past are of the project that is looked at; hours stop a package from going", async () => {
  const id = await project();
  const elsewhere = await project("eva", "o2");
  const logged = await make(id, "Con horas");
  const far = await make(elsewhere, "Lejos", {}, "eva");
  for (const [packageId, minutes] of [
    [logged, 60],
    [far, 30],
  ] as const)
    ok(
      await time.timeAdd!({
        as: "blas",
        data: { id: randomUUID(), packageId, day: day(-1), minutes },
      }),
    );
  const past = { from: day(-1), count: 1 };
  const inside = await read("ana", { kind: "project", projectId: id }, past);
  assert.equal(of(inside, "blas").cells[0].logged, 60);
  assert.equal((await read("blas", { kind: "me" }, past)).people[0].cells[0].logged, 90);

  ok(await work.packageTrash!({ as: "ana", data: { id: logged } }));
  refused(await work.packagePurge!({ as: "ana", data: { id: logged } }), /horas apuntadas/);
  const empty = await make(id, "Vacío");
  ok(await work.packageTrash!({ as: "ana", data: { id: empty } }));
  assert.equal(await sweeps.sweepPackages(sql, Date.now() + 40 * 86_400_000), 1);
  const [kept] = await sql`select id from work_package where id = ${logged}`;
  assert.ok(kept, "its hours are somebody's");
});

test("absences go a year after they end", async () => {
  const exceptions = [
    { from: day(-400), to: day(-380), hours: null, label: "" },
    { from: day(-370), to: day(-300), hours: null, label: "" },
  ];
  ok(await calendar("blas", { scope: "person", ownerId: "blas", exceptions }));
  await sweeps.sweepAbsences(sql);
  const left = await sql<{ to: string }>`
    select x.to_date as "to" from work_calendar_exception x
    join work_calendar c on c.id = x.calendar_id where c.user_id = 'blas'
  `;
  assert.deepEqual(
    left.map((one) => one.to),
    [day(-300)],
  );
});
