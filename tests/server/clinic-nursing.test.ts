import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { addDays, momentIn, partsIn } from "../../src/domain/clinic-agenda.ts";
import {
  asksPosition,
  bodyMass,
  meanPressure,
  monthsOn,
  nextDelivery,
  readNumber,
  takeRight,
  trueHeight,
  vitalsFor,
  type Take,
} from "../../src/domain/clinic-nursing.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Enfermería, a part of Salud (docs/HIS-DESIGN.md): from Citas to nursing and on, or straight on.
 * Ada gives appointments, Nora is a nurse, Eva is one of another institution. Nobody is real.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_ENCRYPTION_KEY = "a-key-only-for-these-tests-0123456789";
const ZONE = "America/Guayaquil";

type Functions = Record<string, (call?: any) => Promise<any>>;
let clinic: Functions;
let switches: typeof import("../../src/server/switches.ts");
const ids: Record<string, string> = {};

const good = async (who: string, name: string, data: object = {}) => {
  const answer = await clinic[name]!({ as: who, data });
  assert.equal(answer.ok, true, answer.error);
  return answer;
};
const bad = async (who: string, name: string, data: object, said: RegExp) => {
  const answer = await clinic[name]!({ as: who, data });
  assert.equal(answer.ok, false);
  assert.match(answer.error, said);
};
const today = () => partsIn(Date.now(), ZONE).day;
const put = async (kind: string, name: string, more: object = {}) =>
  (await good("root", "saveClinicCatalog", { orgId: "norte", kind, name, ...more })).item.id;

const take = (values: Take["values"] = {}, more: Partial<Take> = {}): Take => ({
  id: randomUUID(),
  at: Date.now(),
  values: { systolic: 120, diastolic: 80, weight: 70, height: 170, waist: 90, ...values },
  ...more,
});
const nothing = {
  takes: [] as Take[],
  advice: [] as string[],
  delivery: null as object | null,
  procedures: [] as object[],
  where: { outside: false } as object,
};
const attention = (more: object = {}, data: object = {}) => ({
  id: randomUUID(),
  orgId: "norte",
  patientId: ids.elsa,
  reason: "visit",
  start: Date.now() - 60_000,
  day: today(),
  ...more,
  data: { ...nothing, ...data },
});
/** Somebody who has an appointment now, and has come. */
const come = async (serviceId = ids.medicine) => {
  const id = randomUUID();
  await good("ada", "saveClinicAppointment", {
    id,
    orgId: "norte",
    patientId: ids.elsa,
    serviceId,
    professionalId: ids.nadie,
    start: momentIn(addDays(today(), 7), 9 * 60, ZONE),
    minutes: 30,
    reason: "Motivo inventado",
    notes: "",
  });
  await sql`update clinic_appointment set starts_at = ${Date.now()}::bigint where id = ${id}`;
  await good("ada", "moveClinicAppointment", { id, version: await versionOf(id), to: "arrived" });
  return id;
};
const versionOf = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from clinic_appointment where id = ${id}`)[0]!
      .version,
  );
const waiting = async () =>
  (await good("nora", "nursingWaiting", { orgId: "norte" })).appointments.map((one: any) => one.id);
const seen = async (id: string) => (await good("ada", "clinicAppointment", { id })).appointment;

before(async () => {
  clinic = Object.assign(
    {},
    ...(await Promise.all(
      ["clinic", "clinic-catalog", "clinic-admission", "clinic-appointments", "clinic-nursing"].map(
        (one) => loadFunctions(`${one}.functions.ts`),
      ),
    )),
  );
  switches = (await loadFunctions("switches.ts")) as never;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role (id, name, fixed) values
    ('mostrador', 'Mostrador', false), ('enfermera', 'Enfermera', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('mostrador', 'clinic.use'), ('mostrador', 'clinic.appoint'), ('mostrador', 'clinic.register'),
    ('enfermera', 'clinic.use'), ('enfermera', 'clinic.nurse')`;
  await person("ada", "mostrador");
  await person("nora", "enfermera");
  await person("eva", "enfermera");
  for (const [org, who] of [
    ["norte", ["ada", "nora"]],
    ["sur", ["eva"]],
  ] as const) {
    await sql`insert into app_org (id, name) values (${org}, ${org})`;
    for (const one of who)
      await sql`insert into app_org_member (org_id, user_id) values (${org}, ${one})`;
  }
  await sql`update app_plugin set enabled = true
    where id in ('salud', 'salud-admision', 'salud-citas')`;
  switches.forgetExtensionChoice();
  for (const [name, born] of [
    ["elsa", "1990-03-05"],
    ["nino", addDays(today(), -800)],
  ] as const) {
    ids[name] = randomUUID();
    await good("ada", "saveClinicPatient", {
      id: ids[name],
      orgId: "norte",
      given: name,
      family: "Inventada",
      sex: "unknown",
      born,
      documents: [{ type: "national", number: `${name}1` }],
      sure: true,
    });
  }
  ids.medicine = await put("service", "Medicina");
  ids.nutrition = await put("service", "Nutrición", { details: { firstStep: "care" } });
  ids.nadie = await put("professional", "Nadie Inventado", {
    details: {
      zone: ZONE,
      hours: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: 0, to: 1440 })),
      serviceIds: [],
    },
  });
});
after(closeDatabase);

test("what is measured goes with the age, and what comes out of it", () => {
  const asked = (months: number | null) => vitalsFor(months).map(({ id }) => id as string);
  assert.ok(asked(30 * 12).includes("systolic") && !asked(30 * 12).includes("head"));
  assert.ok(asked(70 * 12).includes("lyingSystolic") && !asked(70 * 12).includes("systolic"));
  assert.ok(asked(5).includes("head"));
  assert.ok(asked(null).includes("systolic") && !asked(null).includes("calf"));
  assert.equal(monthsOn("2020-01-31", "2020-01-30"), null);
  assert.equal(monthsOn(null, "2020-01-30"), null);
  assert.deepEqual(
    [readNumber(" 36,5 "), readNumber(""), readNumber("a")],
    [36.5, undefined, null],
  );
  assert.equal(meanPressure(120, 80), 93.33);
  assert.equal(bodyMass(take(), 400), 24.22);
  assert.equal(asksPosition(20), true);
  assert.equal(trueHeight({ values: { height: 80 }, position: "standing" }, 20), 80.7);
  assert.equal(trueHeight({ values: { height: 90 }, position: "lying" }, 30), 89.3);
  assert.deepEqual(
    [nextDelivery(null), nextDelivery({ number: 5 }), nextDelivery({ number: 12 })],
    [1, 6, 1],
  );
  assert.equal(takeRight(take(), 400), true);
  assert.equal(takeRight(take({ systolic: 70 }), 400), false);
  assert.equal(takeRight(take({ temperature: 36.55 }), 400), false);
  assert.equal(takeRight(take({ weight: undefined }), 400), false);
  assert.equal(takeRight(take({ weight: undefined }, { missing: "No se pudo mover" }), 400), true);
});

test("while it is off nobody waits, and it is for whoever has its permission", async () => {
  await bad("nora", "nursingWaiting", { orgId: "norte" }, /desactivada/);
  ids.before = await come();
  assert.equal((await seen(ids.before)).stage, null);
  await sql`update app_plugin set enabled = true where id = 'salud-enfermeria'`;
  switches.forgetExtensionChoice();
  await bad("ada", "nursingWaiting", { orgId: "norte" }, /rol/);
  await bad("ada", "saveNursingRecord", attention(), /rol/);
  await bad("eva", "nursingWaiting", { orgId: "norte" }, /acceso/);
  await bad("eva", "nursingHistory", { id: ids.elsa }, /no está|acceso/);
  assert.deepEqual(await waiting(), []);
  // Who came before it was on may be sent.
  await good("ada", "stageClinicAppointment", {
    id: ids.before,
    version: await versionOf(ids.before),
    to: "nursing",
  });
  assert.deepEqual(await waiting(), [ids.before]);
  await good("nora", "stageClinicAppointment", {
    id: ids.before,
    version: await versionOf(ids.before),
    to: "care",
  });
  assert.deepEqual(await waiting(), []);
  await good("ada", "moveClinicAppointment", {
    id: ids.before,
    version: await versionOf(ids.before),
    to: "fulfilled",
  });
});

test("whoever comes goes to nursing, unless their service goes straight on", async () => {
  const straight = await come(ids.nutrition);
  assert.deepEqual(await waiting(), []);
  await good("ada", "moveClinicAppointment", {
    id: straight,
    version: await versionOf(straight),
    to: "fulfilled",
  });
  ids.visit = await come();
  assert.deepEqual(await waiting(), [ids.visit]);
  assert.equal((await seen(ids.visit)).stage, "nursing");
});

test("an attention is saved once, moves the appointment on, and is sealed", async () => {
  const kinds = ["advice", "procedure", "contraceptive"];
  const items = (await good("nora", "clinicCatalog", { orgId: "norte", kinds })).items;
  const of = (kind: string) => items.filter((one: any) => one.kind === kind);
  ids.advice = of("advice")[0].id;
  ids.procedure = of("procedure")[0].id;
  ids.method = of("contraceptive")[0].id;
  const appointmentId = ids.visit;
  const save = (data: object, more: object = {}) => attention({ appointmentId, ...more }, data);
  const right = { takes: [take()], advice: [ids.advice] };
  await bad("nora", "saveNursingRecord", save({}), /Faltan/);
  await bad(
    "nora",
    "saveNursingRecord",
    save({ takes: [take({ systolic: 60 })], advice: [ids.advice] }),
    /signos/,
  );
  await bad("nora", "saveNursingRecord", save({ ...right, advice: ["nada"] }), /catálogo/);
  await bad("nora", "saveNursingRecord", save(right, { appointmentId: undefined }), /cita/);
  await bad("nora", "saveNursingRecord", save(right, { patientId: ids.nino }), /signos|cita/);
  await bad("nora", "saveNursingRecord", save(right, { end: Date.now() - 3_600_000 }), /anterior/);
  await bad(
    "nora",
    "saveNursingRecord",
    save(right, { start: Date.now() - 5 * 86_400_000, day: addDays(today(), -5) }),
    /tres días/,
  );
  const procedures = [
    { id: ids.procedure, note: "Nota inventada", supplies: [{ name: "Gasa", quantity: 2 }] },
  ];
  await bad(
    "nora",
    "saveNursingRecord",
    save({ ...right, procedures: [...procedures, ...procedures] }),
    /ya está/,
  );
  const record = save({ ...right, procedures });
  ids.record = record.id;
  await good("nora", "saveNursingRecord", record);
  await good("nora", "saveNursingRecord", record);
  assert.deepEqual(await waiting(), []);
  assert.equal((await seen(ids.visit!)).stage, "ready");
  await bad("nora", "saveNursingRecord", save(right), /ya no espera/);
  const { records } = await good("nora", "nursingHistory", { id: ids.elsa });
  assert.equal(records.length, 1);
  assert.equal(records[0].data.takes[0].values.weight, 70);
  assert.equal(records[0].data.procedures[0].supplies[0].name, "Gasa");
  const [row] = await sql<{
    data: string;
  }>`select data from clinic_nursing where id = ${ids.record}`;
  assert.ok(!row!.data.includes("Gasa") && !row!.data.includes("takes"));
  const list = async (query = "") =>
    (await good("nora", "nursingRecords", { orgId: "norte", query })).records;
  assert.equal((await list())[0].id, ids.record);
  assert.equal("data" in (await list())[0], false);
  assert.equal((await list("elsa")).length, 1);
  assert.equal((await list("nadie así")).length, 0);
});

test("what is corrected stays as it was, and two do not write over each other", async () => {
  const { records } = await good("nora", "nursingRecord", { id: ids.record });
  const [one] = records;
  const again = (version: number, weight: number) => ({
    id: one.id,
    version,
    orgId: "norte",
    patientId: ids.elsa,
    appointmentId: ids.visit,
    reason: "visit",
    start: one.start,
    end: one.end,
    day: today(),
    data: { ...nothing, takes: [take({ weight })], advice: [ids.advice] },
  });
  await good("nora", "saveNursingRecord", again(1, 71));
  await bad("nora", "saveNursingRecord", again(1, 72), /Otra persona/);
  const versions =
    await sql`select version from clinic_nursing_version where nursing_id = ${one.id}`;
  assert.equal(versions.length, 2);
  await assert.rejects(sql`update clinic_nursing_version set data = 'x'`);
  await assert.rejects(sql`delete from clinic_nursing_version`);
  await bad("eva", "nursingRecord", { id: one.id }, /no está/);
});

test("without an appointment: a procedure or what is handed out, and nothing else", async () => {
  const delivery = { id: ids.method, number: 1, quantity: 1, note: "" };
  await bad("nora", "saveNursingRecord", attention({ reason: "contraceptive" }), /Faltan/);
  await bad(
    "nora",
    "saveNursingRecord",
    attention({ reason: "contraceptive" }, { delivery, advice: [ids.advice] }),
    /No se pudo/,
  );
  await bad(
    "nora",
    "saveNursingRecord",
    attention({ reason: "contraceptive", patientId: ids.nino }, { delivery }),
    /edad/,
  );
  await good("nora", "saveNursingRecord", attention({ reason: "contraceptive" }, { delivery }));
  await bad(
    "nora",
    "saveNursingRecord",
    attention(
      { reason: "procedure" },
      { procedures: [{ id: ids.procedure, note: "", supplies: [] }], where: { outside: true } },
    ),
    /Faltan/,
  );
  await good(
    "nora",
    "saveNursingRecord",
    attention(
      { reason: "procedure", patientId: ids.nino },
      { procedures: [{ id: ids.procedure, note: "", supplies: [] }] },
    ),
  );
  assert.equal((await good("nora", "nursingHistory", { id: ids.elsa })).records.length, 2);
});

test("somebody comes only to be measured, and what is always asked of them is kept", async () => {
  await bad("nora", "saveNursingRecord", attention({ reason: "vitals" }), /Faltan/);
  const background = (more: object) => ({ add: [], end: [], ...more });
  const allergy = { id: randomUUID(), kind: "allergy", text: "Polen inventado", note: "" };
  const measured = take({ pain: 4, oxygen: 95 }, { awareness: "alert", air: "room" });
  await good(
    "nora",
    "saveNursingRecord",
    attention(
      { reason: "vitals", background: background({ blood: "O+", add: [allergy] }) },
      { takes: [measured] },
    ),
  );
  await bad(
    "nora",
    "saveNursingRecord",
    attention({ reason: "vitals" }, { takes: [take({ pain: 11 })] }),
    /signos vitales/,
  );
  const { background: known, records } = await good("nora", "nursingHistory", { id: ids.elsa });
  assert.equal(known.blood.type, "O+");
  assert.equal(known.blood.actor, "nora");
  assert.deepEqual(
    known.items.map((one: any) => one.text),
    ["Polen inventado"],
  );
  const { values, awareness, air } = records.find((one: any) => one.reason === "vitals").data
    .takes[0];
  assert.deepEqual([values.pain, awareness, air], [4, "alert", "room"]);
  // Another attention that says nothing of it leaves it as it was.
  await good(
    "nora",
    "saveNursingRecord",
    attention({ reason: "vitals", background: background({}) }, { takes: [take()] }),
  );
  assert.deepEqual((await good("nora", "nursingHistory", { id: ids.elsa })).background, known);
  const kept = await sql<{ data: string }>`select data from clinic_background_version`;
  assert.equal(kept.length, 1);
  assert.ok(!kept[0]!.data.includes("Polen"));
});
