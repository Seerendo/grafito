import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Logged hours: who logs, corrects and approves them, and who sees what of them. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let plans: Functions;
let time: Functions;
let sweeps: { sweepPackages: (db: typeof sql, now?: number) => Promise<number> };

const DAY: [number, number][] = [
  [480, 720],
  [780, 1020],
];
const WEEK = [DAY, DAY, DAY, DAY, DAY, [], []];

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  plans = await loadFunctions("planning.functions.ts");
  time = await loadFunctions("time.functions.ts");
  sweeps = (await loadFunctions("projects/sweeps.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani", "eva", "fran"]) await person(id, "miembro");
  await sql`update "user" set name = 'Eva Secreta' where id = 'eva'`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  const saved = await plans.workCalendarSave!({
    as: "root",
    data: {
      scope: "instance",
      ownerId: null,
      version: 0,
      week: WEEK,
      timeZone: "Europe/Madrid",
      exceptions: [],
    },
  });
  assert.equal(saved.ok, true, saved.error ?? "");
});
after(closeDatabase);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false, "it was done");
  assert.match(answer.error ?? "", says);
  return answer as any;
};

const TODAY = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const shift = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** The n-th day from Monday to Friday before today. */
function worked(n: number): string {
  let day = TODAY;
  for (let found = 0; found < n;) {
    day = shift(day, -1);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) found += 1;
  }
  return day;
}

let codes = 0;
/** Ana runs it, Blas and Eva work in it and Carla reads. */
async function project(more: [string, string][] = []): Promise<string> {
  const code = `H${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Horas ${code}`,
        code,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["eva", "integrante"],
    ["carla", "lectura"],
    ...more,
  ])
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId },
      }),
    );
  return id;
}
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  (
    ok(
      await work.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
    ) as { id: string }
  ).id;
const log = (as: string, packageId: string, minutes: number, day = worked(1), more = {}) =>
  time.timeAdd!({ as, data: { id: randomUUID(), packageId, day, minutes, ...more } });
const read = async (as: string, packageId: string, page = 0) =>
  ok(await time.timeOf!({ as, data: { packageId, page } })).time;
const entry = async (id: string) =>
  (
    await sql<{ minutes: number; state: string; version: number; user_id: string | null }>`
      select minutes, state, version, user_id from work_time_entry where id = ${id}
    `
  )[0];
const count = async (packageId: string) =>
  Number(
    (
      await sql<{ n: number }>`
        select count(*)::int as n from work_time_entry where package_id = ${packageId}
      `
    )[0]!.n,
  );
const step = async (packageId: string, transition: string) => {
  const { package: item } = ok(await work.packageState!({ as: "ana", data: { ref: packageId } }));
  ok(
    await work.packageStep!({
      as: "ana",
      data: { id: packageId, version: item.version, transition },
    }),
  );
};

test("sent twice it is written once; an id of another entry is refused", async () => {
  const id = await project();
  const [a, b] = [await make(id, "A"), await make(id, "B")];
  const data = { id: randomUUID(), packageId: a, day: worked(1), minutes: 90 };
  const first = ok(await time.timeAdd!({ as: "blas", data }));
  assert.deepEqual([first.again, first.version], [false, 1]);
  const again = ok(await time.timeAdd!({ as: "blas", data: { ...data, minutes: 120 } }));
  assert.equal(again.again, true);
  assert.equal(await count(a), 1);
  assert.equal((await entry(data.id))!.minutes, 90, "the second send changes nothing");
  // Two at once with the same id: one entry.
  const twice = await Promise.all([1, 2].map(() => time.timeAdd!({ as: "blas", data })));
  assert.ok(twice.every((one) => one.ok));
  assert.equal(await count(a), 1);
  const mark = /id ya está usado/;
  refused(await time.timeAdd!({ as: "eva", data }), mark);
  refused(await time.timeAdd!({ as: "blas", data: { ...data, packageId: b } }), mark);
  refused(await time.timeAdd!({ as: "blas", data: { ...data, id: "not-an-id" } }), /UUID/);
  assert.equal(await count(b), 0);
});

test("more than 24 h in a day among all packages is refused, also two at once", async () => {
  const [one, two] = [await project(), await project()];
  const [a, b] = [await make(one, "A"), await make(two, "B")];
  const day = worked(2);
  ok(await log("blas", a, 1200, day));
  ok(await log("blas", b, 240, day));
  refused(await log("blas", a, 1, day), /24 h/);
  // What others log is theirs.
  ok(await log("eva", a, 1440, day));
  const other = worked(3);
  const both = await Promise.all([log("blas", a, 780, other), log("blas", b, 780, other)]);
  assert.deepEqual(both.map((answer) => answer.ok).sort(), [false, true]);
  // What comes in is checked before it gets to the server.
  await assert.rejects(log("blas", a, 1441, worked(4)));
  await assert.rejects(log("blas", a, 0, worked(4)));
});

test("more than the working hours is kept, and said", async () => {
  await person("iris", "miembro");
  const id = await project([["iris", "integrante"]]);
  const a = await make(id, "A");
  const day = worked(1);
  const fine = ok(await log("iris", a, 240, day));
  assert.equal(fine.warning, null);
  const over = ok(await log("iris", a, 300, day));
  assert.deepEqual(over.warning, { day, total: 540, workday: 480 });
  // On a Sunday nobody works by the calendar.
  let sunday = shift(TODAY, -1);
  while (new Date(`${sunday}T00:00:00Z`).getUTCDay() !== 0) sunday = shift(sunday, -1);
  assert.deepEqual(ok(await log("iris", a, 60, sunday)).warning, {
    day: sunday,
    total: 60,
    workday: 0,
  });
});

test("not a day to come, not in an archived project, nor where the person does not reach", async () => {
  const id = await project();
  const a = await make(id, "A");
  refused(await log("blas", a, 60, shift(TODAY, 1)), /no ha llegado/);
  refused(await log("blas", a, 60, "1900-01-01"), /demasiado lejos/);
  ok(await log("blas", a, 60, TODAY));
  refused(await log("carla", a, 60), /papel/);
  refused(await log("dani", a, 60), /no existe/);
  refused(await time.timeOf!({ as: "dani", data: { packageId: a } }), /no existe/);
  const secret = await make(id, "Secreto", { reserved: true });
  const hidden = await log("blas", secret, 60);
  refused(hidden, /no existe/);
  refused(await time.timeOf!({ as: "blas", data: { packageId: secret } }), /no existe/);
  ok(await log("ana", secret, 60));
  ok(await work.packageTrash!({ as: "ana", data: { id: a, inside: "with" } }));
  refused(await log("blas", a, 60), /papelera/);
  const b = await make(id, "B");
  ok(await projects.projectArchive!({ as: "ana", data: { id, archived: true } }));
  refused(await log("blas", b, 60), /archivado/);
  assert.equal((await read("blas", b)).may.log, false);
});

test("a cancelled one takes only days until it was cancelled; a parent and a finished one, any", async () => {
  const id = await project();
  const [gone, done, phase] = [
    await make(id, "Cancelado"),
    await make(id, "Hecho"),
    await make(id, "Fase"),
  ];
  await make(id, "Dentro", { parentId: phase });
  await step(gone, "cancel");
  await step(done, "finish");
  ok(await log("blas", phase, 60));
  ok(await log("blas", done, 60));
  // The day it was cancelled, what was done before it was.
  ok(await log("blas", gone, 60, TODAY));
  const tenDaysAgo = Date.parse(`${shift(TODAY, -10)}T12:00:00Z`);
  await sql`update work_package set closed_at = ${tenDaysAgo}::bigint where id = ${gone}`;
  refused(await log("blas", gone, 60, shift(TODAY, -5)), /cancel/);
  ok(await log("blas", gone, 60, shift(TODAY, -12)));
});

test("corrected on the version it was read, by its author, and the value before stays", async () => {
  const id = await project();
  const a = await make(id, "A");
  const { id: made } = ok(await log("blas", a, 60));
  const change = (as: string, version: number, patch: Record<string, unknown>) =>
    time.timeChange!({ as, data: { id: made, version, patch } });
  const done = ok(await change("blas", 1, { minutes: 90, note: "Revisión" }));
  assert.equal(done.version, 2);
  refused(await change("blas", 1, { minutes: 30 }), /cambió/);
  refused(await change("ana", 2, { minutes: 30 }), /no es tuya/);
  refused(await change("eva", 2, { minutes: 30 }), /no existe/);
  refused(await change("blas", 2, { day: shift(TODAY, 2) }), /no ha llegado/);
  const [kept] = await sql<{ before: any; after: any }>`
    select before, after from work_time_change where entry_id = ${made}
  `;
  assert.deepEqual([kept!.before.minutes, kept!.after.minutes], [60, 90]);
  refused(await time.timeRemove!({ as: "blas", data: { id: made, version: 1 } }), /cambió/);
  refused(await time.timeRemove!({ as: "ana", data: { id: made, version: 2 } }), /no es tuya/);
  ok(await time.timeRemove!({ as: "blas", data: { id: made, version: 2 } }));
  assert.equal(await count(a), 0);
});

test("approving: who manages, only where it is asked, never one's own unless alone", async () => {
  const id = await project([["fran", "direccion"]]);
  const a = await make(id, "A");
  const { id: his } = ok(await log("blas", a, 120));
  const { id: hers } = ok(await log("ana", a, 60));
  const decide = (as: string, items: { id: string; version: number }[], approve = true) =>
    time.timeDecide!({ as, data: { projectId: id, approve, items } });
  refused(await decide("ana", [{ id: his, version: 1 }]), /no aprueba/);
  await sql`update project set approves_time = true where id = ${id}`;
  refused(await decide("blas", [{ id: his, version: 1 }]), /papel/);
  refused(await decide("ana", [{ id: his, version: 9 }]), /cambió/);
  refused(
    await decide("ana", [
      { id: his, version: 1 },
      { id: hers, version: 1 },
    ]),
    /otra persona/,
  );
  assert.equal((await entry(his))!.state, "open", "all or nothing");
  ok(await decide("ana", [{ id: his, version: 1 }]));
  ok(await decide("fran", [{ id: hers, version: 1 }], false));
  assert.deepEqual(
    [(await entry(his))!.state, (await entry(hers))!.state],
    ["approved", "rejected"],
  );
  const change = (as: string, version: number, minutes: number) =>
    time.timeChange!({ as, data: { id: his, version, patch: { minutes } } });
  refused(await change("blas", 2, 30), /aprobada/);
  refused(await time.timeRemove!({ as: "blas", data: { id: his, version: 2 } }), /aprobada/);
  ok(await change("ana", 2, 100));
  const shown = (await read("blas", a)).entries[0];
  assert.deepEqual([shown.minutes, shown.state, shown.corrected.minutes], [100, "approved", 120]);
  assert.equal(shown.corrected.by, "ana");
  // A rejected one, corrected, is asked again.
  ok(await time.timeChange!({ as: "ana", data: { id: hers, version: 2, patch: { minutes: 45 } } }));
  assert.equal((await entry(hers))!.state, "open");
  // Alone in running it, one may approve one's own.
  const alone = await project();
  await sql`update project set approves_time = true where id = ${alone}`;
  const b = await make(alone, "B");
  const { id: own } = ok(await log("ana", b, 30));
  ok(
    await time.timeDecide!({
      as: "ana",
      data: { projectId: alone, approve: true, items: [{ id: own, version: 1 }] },
    }),
  );
  assert.equal((await read("ana", b)).entries[0].may.change, true);
});

test("who sees what: each one theirs, who manages all with names, the rest the total", async () => {
  const id = await project();
  const a = await make(id, "A", { estimatedMinutes: 1200, remainingMinutes: 600 });
  const logged = ok(await log("blas", a, 240, worked(1), { kind: "Desarrollo" }));
  assert.deepEqual(logged.remaining, { now: 600, proposed: 360 });
  const [kept] = await sql`select remaining_minutes as n from work_package where id = ${a}`;
  assert.equal(kept!.n, 600, "logging does not touch the remaining effort");
  ok(await log("eva", a, 180, worked(1), { note: "Nota de Eva" }));
  const lead = await read("ana", a);
  assert.equal(lead.everyone, true);
  assert.equal(lead.total, 420);
  assert.deepEqual(lead.entries.map((one: any) => one.name).sort(), ["Eva Secreta", "blas"]);
  const member = await read("blas", a);
  assert.deepEqual([member.everyone, member.total, member.own], [false, 420, 240]);
  assert.equal(member.entries.length, 1);
  assert.equal(member.entries[0].name, null);
  // The ids are made at random: one may have the number in it.
  const told = JSON.stringify(member).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "");
  for (const secret of ["Eva Secreta", "eva", "Nota de Eva", "180"])
    assert.ok(!told.includes(secret), `${secret} in ${told}`);
  const reader = await read("carla", a);
  assert.deepEqual([reader.total, reader.entries, reader.may.log], [420, [], false]);
  assert.ok(!JSON.stringify(reader).includes("blas"));
  // Pages of 50.
  for (let n = 0; n < 51; n += 1) ok(await log("ana", a, 1, shift(TODAY, -(n % 20) - 40)));
  const pages = [await read("ana", a, 0), await read("ana", a, 1)];
  assert.deepEqual(
    pages.map((page) => [page.entries.length, page.more]),
    [
      [50, true],
      [3, false],
    ],
  );
});

test("my hours: with project and package while they are reached, the rest as other work", async () => {
  await person("hugo", "miembro");
  const id = await project([["hugo", "integrante"]]);
  const [a, b] = [await make(id, "Visible"), await make(id, "Se esconde")];
  const day = worked(1);
  ok(await log("hugo", a, 60, day));
  ok(await log("hugo", b, 30, day));
  ok(await log("eva", a, 45, day));
  const mine = async () =>
    ok(await time.myTime!({ as: "hugo", data: { from: shift(day, -1), to: TODAY } }));
  const first = await mine();
  assert.deepEqual(first.entries.map((one: any) => [one.title, one.minutes]).sort(), [
    ["Se esconde", 30],
    ["Visible", 60],
  ]);
  assert.equal(first.entries[0].projectId, id);
  const { package: item } = ok(await work.packageState!({ as: "ana", data: { ref: b } }));
  ok(
    await work.packageUpdate!({
      as: "ana",
      data: { id: b, version: item.version, patch: { reserved: true } },
    }),
  );
  const later = await mine();
  assert.deepEqual(
    later.entries.map((one: any) => one.title),
    ["Visible"],
  );
  assert.deepEqual(later.other, [{ day, minutes: 30 }]);
  assert.ok(!JSON.stringify(later).includes("Se esconde"));
  const backwards = { from: TODAY, to: shift(TODAY, -1) };
  refused(await time.myTime!({ as: "hugo", data: backwards }), /anterior/);
});

test("an account that goes leaves its hours with its name as text", async () => {
  await person("gil", "miembro");
  await sql`update "user" set name = 'Gil Gómez' where id = 'gil'`;
  const id = await project([["gil", "integrante"]]);
  const a = await make(id, "A");
  const { id: made } = ok(await log("gil", a, 75));
  await sql`delete from "user" where id = 'gil'`;
  const [kept] = await sql<{ user_id: string | null; user_name: string; minutes: number }>`
    select user_id, user_name, minutes from work_time_entry where id = ${made}
  `;
  assert.deepEqual(kept, { user_id: null, user_name: "Gil Gómez", minutes: 75 });
  const lead = await read("ana", a);
  assert.equal(lead.entries[0].name, "Gil Gómez");
  assert.equal(lead.total, 75);
});

test("a package with hours does not leave the trash for good; the whole project does", async () => {
  const id = await project();
  const [a, b] = [await make(id, "Con horas"), await make(id, "Sin horas")];
  ok(await log("blas", a, 60));
  for (const one of [a, b])
    ok(await work.packageTrash!({ as: "ana", data: { id: one, inside: "with" } }));
  assert.equal((await work.packagePurge!({ as: "ana", data: { id: a } })).ok, false);
  assert.equal(await count(a), 1);
  ok(await work.packagePurge!({ as: "ana", data: { id: b } }));
  // The sweep of the trash meets the same wall: today it fails whole (see sweeps.ts).
  await sql`update work_package set deleted_at = 1 where id = ${a}`;
  await sweeps.sweepPackages(sql).catch(() => null);
  assert.equal((await sql`select 1 from work_package where id = ${a}`).length, 1);
  assert.equal(await count(a), 1);
  // Moved, its hours go with it.
  const other = await project();
  const c = await make(id, "Se va");
  ok(await log("blas", c, 30));
  ok(await work.packageMove!({ as: "ana", data: { id: c, projectId: other } }));
  const [moved] = await sql`select project_id from work_time_entry where package_id = ${c}`;
  assert.equal(moved!.project_id, other);
  // The whole project, with its hours.
  await sql`update work_package set deleted_at = null where id = ${a}`;
  ok(await projects.projectArchive!({ as: "ana", data: { id, archived: true } }));
  const [{ code }] =
    (await sql`select code from project_code where project_id = ${id} and current`) as any;
  ok(await projects.projectDelete!({ as: "ana", data: { id, code } }));
  assert.equal(await count(a), 0);
  assert.equal((await sql`select 1 from project where id = ${id}`).length, 0);
});

test("the migration can be applied again, and keeps what there is", async () => {
  const before = await sql`select count(*)::int as n from work_time_entry`;
  const file = readFileSync(new URL("../../migrations/0110_time.sql", import.meta.url), "utf8");
  for (const statement of file.split(/;\s*\n/).filter((part) => part.replace(/--.*$/gm, "").trim()))
    await sql.query(statement);
  assert.deepEqual(await sql`select count(*)::int as n from work_time_entry`, before);
});
