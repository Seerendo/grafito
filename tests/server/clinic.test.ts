import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
  ageOn,
  patientTerms,
  readPatientData,
  searchTerms,
  validBirth,
} from "../../src/domain/clinic.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Salud and Admisión (docs/HIS-DESIGN.md). `norte` has `norte-uno` below it, one institution;
 * `sur` is another. Ada is at the desk of `norte`, Uno at that of `norte-uno`, Leo only looks,
 * Eva is of `sur`, and Nil has no permission. Nobody here is a real person.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
const KEY = "a-key-only-for-these-tests-0123456789";
process.env.GRAFITO_ENCRYPTION_KEY = KEY;

type Functions = Record<string, (call?: any) => Promise<any>>;
let clinic: Functions;
let orgs: Functions;
let switches: typeof import("../../src/server/switches.ts");
let crypto: typeof import("../../src/server/crypto.ts");
let rotation: typeof import("../../src/server/secret-rotation.ts");
let service: string;
let elsa: string;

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
const patient = (more: object = {}) => ({
  id: randomUUID(),
  orgId: "norte",
  given: "Elsa Ficticia",
  family: "Inventada Peña",
  sex: "female",
  born: "1984-03-05",
  documents: [{ type: "national", number: "0102-0304 X" }],
  ...more,
});
const find = async (query: string, who = "ada", orgId = "norte") =>
  (await good(who, "clinicPatients", { orgId, query })).patients.map(
    (one: { given: string }) => one.given,
  );
const turn = async (id: string, enabled: boolean) => {
  await sql`update app_plugin set enabled = ${enabled} where id = ${id}`;
  switches.forgetExtensionChoice();
};
const accesses = (id: string) =>
  sql<{ action: string; actor_id: string }>`
    select action, actor_id from clinic_access where patient_id = ${id} order by seq`;

before(async () => {
  clinic = {
    ...((await loadFunctions("clinic.functions.ts")) as Functions),
    ...((await loadFunctions("clinic-catalog.functions.ts")) as Functions),
    ...((await loadFunctions("clinic-admission.functions.ts")) as Functions),
  };
  orgs = (await loadFunctions("orgs.functions.ts")) as Functions;
  switches = (await loadFunctions("switches.ts")) as never;
  crypto = (await loadFunctions("crypto.ts")) as never;
  rotation = (await loadFunctions("secret-rotation.ts")) as never;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await sql`insert into app_role (id, name, fixed) values
    ('admision', 'Admisión', false), ('mira', 'Mira', false)`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('admision', 'clinic.use'), ('admision', 'clinic.register'), ('mira', 'clinic.use')`;
  await person("ada", "admision");
  await person("uno", "admision");
  await person("leo", "mira");
  await person("eva", "admision");
  await person("nil", "miembro");
  for (const [id, parent] of [
    ["norte", null],
    ["norte-uno", "norte"],
    ["sur", null],
    ["vacia", null],
  ])
    await sql`insert into app_org (id, name, parent_id) values (${id}, ${id}, ${parent})`;
  for (const [org, who] of [
    ["norte", "ada"],
    ["norte-uno", "uno"],
    ["norte", "leo"],
    ["norte", "nil"],
    ["sur", "eva"],
  ])
    await sql`insert into app_org_member (org_id, user_id) values (${org}, ${who})`;
});
after(closeDatabase);

test("it starts off, only administrators have it, and Admisión goes with Salud", async () => {
  const states = await sql`select enabled from app_plugin where id in ('salud', 'salud-admision')`;
  assert.deepEqual(states, [{ enabled: false }, { enabled: false }]);
  const roles = await sql`
    select distinct role_id from app_role_permission where permission_key like 'clinic.%'
      and role_id not in ('admision', 'mira')`;
  assert.deepEqual(roles, [{ role_id: "admin" }]);
  await bad("ada", "clinicReach", {}, /desactivada/);
  await turn("salud-admision", true);
  await bad("ada", "admissionBoard", { orgId: "norte" }, /desactivada/);
  await turn("salud", true);
  assert.deepEqual((await good("ada", "clinicReach")).centres, [
    { id: "norte", name: "norte", institution: "norte" },
  ]);
  assert.equal((await good("uno", "clinicReach")).centres[0].institution, "norte");
  assert.equal((await good("root", "clinicReach")).centres.length, 4);
  await bad("nil", "clinicReach", {}, /permiso/);
});

test("ages, dates of birth, and what is searched", () => {
  assert.deepEqual(ageOn("2026-12-01", "2026-12-30"), { count: 29, unit: "d" });
  assert.deepEqual(ageOn("2025-03-31", "2026-12-30"), { count: 20, unit: "m" });
  assert.deepEqual(ageOn("1990-12-31", "2026-12-30"), { count: 35, unit: "y" });
  for (const born of ["2026-02-30", "2999-01-01", "1800-01-01", "05/03/1984"])
    assert.equal(validBirth(born, "2026-12-30"), false, born);
  assert.deepEqual(searchTerms("Peñá 010-2 05/03/1984"), ["b:1984-03-05", "n:pena", "n:0102"]);
  assert.equal(searchTerms(" a "), null);
  const terms = patientTerms(patient() as never);
  for (const term of searchTerms("elsa inven 01020304x 1984-03-05")!)
    assert.ok(terms.includes(term), term);
});

test("a patient is registered once, with the next number", async () => {
  const data = patient();
  elsa = (await good("ada", "saveClinicPatient", data)).id;
  assert.equal((await good("ada", "saveClinicPatient", data)).id, elsa, "sent twice");
  const { patient: seen } = await good("leo", "clinicPatient", { id: elsa });
  assert.deepEqual([seen.number, seen.version, seen.family], [1, 1, "Inventada Peña"]);
  await bad("leo", "saveClinicPatient", patient(), /rol/);
  await bad("eva", "saveClinicPatient", patient(), /acceso/);
  await assert.rejects(as("ada", "saveClinicPatient", patient({ family: "" })));
  await assert.rejects(as("ada", "saveClinicPatient", patient({ born: "2999-01-01" })));
});

test("the same document is the same patient; one who looks alike is asked about", async () => {
  // Another centre of the same institution, and the document written in another way.
  const same = patient({
    orgId: "norte-uno",
    given: "Otra",
    documents: [{ type: "national", number: "01020304x" }],
    sure: true,
  });
  const answer = await good("uno", "saveClinicPatient", same);
  assert.deepEqual([answer.id, answer.taken, answer.similar[0].id], ["", true, elsa]);
  const twin = patient({
    given: "ELSA ficticia",
    family: "Inventada",
    born: null,
    documents: [{ type: "visa", number: "77" }],
  });
  const asked = await good("ada", "saveClinicPatient", twin);
  assert.deepEqual([asked.id, asked.taken, asked.similar.length], ["", false, 1]);
  const day = patient({
    given: "Elsa",
    family: "Distinta",
    documents: [{ type: "visa", number: "78" }],
  });
  assert.equal((await good("ada", "saveClinicPatient", day)).similar.length, 1, "same birthday");
  const sure = await good("ada", "saveClinicPatient", { ...twin, given: "Berta", sure: true });
  assert.ok(sure.id);
  const [{ n }] = (await sql`select count(*)::int as n from clinic_patient`) as [{ n: number }];
  assert.equal(n, 2);
  // In another institution it is another patient.
  assert.ok((await good("eva", "saveClinicPatient", patient({ orgId: "sur" }))).id);
});

test("found by name, document, date of birth and number, and only in their institution", async () => {
  for (const query of ["elsa", "pena inv", "PEÑA", "0102", "0102-0304", "05/03/1984", "1"])
    assert.deepEqual(await find(query), ["Elsa Ficticia"], query);
  assert.deepEqual((await find("inventada")).sort(), ["Berta", "Elsa Ficticia"]);
  assert.deepEqual(await find("lsa"), []);
  assert.deepEqual(await find("elsa", "uno", "norte-uno"), ["Elsa Ficticia"]);
  await bad("eva", "clinicPatients", { orgId: "norte", query: "elsa" }, /acceso/);
  await bad("eva", "clinicPatient", { id: elsa }, /no está/);
  await bad("ada", "clinicPatient", { id: "nobody" }, /no está/);
});

test("a change keeps what there was, and two at once do not tread on each other", async () => {
  const data = patient({ id: elsa, version: 1, phone: "555 0100", given: "Elisa" });
  await good("ada", "saveClinicPatient", data);
  await bad("ada", "saveClinicPatient", data, /Otra persona/);
  assert.deepEqual(await find("elsa"), []);
  assert.deepEqual(await find("elisa"), ["Elisa"]);
  const versions = await sql`select version from clinic_patient_version where patient_id = ${elsa}`;
  assert.equal(versions.length, 2);
  await bad("ada", "saveClinicPatient", patient({ version: 1 }), /no está/);
});

test("somebody nobody knows is registered too, and later named", async () => {
  const data = patient({ unidentified: true, given: "", family: "", born: null, documents: [] });
  await good("ada", "saveClinicPatient", data);
  // They turn out to be called as somebody who is there: it is asked, and nothing is changed yet.
  const asked = await good("ada", "saveClinicPatient", {
    ...data,
    version: 1,
    unidentified: false,
    documents: [{ type: "passport", number: "N3M0" }],
    given: "Elisa",
    family: "Inventada",
  });
  assert.deepEqual([asked.id, asked.taken, asked.similar.length > 0], ["", false, true]);
  assert.equal((await good("ada", "clinicPatient", { id: data.id })).patient.version, 1);
  await good("ada", "saveClinicPatient", {
    ...data,
    version: 1,
    unidentified: false,
    documents: [{ type: "passport", number: "N3M0" }],
    given: "Nemo",
    family: "Supuesto",
  });
  assert.deepEqual(await find("nemo"), ["Nemo"]);
});

test("the catalogues come when they are asked for, and what is taken out stays where it was", async () => {
  const items = async (...kinds: string[]) =>
    (await good("uno", "clinicCatalog", { orgId: "norte-uno", kinds })).items;
  const written = async () =>
    (await sql<{ kind: string }>`select distinct kind from clinic_catalog order by kind`).map(
      (one) => one.kind,
    );
  assert.equal((await written()).includes("profession"), false, "nothing before it is needed");
  assert.equal((await items("profession")).length, 66);
  assert.ok((await written()).includes("profession") && !(await written()).includes("religion"));
  assert.equal((await items("province")).length, 24);
  assert.ok((await items("country")).some((one: any) => one.name === "Ecuador"));
  const put = (data: object) => good("root", "saveClinicCatalog", { orgId: "norte", ...data });
  const canton = async (name: string, parentId: string) =>
    (await put({ kind: "canton", name, details: { parentId } })).item;
  const quito = await canton("Cantón Inventado", "province-17");
  const same = await canton("Cantón Inventado", "province-01");
  assert.notEqual(quito.code, same.code, "of another province it may be called the same");
  const again = { orgId: "norte", kind: "canton", name: "Cantón Inventado" };
  await bad("root", "saveClinicCatalog", again, /de cuál/);
  await bad(
    "root",
    "saveClinicCatalog",
    { ...again, details: { parentId: "province-17" } },
    /ese nombre/,
  );

  const data = patient({
    documents: [{ type: "national", number: "CAT-1" }],
    given: "Rosa",
    family: "Catalogada",
    born: "1990-01-01",
    more: { civil: "civil-02", birthProvince: "province-17", birthCanton: quito.id },
    contacts: [{ name: "Alguien", relation: "Madre", phone: "1", address: "" }, { name: "" }],
  });
  const { id } = await good("ada", "saveClinicPatient", data);
  await put({ ...quito, active: false });
  const { patient: seen } = await good("ada", "clinicPatient", { id });
  assert.deepEqual([seen.more.birthCanton, seen.contacts.length], [quito.id, 1]);
  const gone = (await items("canton")).find((one: any) => one.id === quito.id);
  assert.deepEqual([gone.active, gone.name], [false, "Cantón Inventado"]);
  // It is still theirs when something else is changed.
  await good("ada", "saveClinicPatient", { ...data, version: 1, given: "Rosalía" });
  await put({ ...quito, active: true });
  await bad(
    "ada",
    "saveClinicPatient",
    { ...data, version: 2, more: { civil: "province-17" } },
    /catálogo/,
  );
  await assert.rejects(as("ada", "saveClinicPatient", { ...data, more: { nada: "1" } }));
  await bad("ada", "saveClinicPatient", { ...data, version: 2, more: { travel: "x" } }, /Revisa/);
});

test("an institution says what it asks for, and who is there already stays as they are", async () => {
  const ask = (required: string[]) =>
    good("root", "saveClinicRequired", { orgId: "norte", required });
  await bad("ada", "saveClinicRequired", { orgId: "norte", required: [] }, /rol/);
  await assert.rejects(as("root", "saveClinicRequired", { orgId: "norte", required: ["given"] }));
  const one = (more: object = {}) =>
    patient({
      given: "Obdulia",
      family: "Obligada",
      born: "1970-01-01",
      documents: [{ type: "national", number: "OBL-1" }],
      ...more,
    });
  const before = one();
  const { id } = await good("ada", "saveClinicPatient", before);
  await ask(["civil", "contacts", "birthPlace", "repGiven"]);
  // The other centre of the institution has the same rule, and another institution its own.
  assert.deepEqual((await good("uno", "clinicCatalog", { orgId: "norte-uno" })).required, [
    "civil",
    "birthPlace",
    "repGiven",
    "contacts",
  ]);
  assert.deepEqual((await good("eva", "clinicCatalog", { orgId: "sur" })).required, []);
  assert.equal((await good("ada", "clinicPatient", { id })).patient.given, "Obdulia");
  const change = { ...before, version: 1, phone: "2" };
  await bad("ada", "saveClinicPatient", change, /obligatorios/);
  // What makes no sense for them is not asked: they are of the country, and not a child.
  const whole = {
    ...change,
    more: { civil: "civil-01" },
    contacts: [{ name: "Alguien", relation: "Madre" }],
  };
  await good("ada", "saveClinicPatient", whole);
  await bad(
    "ada",
    "saveClinicPatient",
    { ...whole, version: 2, born: "2025-01-01" },
    /obligatorios/,
  );
  // Nothing is asked of whoever nobody knows.
  await good("ada", "saveClinicPatient", {
    ...one({ id: randomUUID(), unidentified: true, given: "", family: "", documents: [] }),
  });
  await ask([]);
  await good("ada", "saveClinicPatient", { ...change, version: 2 });
  await assert.rejects(as("ada", "saveClinicPatient", one({ documents: [] })), "always identified");
});

test("what was written before there were tabs is read as it is now", () => {
  const read = readPatientData(
    JSON.stringify({ given: "A", contactName: "B", contactRelation: "Madre", contactPhone: "" }),
  );
  assert.deepEqual(read.contacts, [{ name: "B", relation: "Madre", phone: "", address: "" }]);
  assert.deepEqual([read.more, "contactName" in read], [{}, false]);
});

test("they come, are cared for and go, one step at a time", async () => {
  await bad(
    "ada",
    "saveClinicCatalog",
    { orgId: "norte", kind: "service", name: "Medicina" },
    /rol/,
  );
  service = (
    await good("root", "saveClinicCatalog", { orgId: "norte", kind: "service", name: "Medicina" })
  ).item.id;
  await bad(
    "root",
    "saveClinicCatalog",
    { orgId: "norte", kind: "service", name: "medicina" },
    /Ya hay/,
  );
  const arrival = {
    id: randomUUID(),
    orgId: "norte",
    patientId: elsa,
    serviceId: service,
    kind: "ambulatory",
    reason: "Dolor inventado",
  };
  await good("ada", "recordClinicArrival", arrival);
  await good("ada", "recordClinicArrival", arrival);
  await bad("ada", "recordClinicArrival", { ...arrival, id: randomUUID() }, /ya está en ese/);
  await bad("leo", "recordClinicArrival", { ...arrival, id: randomUUID() }, /rol/);
  await bad("leo", "admissionBoard", { orgId: "norte" }, /rol/);
  await bad("eva", "recordClinicArrival", { ...arrival, orgId: "sur" }, /no está/);
  const [nemo] = (await good("ada", "clinicPatients", { orgId: "norte", query: "nemo" })).patients;
  await good("ada", "recordClinicArrival", {
    ...arrival,
    id: randomUUID(),
    patientId: nemo.id,
    kind: "emergency",
  });
  const { waiting } = await good("ada", "admissionBoard", { orgId: "norte" });
  assert.deepEqual(
    waiting.map((one: any) => [one.patient.given, one.reason, one.service]),
    [
      ["Nemo", "Dolor inventado", "Medicina"],
      ["Elisa", "Dolor inventado", "Medicina"],
    ],
  );
  const step = (status: string, who = "ada") =>
    as(who, "moveClinicEncounter", { id: arrival.id, status });
  assert.match((await step("finished")).error, /Otra persona/);
  assert.match((await step("in-progress", "eva")).error, /no está/);
  assert.equal((await step("in-progress")).ok, true);
  assert.match((await step("cancelled")).error, /Otra persona/);
  await bad(
    "root",
    "saveClinicCatalog",
    { id: service, orgId: "norte", kind: "service", name: "Medicina", active: false },
    /todavía tiene/,
  );
  assert.equal((await step("finished")).ok, true);
  const { encounters } = await good("ada", "patientEncounters", { id: elsa });
  assert.equal(encounters[0].status, "finished");
  assert.ok(encounters[0].startedAt && encounters[0].endedAt);
  // Once out, they may come again.
  await good("ada", "recordClinicArrival", { ...arrival, id: randomUUID() });
});

test("the admissions: those here now or all, found by their patient, a page at a time", async () => {
  const board = async (more: object = {}, who = "ada") =>
    good(who, "admissionBoard", { orgId: "norte", ...more });
  const of = (answer: any) => answer.waiting.map((one: any) => one.patient.given).sort();
  assert.deepEqual(of(await board()), ["Elisa", "Nemo"]);
  assert.deepEqual(of(await board({ all: true })), ["Elisa", "Elisa", "Nemo"]);
  assert.deepEqual(of(await board({ all: true, query: "0102-03" })), ["Elisa", "Elisa"]);
  assert.deepEqual(of(await board({ query: "1" })), ["Elisa"], "by their number");
  assert.deepEqual(of(await board({ query: "nadie" })), []);
  assert.deepEqual(of(await board({ page: 1 })), []);
  await bad("eva", "admissionBoard", { orgId: "norte", all: true }, /acceso/);
  const numbers = async (order: string) =>
    (await good("ada", "clinicPatients", { orgId: "norte", order })).patients.map(
      (one: any) => one.number,
    );
  assert.deepEqual(await numbers("number"), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(await numbers("-number"), [6, 5, 4, 3, 2, 1]);
  await assert.rejects(numbers("data"));
});

test("what an admission says is changed while it goes on, and what it said is kept", async () => {
  const { waiting } = await good("ada", "admissionBoard", { orgId: "norte", query: "elisa" });
  const id = waiting[0].id;
  const read = () => good("ada", "clinicEncounter", { id });
  const first = await read();
  assert.deepEqual(
    [first.admission.patient.given, first.admission.reason, first.orgId, first.events.length],
    ["Elisa", "Dolor inventado", "norte", 1],
  );
  const change = {
    id,
    seq: first.events[0].seq,
    serviceId: service,
    kind: "emergency",
    reason: "Dolor en otra parte",
  };
  await bad("leo", "clinicEncounter", { id }, /rol/);
  await bad("eva", "clinicEncounter", { id }, /no está/);
  await bad("leo", "changeClinicEncounter", change, /rol/);
  await bad("eva", "changeClinicEncounter", change, /no está/);
  await bad("ada", "changeClinicEncounter", { ...change, serviceId: "x" }, /servicio/);
  await good("ada", "changeClinicEncounter", change);
  await bad("ada", "changeClinicEncounter", change, /Otra persona/);
  const now = await read();
  assert.deepEqual(
    [now.admission.kind, now.admission.reason, now.events[0].status, now.admission.status],
    ["emergency", "Dolor en otra parte", "changed", "arrived"],
  );
  const [{ before }] = (await sql`
    select before from clinic_encounter_event where seq = ${now.events[0].seq}`) as any;
  assert.ok(before);
  assert.equal(before.includes("Dolor"), false);
  const ended = (await good("ada", "patientEncounters", { id: elsa })).encounters.at(-1);
  const { events } = await good("ada", "clinicEncounter", { id: ended.id });
  await bad(
    "ada",
    "changeClinicEncounter",
    { ...change, id: ended.id, seq: events[0].seq },
    /terminó/,
  );
});

test("who saw a patient is written, shown to whoever supervises, and stays", async () => {
  const before = (await accesses(elsa)).length;
  await good("leo", "clinicPatient", { id: elsa });
  const log = await accesses(elsa);
  assert.deepEqual([log.length, log.at(-1)], [before + 1, { action: "open", actor_id: "leo" }]);
  await bad("ada", "clinicAccesses", { id: elsa }, /rol/);
  const shown = (await good("root", "clinicAccesses", { id: elsa })).accesses;
  assert.equal(shown[0].action, "open");
  for (const table of ["clinic_access", "clinic_patient_version", "clinic_encounter_event"])
    for (const text of [`delete from ${table}`, `update ${table} set at = 0`])
      await assert.rejects(sql.query(text), /only added to/);
});

test("nothing of a patient is in the database as it is, nor in the activity", async () => {
  const rows = await sql<{ name: string }>`
    select tablename as name from pg_tables where schemaname = 'public'`;
  for (const { name } of rows) {
    const [{ all }] = (await sql.query(
      `select coalesce(string_agg(t::text, ' '), '') as all from "${name}" t`,
    )) as [{ all: string }];
    for (const secret of [
      "Inventada",
      "inventada",
      "Elisa",
      "Nemo",
      "Dolor",
      "1984-03-05",
      "555 0100",
      "0102",
    ])
      assert.equal(all.includes(secret), false, `${secret} in ${name}`);
  }
});

test("the key of the installation changes, and the patients still open and are found", async () => {
  try {
    process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS = KEY;
    process.env.GRAFITO_ENCRYPTION_KEY = "another-key-only-for-these-tests-0123456789";
    await rotation.rotateSecrets(sql);
    delete process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS;
    assert.deepEqual(await find("elisa"), ["Elisa"]);
  } finally {
    delete process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS;
  }
  crypto.setKeyMismatch(true);
  await bad("ada", "clinicPatients", { orgId: "norte" }, /clave de cifrado/);
  crypto.setKeyMismatch(false);
});

test("without Admisión the patients are there; without Salud, nothing", async () => {
  await turn("salud-admision", false);
  await good("ada", "clinicPatient", { id: elsa });
  await bad("ada", "saveClinicPatient", patient(), /desactivada/);
  await turn("salud", false);
  await bad("ada", "clinicPatient", { id: elsa }, /desactivada/);
  await turn("salud", true);
  await turn("salud-admision", true);
  assert.equal((await good("ada", "patientEncounters", { id: elsa })).encounters.length, 2);
});

test("an organization with patients is not deleted, not even from above; an empty one is", async () => {
  const remove = (id: string) => orgs.deleteOrgFn!({ as: "root", data: { id } });
  assert.match((await remove("norte")).error, /pacientes/);
  assert.match((await remove("sur")).error, /pacientes/);
  await good("root", "saveClinicCatalog", { orgId: "vacia", kind: "service", name: "Medicina" });
  assert.equal((await remove("vacia")).ok, true);
});

test("whoever goes leaves what they saw, with their name", async () => {
  await sql`delete from "user" where id = 'leo'`;
  const [left] = await sql<{ name: string }>`
    select min(actor_name) as name from clinic_access where actor_id = 'leo'`;
  assert.ok(left!.name);
});
