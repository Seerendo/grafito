import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { addDays, momentIn, partsIn } from "../../src/domain/clinic-agenda.ts";
import {
  allergiesKnown,
  careMissing,
  changeBackground,
  NO_BACKGROUND,
  sameDiagnosis,
  tooMany,
} from "../../src/domain/clinic-care.ts";
import type { Take } from "../../src/domain/clinic-nursing.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Atención médica, a part of Salud (docs/HIS-DESIGN.md): from the appointment, through nursing or
 * not, to the clinical record. Ada gives appointments, Nora is a nurse, Dora and Darío are
 * physicians, Eva is one of another institution. Nobody is real.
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

const diagnosis = (more: object = {}) => ({
  code: "",
  name: "Resfriado inventado",
  rank: "main",
  certainty: "presumptive",
  turn: "first",
  aim: "illness",
  course: "acute",
  note: "",
  ...more,
});
const nothing = {
  reason: { kind: null, turn: "first", text: "", illness: "", companion: "", relation: null },
  takes: [] as Take[],
  organs: [] as object[],
  exam: [] as object[],
  results: [] as object[],
  diagnoses: [] as object[],
  prescription: [] as object[],
  orders: [] as object[],
  referrals: [] as object[],
  advice: [] as string[],
  instructions: "",
  alarm: "",
  back: null as number | null,
  evolution: "",
  where: { outside: false } as object,
};
const care = (more: Record<string, unknown> = {}, data: object = {}) => ({
  id: randomUUID(),
  orgId: "norte",
  patientId: ids.elsa,
  done: true,
  start: Date.now() - 60_000,
  day: today(),
  ...more,
  background: { add: [], end: [], ...(more.background ?? {}) },
  data: { ...nothing, ...data },
});
const reason = { ...nothing.reason, text: "Motivo inventado" };
const full = (more: object = {}) => ({ reason, diagnoses: [diagnosis()], ...more });
const versionOf = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from clinic_appointment where id = ${id}`)[0]!
      .version,
  );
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
const waiting = async () => (await good("dora", "careWaiting", { orgId: "norte" })).appointments;
const seen = async (id: string) => (await good("ada", "clinicAppointment", { id })).appointment;
const record = async (who = "dora") => good(who, "clinicalRecord", { id: ids.elsa });
const turn = async (id: string, enabled: boolean) => {
  await sql`update app_plugin set enabled = ${enabled} where id = ${id}`;
  switches.forgetExtensionChoice();
};

before(async () => {
  clinic = Object.assign(
    {},
    ...(await Promise.all(
      [
        "clinic",
        "clinic-catalog",
        "clinic-admission",
        "clinic-appointments",
        "clinic-nursing",
        "clinic-care",
      ].map((one) => loadFunctions(`${one}.functions.ts`)),
    )),
  );
  switches = (await loadFunctions("switches.ts")) as never;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role (id, name, fixed) values
    ('mostrador', 'Mostrador', false), ('enfermera', 'Enfermera', false), ('medico', 'Médico', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('mostrador', 'clinic.use'), ('mostrador', 'clinic.appoint'), ('mostrador', 'clinic.register'),
    ('enfermera', 'clinic.use'), ('enfermera', 'clinic.nurse'),
    ('medico', 'clinic.use'), ('medico', 'clinic.practise')`;
  await person("ada", "mostrador");
  await person("nora", "enfermera");
  for (const one of ["dora", "dario", "eva"]) await person(one, "medico");
  for (const [org, who] of [
    ["norte", ["ada", "nora", "dora", "dario"]],
    ["sur", ["eva"]],
  ] as const) {
    await sql`insert into app_org (id, name) values (${org}, ${org})`;
    for (const one of who)
      await sql`insert into app_org_member (org_id, user_id) values (${org}, ${one})`;
  }
  await sql`update app_plugin set enabled = true
    where id in ('salud', 'salud-admision', 'salud-citas')`;
  switches.forgetExtensionChoice();
  ids.elsa = randomUUID();
  await good("ada", "saveClinicPatient", {
    id: ids.elsa,
    orgId: "norte",
    given: "Elsa",
    family: "Inventada",
    sex: "unknown",
    born: "1990-03-05",
    documents: [{ type: "national", number: "elsa1" }],
    sure: true,
  });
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

test("what a patient has: added by two, ended with its why, and asked about allergies", () => {
  const by = { actor: "Dora", at: 1 };
  const named = (id: string) => ({ id, name: id });
  const allergy = { id: "a", kind: "allergy", text: "Algo", note: "" } as const;
  assert.equal(allergiesKnown(NO_BACKGROUND), false);
  const none = changeBackground(NO_BACKGROUND, { allergies: "none", add: [], end: [] }, by, named);
  assert.equal(allergiesKnown(none), true);
  const some = changeBackground(none, { add: [allergy], end: [] }, by, named);
  assert.equal(some.allergies, null);
  assert.deepEqual(changeBackground(some, { add: [allergy], end: [] }, by, named), some);
  const ended = changeBackground(some, { add: [], end: [{ id: "a", why: "No era" }] }, by, named);
  assert.equal(ended.items[0]!.ended!.why, "No era");
  // Nobody has said that there is none.
  assert.equal(allergiesKnown(ended), false);
  assert.equal(tooMany(Array.from({ length: 4 }, () => ({ rank: "main" as const }))), "main");
  assert.equal(sameDiagnosis({ code: "", name: "Uno " }, { code: "", name: "uno" }), true);
  assert.deepEqual(
    careMissing(
      { reason: { text: " " }, diagnoses: [], where: { outside: true, place: null } },
      false,
    ),
    ["reason", "allergies", "diagnoses", "where"],
  );
});

test("it is for whoever has its permission, in their institution, while it is on", async () => {
  await bad("dora", "careWaiting", { orgId: "norte" }, /desactivada/);
  await turn("salud-consulta", true);
  for (const who of ["ada", "nora"]) {
    await bad(who, "careWaiting", { orgId: "norte" }, /rol/);
    await bad(who, "clinicalRecord", { id: ids.elsa }, /rol/);
    await bad(who, "saveCareRecord", care({}, full()), /rol/);
  }
  await bad("eva", "careWaiting", { orgId: "norte" }, /acceso/);
  await bad("eva", "clinicalRecord", { id: ids.elsa }, /no está|acceso/);
  await bad("eva", "saveCareRecord", care({}, full()), /acceso/);
});

test("whoever came waits here, once nursing is through with them", async () => {
  ids.visit = await come();
  assert.deepEqual(
    (await waiting()).map((one: any) => one.id),
    [ids.visit],
  );
  await turn("salud-enfermeria", true);
  const nursed = await come();
  const straight = await come(ids.nutrition);
  const there = (await waiting()).map((one: any) => one.id);
  assert.ok(there.includes(straight) && !there.includes(nursed));
  await bad(
    "dora",
    "saveCareRecord",
    care({ appointmentId: nursed, done: false }),
    /no espera a que/,
  );
  // A physician may see them without it.
  await good("dora", "stageClinicAppointment", {
    id: nursed,
    version: await versionOf(nursed),
    to: "care",
  });
  assert.equal((await waiting()).length, 3);
  for (const id of [nursed, straight])
    await good("ada", "moveClinicAppointment", {
      id,
      version: await versionOf(id),
      to: "fulfilled",
    });
});

test("a draft is not of the record; what ends needs its reason, allergies and diagnosis", async () => {
  const draft = care({ appointmentId: ids.visit, done: false }, { reason });
  ids.record = draft.id;
  const first = await good("dora", "saveCareRecord", draft);
  assert.equal(first.version, 1);
  // Its answer was lost, and more was written.
  const again = await good("dora", "saveCareRecord", {
    ...draft,
    data: { ...draft.data, evolution: "Más" },
  });
  assert.equal(again.version, 2);
  await bad("dora", "saveCareRecord", draft, /Otra persona/);
  assert.equal((await waiting())[0].draft.id, ids.record);
  assert.equal((await record()).records.length, 0);
  assert.equal((await seen(ids.visit!)).status, "arrived");
  const list = async (status: string, query = "") =>
    (await good("dora", "careRecords", { orgId: "norte", status, query })).records;
  assert.equal((await list("draft"))[0].reason, "Motivo inventado");
  await bad(
    "dario",
    "saveCareRecord",
    care({ appointmentId: ids.visit, done: false }),
    /ya atiende/,
  );

  const end = (more: object, data: object) => ({
    ...draft,
    version: 2,
    done: true,
    ...more,
    data: { ...nothing, ...data },
  });
  await bad("dora", "saveCareRecord", end({}, full()), /Faltan/);
  const asked = { background: { allergies: "none", add: [], end: [] } };
  await bad("dora", "saveCareRecord", end(asked, { reason }), /Faltan/);
  await bad(
    "dora",
    "saveCareRecord",
    end(asked, full({ diagnoses: [diagnosis(), diagnosis()] })),
    /ya está/,
  );
  // Another physician may go on with it, and answers for it.
  await good("dario", "saveCareRecord", end(asked, full()));
  await good("ada", "clinicAppointment", { id: ids.visit });
  assert.equal((await seen(ids.visit!)).status, "fulfilled");
  assert.equal((await waiting()).length, 0);
  assert.equal((await list("draft")).length, 0);
  assert.equal((await list("done", "elsa"))[0].diagnosis, "Resfriado inventado");
  const { records, background } = await record();
  assert.equal(background.allergies, "none");
  assert.equal(records[0].actor, "dario");
  assert.equal(records[0].mine, false);
  const [row] = await sql<{ data: string }>`select data from clinic_care where id = ${ids.record}`;
  assert.ok(!row!.data.includes("Resfriado"));
  const [had] = await sql<{ data: string }>`select data from clinic_background`;
  assert.ok(!had!.data.includes("none"));
});

test("only who did it corrects it, and what it said stays", async () => {
  const { record: one } = await good("dora", "careRecord", { id: ids.record });
  const fixed = (version: number, more: object = {}) =>
    care(
      { id: one.id, version, appointmentId: ids.visit, start: one.start, end: one.end, ...more },
      full({ evolution: "Corregida" }),
    );
  await bad("dora", "saveCareRecord", fixed(3), /quien hizo/);
  await bad("dario", "saveCareRecord", fixed(3, { done: false }), /ya terminó/);
  await good("dario", "saveCareRecord", fixed(3));
  await bad("dario", "saveCareRecord", fixed(3), /Otra persona/);
  const versions = await sql`select 1 from clinic_care_version where care_id = ${one.id}`;
  assert.equal(versions.length, 4);
  for (const table of ["clinic_care_version", "clinic_background_version"]) {
    await assert.rejects(sql.query(`update ${table} set data = 'x'`));
    await assert.rejects(sql.query(`delete from ${table}`));
  }
  await bad("eva", "careRecord", { id: one.id }, /no está/);
});

test("the diagnoses are of the list that is loaded, with its names", async () => {
  await good("root", "loadClinicCodes", {
    system: "icd10",
    loadId: randomUUID(),
    file: "inventada.csv",
    codes: [
      { code: "A00", name: "Uno inventado" },
      { code: "B001", name: "Otro inventado" },
    ],
  });
  await bad("dora", "saveCareRecord", care({}, full()), /de la lista/);
  await bad(
    "dora",
    "saveCareRecord",
    care({}, full({ diagnoses: [diagnosis({ code: "Z99", name: "x" })] })),
    /no está en la lista/,
  );
  const walkIn = care(
    {},
    full({ diagnoses: [diagnosis({ code: "B001", name: "Lo que sea" })], back: 7 }),
  );
  await good("dora", "saveCareRecord", walkIn);
  await good("dora", "saveCareRecord", walkIn);
  const { records } = await record();
  assert.equal(records.length, 2);
  assert.equal(records[0].data.diagnoses[0].name, "Otro inventado");
  // What was written before there was a list is still corrected.
  const old = records.find((one: any) => one.id === ids.record);
  await good(
    "dario",
    "saveCareRecord",
    care({ id: old.id, version: old.version, appointmentId: ids.visit, start: old.start }, full()),
  );
});

test("a prescription says how much, of what and how often; what a patient had ends", async () => {
  const line = {
    id: randomUUID(),
    medicine: "Medicina inventada 500 mg",
    dose: 1,
    unit: "tableta",
    route: "mouth",
    every: "8h",
    days: 5,
    quantity: 15,
    note: "",
  };
  await assert.rejects(
    clinic.saveCareRecord!({
      as: "dora",
      data: care({}, full({ prescription: [{ ...line, unit: " " }] })),
    }),
  );
  const add = [
    { id: randomUUID(), kind: "allergy", text: "Alergia inventada", note: "Ronchas" },
    { id: randomUUID(), kind: "problem", text: "Problema inventado", note: "" },
  ];
  const diagnoses = [diagnosis({ code: "A00" })];
  await good(
    "dora",
    "saveCareRecord",
    care({ background: { add, end: [] } }, full({ diagnoses, prescription: [line] })),
  );
  const now = await record();
  assert.equal(now.background.allergies, null);
  assert.equal(now.background.items.length, 2);
  assert.equal(now.records[0].data.prescription[0].quantity, 15);
  await good(
    "dario",
    "saveCareRecord",
    care(
      { background: { add: [], end: [{ id: add[1]!.id, why: "Se curó" }] } },
      full({ diagnoses }),
    ),
  );
  assert.equal((await record()).background.items[1].ended.why, "Se curó");
});

test("who looked at the record of a patient is written down", async () => {
  const rows = await sql<{ action: string; who: string }>`
    select distinct action, actor_id as who from clinic_access where patient_id = ${ids.elsa}`;
  for (const [action, who] of [
    ["record", "dora"],
    ["draft", "dora"],
    ["practise", "dario"],
    ["repractise", "dario"],
  ])
    assert.ok(
      rows.some((one) => one.action === action && one.who === who),
      `${who} ${action}`,
    );
});
