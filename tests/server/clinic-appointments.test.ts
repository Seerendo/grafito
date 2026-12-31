import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
  addDays,
  freeTimes,
  inHours,
  momentIn,
  partsIn,
  validHours,
  weekday,
} from "../../src/domain/clinic-agenda.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Citas and the catalogues of Salud (docs/HIS-DESIGN.md). `norte` has `norte-uno` below it, one
 * institution; `sur` is another. Ada gives appointments in both of `norte`, Leo only looks at
 * patients, Eva is of `sur`. Nobody here is a real person.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_ENCRYPTION_KEY = "a-key-only-for-these-tests-0123456789";
const ZONE = "America/Guayaquil";

type Functions = Record<string, (call?: any) => Promise<any>>;
let clinic: Functions;
let switches: typeof import("../../src/server/switches.ts");
const ids: Record<string, string> = {};

const as = async (who: string, name: string, data: object = {}) => clinic[name]!({ as: who, data });
const good = async (who: string, name: string, data: object = {}) => {
  const answer = await as(who, name, data);
  assert.equal(answer.ok, true, answer.error);
  return answer;
};
const bad = async (who: string, name: string, data: object, said: RegExp) => {
  const answer = await as(who, name, data);
  assert.equal(answer.ok, false);
  assert.match(answer.error, said);
};
const put = async (kind: string, name: string, more: object = {}) =>
  (await good("root", "saveClinicCatalog", { orgId: "norte", kind, name, ...more })).item;
/** The first Monday that is at least a week away. */
const today = partsIn(Date.now(), ZONE).day;
const monday = addDays(today, 14 - weekday(today) + 1);
const at = (time: string, day = monday) => {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return momentIn(day, hour * 60 + minute, ZONE);
};
const booking = (more: object = {}) => ({
  id: randomUUID(),
  orgId: "norte",
  patientId: ids.elsa,
  serviceId: ids.medicine,
  professionalId: ids.nadie,
  start: at("08:00"),
  minutes: 30,
  reason: "Motivo inventado",
  notes: "Nota inventada",
  ...more,
});
const book = async (more: object = {}, who = "ada") =>
  good(who, "saveClinicAppointment", booking(more));

before(async () => {
  clinic = Object.assign(
    {},
    ...(await Promise.all(
      ["clinic", "clinic-catalog", "clinic-admission", "clinic-appointments"].map((one) =>
        loadFunctions(`${one}.functions.ts`),
      ),
    )),
  );
  switches = (await loadFunctions("switches.ts")) as never;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role (id, name, fixed) values
    ('citas', 'Citas', false), ('mira', 'Mira', false), ('mostrador', 'Mostrador', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('citas', 'clinic.use'), ('citas', 'clinic.appoint'), ('mira', 'clinic.use'),
    ('mostrador', 'clinic.use'), ('mostrador', 'clinic.appoint'), ('mostrador', 'clinic.register')`;
  await person("ada", "mostrador");
  await person("cita", "citas");
  await person("leo", "mira");
  await person("eva", "mostrador");
  for (const [id, parent] of [
    ["norte", null],
    ["norte-uno", "norte"],
    ["sur", null],
  ])
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${id}, ${parent})`;
  for (const [org, who] of [
    ["norte", "ada"],
    ["norte-uno", "ada"],
    ["norte", "cita"],
    ["norte", "leo"],
    ["sur", "eva"],
  ])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, ${who})`;
  await sql`update app_plugin set enabled = true where id in ('salud', 'salud-admision')`;
  switches.forgetExtensionChoice();
  for (const [name, given] of [
    ["elsa", "Elsa Ficticia"],
    ["nemo", "Nemo Ficticio"],
  ] as const) {
    ids[name] = randomUUID();
    await good("ada", "saveClinicPatient", {
      id: ids[name],
      orgId: "norte",
      given,
      family: "Inventada",
      sex: "unknown",
      born: null,
      documents: [{ type: "national", number: `${name}1` }],
      sure: true,
    });
  }
});
after(closeDatabase);

test("the times of a zone, with its changes of hour, and the ones that are free", () => {
  assert.equal(new Date(at("08:00", "2026-12-28")).toISOString(), "2026-12-28T13:00:00.000Z");
  // Madrid goes from 2:00 to 3:00 that night.
  assert.equal(
    new Date(momentIn("2027-03-28", 9 * 60, "Europe/Madrid")).toISOString(),
    "2027-03-28T07:00:00.000Z",
  );
  assert.equal(
    new Date(momentIn("2027-03-27", 9 * 60, "Europe/Madrid")).toISOString(),
    "2027-03-27T08:00:00.000Z",
  );
  const hours = [
    { day: 1, from: 480, to: 600 },
    { day: 1, from: 840, to: 880 },
  ];
  const free = (busy: [string, string][], minutes = 30, now = 0) =>
    freeTimes(monday, {
      hours,
      zone: ZONE,
      minutes,
      now,
      busy: busy.map(([start, end]) => ({ start: at(start), end: at(end) })),
    }).map((one) => partsIn(one, ZONE).minute);
  assert.deepEqual(free([]), [480, 510, 540, 570, 840]);
  assert.deepEqual(free([["08:10", "08:40"]]), [520, 550, 840]);
  assert.deepEqual(free([], 60, at("08:30")), [540]);
  assert.deepEqual(free([["00:00", "23:00"]]), []);
  assert.equal(inHours({ start: at("08:00"), end: at("10:00") }, hours, ZONE), true);
  assert.equal(inHours({ start: at("09:45"), end: at("10:15") }, hours, ZONE), false);
  assert.equal(validHours([...hours, { day: 1, from: 590, to: 700 }]), false);
});

test("the catalogues: what they start with, names and codes once, what is needed stays", async () => {
  const start = (await good("leo", "clinicCatalog", { orgId: "norte" })).items;
  assert.deepEqual(
    ["document", "relation", "visit", "service"].map(
      (kind) => start.filter((one: any) => one.kind === kind).length,
    ),
    [5, 18, 2, 0],
  );
  await bad("ada", "saveClinicCatalog", { orgId: "norte", kind: "room", name: "Uno" }, /rol/);
  await bad("eva", "clinicCatalog", { orgId: "norte" }, /acceso/);
  const specialty = await put("specialty", "Medicina familiar");
  assert.equal(specialty.code, "MED");
  assert.equal((await put("specialty", "Médica de urgencias")).code, "MED2");
  const again = (more: object) => ({ orgId: "norte", kind: "specialty", ...more });
  await bad("root", "saveClinicCatalog", again({ name: "MEDICINA familiar" }), /ese nombre/);
  await bad("root", "saveClinicCatalog", again({ name: "Otra", code: "med" }), /ese código/);
  ids.medicine = (await put("service", "Medicina", { details: { specialtyId: specialty.id } })).id;
  ids.nursing = (await put("service", "Enfermería")).id;
  ids.room = (await put("room", "Consultorio 1")).id;
  const hours = [{ day: 1, from: 480, to: 600 }];
  ids.nadie = (
    await put("professional", "Nadie Inventado", {
      details: { zone: ZONE, hours, serviceIds: [ids.medicine], specialtyId: specialty.id },
    })
  ).id;
  ids.otro = (
    await put("professional", "Otro Inventado", { details: { zone: ZONE, hours, serviceIds: [] } })
  ).id;
  await bad(
    "root",
    "saveClinicCatalog",
    again({ id: specialty.id, name: specialty.name, active: false }),
    /Todavía hay servicios/,
  );
  // What is of a patient is of the institution; the rest, of each centre.
  await put("document", "Carné inventado", { code: "CI" });
  const below = (await good("ada", "clinicCatalog", { orgId: "norte-uno" })).items;
  assert.ok(below.some((one: any) => one.name === "Carné inventado"));
  assert.ok(!below.some((one: any) => one.name === "Consultorio 1"));
});

test("Citas goes with Salud, and is for whoever has its permission", async () => {
  await bad("ada", "clinicSlots", slots(), /desactivada/);
  await sql`update app_plugin set enabled = true where id = 'salud-citas'`;
  switches.forgetExtensionChoice();
  await bad("leo", "clinicSlots", slots(), /rol/);
  await bad("eva", "clinicSlots", slots(), /acceso/);
  await bad("leo", "saveClinicAppointment", booking(), /rol/);
});
const slots = (more: object = {}) => ({
  orgId: "norte",
  serviceId: ids.medicine,
  minutes: 30,
  day: monday,
  days: 7,
  ...more,
});
const times = async (more: object = {}) =>
  (await good("ada", "clinicSlots", slots(more))).slots.map(
    (one: any) =>
      `${partsIn(one.start, ZONE).minute / 60} ${one.professionalId === ids.nadie ? "nadie" : "otro"}`,
  );

test("the free times, by service, person, room and patient", async () => {
  assert.deepEqual(await times({ professionalId: ids.nadie }), [
    "8 nadie",
    "8.5 nadie",
    "9 nadie",
    "9.5 nadie",
  ]);
  assert.equal((await times()).length, 8);
  assert.equal((await times({ serviceId: ids.nursing })).length, 4, "only who is of it");
  ids.first = (await book({ roomId: ids.room })).id;
  assert.deepEqual((await times({ professionalId: ids.nadie }))[0], "8.5 nadie");
  assert.ok(!(await times({ patientId: ids.elsa })).includes("8 otro"));
  assert.ok(!(await times({ roomId: ids.room })).includes("8 otro"));
  assert.ok((await times({ patientId: ids.nemo })).includes("8 otro"));
});

test("two at the same time are not given, and other times are offered", async () => {
  const other = { patientId: ids.nemo };
  const clash = async (more: object) => {
    const answer = await book(more);
    return answer.clash;
  };
  const taken = await book({ ...other, start: at("08:15") });
  assert.equal(taken.clash, "professional");
  assert.equal(taken.slots.length, 6);
  assert.ok(taken.slots.some((one: any) => one.professionalId === ids.nadie));
  assert.ok(taken.slots.some((one: any) => one.professionalId === ids.otro));
  assert.equal(await clash({ ...other, professionalId: ids.otro, roomId: ids.room }), "room");
  assert.equal(await clash({ professionalId: ids.otro }), "patient");
  assert.equal(await clash({ ...other, start: at("09:45") }), "hours");
  assert.equal(await clash({ ...other, start: at("08:00", addDays(monday, -28)) }), "past");
  // Both at once, for the same person: one of them.
  const answers = await Promise.all([
    book({ start: at("09:00") }),
    book({ ...other, start: at("09:00") }),
  ]);
  assert.deepEqual(answers.map((one) => one.clash).sort(), ["professional", null].sort());
  // Sent twice, it is one.
  const same = booking({ ...other, professionalId: ids.otro, start: at("08:30") });
  await good("ada", "saveClinicAppointment", same);
  await good("ada", "saveClinicAppointment", same);
  const [{ n }] = (await sql`
    select count(*)::int as n from clinic_appointment where id = ${same.id}`) as any;
  assert.equal(n, 1);
  await bad("ada", "saveClinicAppointment", booking({ serviceId: ids.nursing }), /de ese servicio/);
});

test("the list by patient, day, person, service and status, one way and the other", async () => {
  const list = async (more: object = {}) =>
    (await good("cita", "clinicAppointments", { orgId: "norte", ...more })).appointments;
  const day = { from: at("00:00"), to: at("23:59") };
  const all = await list({ order: "start" });
  const minutes = (of: any[]) => of.map((one) => partsIn(one.start, ZONE).minute);
  assert.deepEqual(minutes(all), [480, 510, 540]);
  assert.deepEqual(minutes(await list()), [540, 510, 480], "the last one first");
  assert.equal(all[0].patient.given, "Elsa Ficticia");
  assert.equal(all[0].reason, "Motivo inventado");
  const elsa = await list({ query: "elsa fict", ...day });
  assert.ok(elsa.length && elsa.every((one: any) => one.patient.id === ids.elsa));
  assert.equal((await list({ query: "nemo1", ...day })).length, 3 - elsa.length, "by document");
  assert.equal((await list({ query: String(all[0].patient.number) })).length, elsa.length);
  assert.equal((await list({ query: "nadie así" })).length, 0);
  assert.equal((await list({ professionalId: ids.otro })).length, 1);
  assert.equal((await list({ serviceId: ids.nursing })).length, 0);
  assert.equal((await list({ status: "booked", ...day })).length, 3);
  assert.equal((await list({ status: "cancelled" })).length, 0);
  assert.equal((await list({ from: at("23:59") })).length, 0);
  assert.equal((await list({ page: 1 })).length, 0);
  await bad("leo", "clinicAppointments", { orgId: "norte" }, /rol/);
  await bad("eva", "clinicAppointments", { orgId: "norte" }, /acceso/);
});

test("in the calendar only once it is chosen, by each one and of their centres", async () => {
  const days = { from: at("00:00"), to: at("23:59") };
  const seen = (who: string) => good(who, "clinicInCalendar", days);
  const first = await seen("ada");
  assert.deepEqual(
    first.calendars.map((one: any) => [one.id, one.shown]),
    [
      ["norte", false],
      ["norte-uno", false],
    ],
  );
  assert.equal(first.appointments.length, 0);
  await good("ada", "clinicCalendarShow", { orgId: "norte", shown: true });
  assert.equal((await seen("ada")).appointments.length, 3);
  assert.equal((await seen("cita")).appointments.length, 0, "each one chooses");
  await bad("eva", "clinicCalendarShow", { orgId: "norte", shown: true }, /acceso/);
  await bad("leo", "clinicInCalendar", days, /rol/);
  // Out of the organization, what was chosen shows nothing.
  await sql`delete from app_org_member where org_id = 'norte' and user_id = 'ada'`;
  const out = await seen("ada");
  assert.deepEqual([out.calendars.length, out.appointments.length], [1, 0]);
  await sql`insert into app_org_member (org_id, user_id) values ('norte', 'ada')`;
  await sql`update app_plugin set enabled = false where id = 'salud-citas'`;
  switches.forgetExtensionChoice();
  await bad("ada", "clinicInCalendar", days, /desactivada/);
  await sql`update app_plugin set enabled = true where id = 'salud-citas'`;
  switches.forgetExtensionChoice();
  await good("ada", "clinicCalendarShow", { orgId: "norte", shown: false });
  assert.equal((await seen("ada")).appointments.length, 0);
});

test("given another time, with what it said kept and sealed", async () => {
  const id = ids.first!;
  const read = async () => (await good("ada", "clinicAppointment", { id })).appointment;
  const { version } = await read();
  const change = { id, version, professionalId: ids.nadie, start: at("09:30"), reason: "Otro" };
  await good("ada", "saveClinicAppointment", booking(change));
  await bad("ada", "saveClinicAppointment", booking(change), /Otra persona/);
  const now = await read();
  assert.deepEqual([now.start, now.reason, now.version], [at("09:30"), "Otro", version + 1]);
  const [event] = (await sql`
    select action, before from clinic_appointment_event where appointment_id = ${id}
    order by seq desc limit 1`) as any;
  assert.equal(event.action, "changed");
  assert.ok(event.before && !event.before.includes("inventado"));
  await assert.rejects(sql`delete from clinic_appointment_event where appointment_id = ${id}`);
  const [row] = (await sql`
    select reason, notes from clinic_appointment where id = ${id}`) as any;
  assert.ok(!row.reason.includes("Otro") && !row.notes.includes("inventada"));
});

test("whoever is needed by an appointment to come stays in use", async () => {
  const off = (kind: string, id: string, name: string) => ({
    orgId: "norte",
    kind,
    id,
    name,
    active: false,
  });
  await bad("root", "saveClinicCatalog", off("professional", ids.nadie!, "Nadie"), /citas/);
  await bad("root", "saveClinicCatalog", off("service", ids.medicine!, "Medicina"), /citas/);
  await good("root", "saveClinicCatalog", off("service", ids.nursing!, "Enfermería"));
  await bad(
    "ada",
    "saveClinicAppointment",
    booking({ serviceId: ids.nursing, professionalId: ids.otro }),
    /servicio que esté en uso/,
  );
});

test("they come and are seen, do not come, or it is cancelled", async () => {
  const id = ids.first!;
  const read = async (one = id) =>
    (await good("ada", "clinicAppointment", { id: one })).appointment;
  const move = async (to: string, one = id) => ({
    id: one,
    to,
    version: (await read(one)).version,
  });
  await bad("ada", "moveClinicAppointment", await move("arrived"), /ahora/);
  await bad("ada", "moveClinicAppointment", await move("noshow"), /ahora/);
  const when = (start: number) =>
    sql`update clinic_appointment set starts_at = ${start}::bigint where id = ${id}`;
  await when(Date.now() - 600_000);
  await good("ada", "moveClinicAppointment", await move("noshow"));
  await good("ada", "moveClinicAppointment", await move("arrived"));
  const come = await read();
  assert.equal(come.status, "arrived");
  await good("ada", "moveClinicAppointment", await move("fulfilled"));
  assert.equal((await read()).status, "fulfilled");
  await bad(
    "ada",
    "saveClinicAppointment",
    booking({ id, version: (await read()).version }),
    /ya no se puede/,
  );
  const mine = (await book({ patientId: ids.nemo, start: at("08:00") }, "cita")).id;
  await sql`update clinic_appointment set starts_at = ${Date.now()}::bigint where id = ${mine}`;
  await good("cita", "moveClinicAppointment", await move("arrived", mine));
  assert.equal((await read(mine)).status, "arrived");
  const rest = (await good("ada", "patientAppointments", { id: ids.nemo })).appointments;
  const last = rest.find((one: any) => one.status === "booked");
  await good("ada", "moveClinicAppointment", await move("cancelled", last.id));
  await bad("ada", "moveClinicAppointment", await move("arrived", last.id), /ahora/);
  await bad("eva", "clinicAppointment", { id }, /no está/);
  // Whoever is only a person is registered first.
  const person = randomUUID();
  await good("ada", "saveClinicPatient", {
    id: person,
    orgId: "norte",
    given: "Pía Ficticia",
    family: "Persona",
    sex: "unknown",
    born: null,
    documents: [],
    person: true,
  });
  await bad(
    "ada",
    "saveClinicAppointment",
    booking({ patientId: person }),
    /todavía no es paciente/,
  );
});
