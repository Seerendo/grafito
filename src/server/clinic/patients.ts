import {
  documentKey,
  fullName,
  patientTerms,
  readPatientData,
  searchTerms,
  type ClinicAccess,
  type Patient,
  type PatientData,
  type PatientOrder,
  type Relative,
} from "@/domain/clinic";
import {
  KIN,
  missingIn,
  ofPerson,
  PATIENT_FIELDS,
  saidOf,
  validSaid,
} from "@/domain/clinic-fields";
import { foldText } from "@/domain/search-text";
import { PERMISSION } from "@/domain/permissions";
import type { Sql } from "@/lib/db";
import { nudgeGraph } from "@/server/graph/nudge";
import { catalogOf, requiredOf } from "./catalog";
import { centresOf, ClinicError, requireCentre, requireKey, wasSeen } from "./door";
import type { ClinicContext } from "./door";
import { digester, newKey, openKey, seal, sealKey, unseal, type PatientKey } from "./seal";

const PAGE = 50;
const GONE = "Ese paciente no está.";

export type PatientRow = {
  id: string;
  org: string;
  number: unknown;
  version: unknown;
  key: string;
  data: string;
  created: unknown;
  updated: unknown;
};
type Row = PatientRow;
const numberOf = (row: Pick<Row, "number">) => (row.number === null ? null : Number(row.number));
export const patientOf = (row: Row): Patient => {
  const data = readPatientData(unseal(openKey(row.id, row.key), "data", row.data));
  return {
    ...data,
    id: row.id,
    number: numberOf(row),
    version: Number(row.version),
    createdAt: Number(row.created),
    updatedAt: Number(row.updated),
  };
};
export const lines = (values: readonly string[]) => values.join("\n");

/** Of an institution, those that have every term. */
async function having(sql: Sql, org: string, digests: string[], most: number): Promise<Row[]> {
  return sql<Row>`
    select p.id, p.org_id as org, p.number, p.version, p.key, p.data,
      p.created_at as created, p.updated_at as updated
    from clinic_patient p
    where p.org_id = ${org} and p.id in (
      select t.patient_id from clinic_patient_term t
      where t.digest = any(string_to_array(${lines(digests)}, E'\\n'))
      group by t.patient_id having count(*) = ${digests.length})
    order by p.updated_at desc, p.id limit ${most}`;
}

/** What is written to look for a patient: the digests they must have, and the number it may be. */
export async function searchFor(sql: Sql, institution: string, text: string) {
  const digest = await digester(sql, institution);
  return {
    digests: (searchTerms(text) ?? []).map(digest),
    // A number alone is also that of a record.
    number: /^\d{1,12}$/.test(text) ? text : null,
  };
}

/** Of `p`, the ones that match; what it is given are the places of its values in the query. */
export const matches = (number: string, count: string, digests: string) =>
  `(p.number = ${number}::bigint or (${count}::int > 0 and p.id in (
     select t.patient_id from clinic_patient_term t
     where t.digest = any(string_to_array(${digests}, E'\\n'))
     group by t.patient_id having count(*) = ${count}::int)))`;

const ORDERS: Record<PatientOrder, string> = {
  "-updated": "p.updated_at desc",
  updated: "p.updated_at",
  number: "p.number nulls last",
  "-number": "p.number desc nulls last",
};

export async function findPatients(
  context: ClinicContext,
  {
    orgId,
    query,
    order = "-updated",
    page = 0,
    people = false,
  }: {
    orgId: string;
    query: string;
    order?: PatientOrder;
    page?: number;
    /** Everybody, and not only the patients. */
    people?: boolean;
  },
) {
  const { sql, actor } = context;
  const { institution } = await requireCentre(context, orgId);
  const text = query.trim();
  const { digests, number } = text
    ? await searchFor(sql, institution, text)
    : { digests: [], number: null };
  if (text && !digests.length && !number) return { patients: [], more: false };
  const rows = await sql.query<Row>(
    `select p.id, p.org_id as org, p.number, p.version, p.key, p.data,
       p.created_at as created, p.updated_at as updated
     from clinic_patient p where p.org_id = $1 ${people ? "" : "and p.number is not null"} ${
       text ? `and ${matches("$4", "$5", "$6")}` : ""
     }
     order by ${text ? "(p.number = $4::bigint) is true desc, " : ""}${ORDERS[order]}, p.id
     limit $2::int offset $3::int`,
    [institution, PAGE + 1, page * PAGE, ...(text ? [number, digests.length, lines(digests)] : [])],
  );
  const patients = rows.slice(0, PAGE).map(patientOf);
  if (patients.length)
    await wasSeen(sql, actor, { orgId, action: text ? "search" : "list", shown: patients.length });
  return { patients, more: rows.length > PAGE };
}

/** A patient of an institution this person works in, with their key. */
export async function patientFor(
  context: ClinicContext,
  id: string,
  tx: Sql = context.sql,
): Promise<{ row: Row; key: PatientKey; orgId: string }> {
  const [row] = await tx<Row>`
    select id, org_id as org, number, version, key, data, created_at as created,
      updated_at as updated
    from clinic_patient where id = ${id}`;
  const centre = row && (await centresOf(context)).find((one) => one.institution === row.org);
  if (!row || !centre) throw new ClinicError(GONE);
  return { row, key: openKey(row.id, row.key), orgId: centre.id };
}

export async function readPatient(context: ClinicContext, id: string) {
  const { row, orgId } = await patientFor(context, id);
  await wasSeen(context.sql, context.actor, { orgId, patientId: id, action: "open" });
  const patient = patientOf(row);
  return { patient, kin: await relativesOf(context.sql, id), institution: row.org, orgId };
}

/** Those of their family that are somebody here. */
async function relativesOf(sql: Sql, id: string): Promise<Relative[]> {
  const rows = await sql<Row>`
    select distinct p.id, p.org_id as org, p.number, p.version, p.key, p.data,
      p.created_at as created, p.updated_at as updated
    from clinic_kin k join clinic_patient p on p.id = k.relative_id where k.person_id = ${id}`;
  return rows.map((row) => {
    const one = patientOf(row);
    return { id: one.id, number: one.number, name: fullName(one) };
  });
}

export async function readAccesses(context: ClinicContext, id: string) {
  requireKey(context, PERMISSION.clinicSupervise);
  await patientFor(context, id);
  const rows = await context.sql<ClinicAccess>`
    select seq, action, actor_name as actor, at from clinic_access where patient_id = ${id}
    order by seq desc limit 100`;
  return { accesses: rows.map((row) => ({ ...row, seq: Number(row.seq), at: Number(row.at) })) };
}

export type PatientInput = PatientData & {
  /** Made by who sends it: the same one twice is one patient. */
  id: string;
  /** Of one that is there already, the one that was seen. */
  version?: number;
  orgId: string;
  /** It was told of the ones that look alike, and it is another person. */
  sure: boolean;
  /** By the form of a person: nobody is made a patient with it. */
  person: boolean;
};

const taken = (error: unknown) => (error as { code?: string }).code === "23505";

export async function savePatient(
  context: ClinicContext,
  { id, version, orgId, sure, person, ...given }: PatientInput,
) {
  requireKey(context, PERMISSION.clinicRegister);
  const { sql, actor } = context;
  const { institution } = await requireCentre(context, orgId, "salud-admision");
  const digest = await digester(sql, institution);
  // The same one written twice in a form is one.
  const types = await catalogOf(sql, { id: orgId, institution }, ["document"]);
  const documents = given.documents
    .filter(
      (one, index, all) =>
        documentKey(one.number) &&
        all.findIndex((other) => other.type === one.type && same(other.number, one.number)) ===
          index,
    )
    .map(({ type, number }) => {
      const known = types.find((one) => one.id === type);
      if (!known) throw new ClinicError("Elige un tipo de documento que esté en uso.");
      return { type, number, name: known.name, code: known.code };
    });
  const more = Object.fromEntries(Object.entries(given.more).filter(([, said]) => said));
  const contacts = given.contacts.filter((one) => one.name || one.phone);
  const data: PatientData = { ...given, documents, contacts, more };
  if (PATIENT_FIELDS.some((field) => !validSaid(field, saidOf(data, field))))
    throw new ClinicError("Revisa los datos del paciente.");
  const [was] = await sql<{ number: unknown }>`
    select number from clinic_patient where id = ${id} and org_id = ${institution}`;
  // Nobody stops being a patient, so what is asked of them does not depend on the form.
  const patient = !person || (was !== undefined && was.number !== null);
  if (data.unidentified && !patient) throw new ClinicError("Revisa los datos del paciente.");
  const required = patient ? await requiredOf(sql, institution) : [];
  if (
    (patient && !data.unidentified && !documents.length) ||
    missingIn(data, person ? ofPerson(required) : required).length
  )
    throw new ClinicError("Faltan datos obligatorios.");
  await requireChoices(sql, { id: orgId, institution }, more);
  const papers = documents.map((one) => digest(`d:${one.type}:${documentKey(one.number)}`));
  const text = JSON.stringify(data);
  const now = Date.now();
  try {
    const saved = await sql.transaction(async (tx) => {
      await tx`insert into clinic_institution (org_id) values (${institution}) on conflict do nothing`;
      // One after another in an institution: numbers follow, and two do not register the same.
      const [book] = await tx<{ last: unknown }>`
        select last_number as last from clinic_institution where org_id = ${institution} for update`;
      const [had] = await tx<Row>`
        select id, org_id as org, number, version, key, data, created_at as created,
      updated_at as updated
    from clinic_patient where id = ${id}`;
      if (had && had.org !== institution) throw new ClinicError(GONE);
      if (!version && had) return { id, similar: [] as Patient[], taken: false };
      if (version && !had) throw new ClinicError(GONE);
      if (had && Number(had.version) !== version)
        throw new ClinicError("Otra persona cambió estos datos. Ábrelos de nuevo.");
      const [other] = papers.length
        ? await tx<Row>`
            select p.id, p.org_id as org, p.number, p.version, p.key, p.data,
              p.created_at as created, p.updated_at as updated
            from clinic_patient_document d join clinic_patient p on p.id = d.patient_id
            where d.org_id = ${institution} and d.patient_id <> ${id}
              and d.digest = any(string_to_array(${lines(papers)}, E'\\n')) limit 1`
        : [];
      if (other) {
        await wasSeen(tx, actor, { orgId, patientId: other.id, action: "match" });
        return { id: "", similar: [patientOf(other)], taken: true };
      }
      // Whoever nobody knew may have been a patient already: when they are named, it is asked too.
      const named = had && patientOf(had).unidentified && !data.unidentified;
      if ((!had || named) && !sure) {
        const similar = (await alike(tx, institution, data, digest)).filter((one) => one.id !== id);
        if (similar.length) {
          await wasSeen(tx, actor, { orgId, action: "search", shown: similar.length });
          return { id: "", similar, taken: false };
        }
      }
      const kin = await requireKin(tx, institution, id, more, had && patientOf(had).more);
      const key = had ? openKey(id, had.key) : newKey(id);
      const sealed = seal(key, "data", text);
      const next = had ? Number(had.version) + 1 : 1;
      const enrols = !person && (!had || numberOf(had) === null);
      const number = enrols ? Number(book!.last) + 1 : had ? numberOf(had) : null;
      if (enrols)
        await tx`update clinic_institution set last_number = ${number}::bigint
          where org_id = ${institution}`;
      if (had)
        await tx`update clinic_patient set data = ${sealed}, version = ${next},
          number = ${number}::bigint, updated_at = ${now}::bigint where id = ${id}`;
      else
        await tx`
          insert into clinic_patient (id, org_id, number, key, data, created_at, updated_at)
          values (${id}, ${institution}, ${number}::bigint, ${sealKey(key)}, ${sealed},
            ${now}::bigint, ${now}::bigint)`;
      await keepKin(tx, id, kin);
      await tx`
        insert into clinic_patient_version (patient_id, version, data, actor_id, actor_name, at)
        values (${id}, ${next}, ${seal(key, `version:${next}`, text)}, ${actor.id}, ${actor.name},
          ${now}::bigint)`;
      await tx`delete from clinic_patient_document where patient_id = ${id}`;
      await tx`delete from clinic_patient_term where patient_id = ${id}`;
      if (papers.length)
        await tx`insert into clinic_patient_document (org_id, digest, patient_id)
          select ${institution}, digest, ${id}
          from unnest(string_to_array(${lines(papers)}, E'\\n')) digest`;
      const terms = patientTerms(data).map(digest);
      if (terms.length)
        await tx`insert into clinic_patient_term (patient_id, digest)
          select ${id}, digest from unnest(string_to_array(${lines(terms)}, E'\\n')) digest`;
      const action = enrols ? "create" : had ? "change" : "person";
      await wasSeen(tx, actor, { orgId, patientId: id, action });
      return { id, similar: [] as Patient[], taken: false };
    });
    nudgeGraph("clinic");
    return saved;
  } catch (error) {
    if (taken(error)) throw new ClinicError("Ese documento ya es de otra persona.");
    throw error;
  }
}

/** What says that it is of a catalogue is there; one that is out of use stays where it was. */
async function requireChoices(
  sql: Sql,
  centre: { id: string; institution: string },
  more: Record<string, string>,
) {
  const chosen = PATIENT_FIELDS.flatMap(({ key, catalog }) =>
    catalog && more[key] ? [{ id: more[key], kind: catalog }] : [],
  );
  if (!chosen.length) return;
  const items = await catalogOf(
    sql,
    centre,
    [...new Set(chosen.map(({ kind }) => kind))],
    chosen.filter(({ kind }) => kind === "canton").map(({ id }) => id),
  );
  const there = new Set(items.map(({ id, kind }) => `${kind} ${id}`));
  if (chosen.some(({ id, kind }) => !there.has(`${kind} ${id}`)))
    throw new ClinicError("Elige algo que esté en el catálogo.");
}

type Kin = { kind: (typeof KIN)[number]; id: string };
/** Their family: persons of the same institution, and nobody above themselves. */
async function requireKin(
  tx: Sql,
  institution: string,
  id: string,
  more: Record<string, string>,
  had: Record<string, string> = {},
): Promise<Kin[]> {
  // Once it was only a name, and whoever has one keeps it.
  const kin = KIN.flatMap((kind) =>
    more[kind] && (more[kind] !== had[kind] || UUID.test(more[kind]))
      ? [{ kind, id: more[kind] }]
      : [],
  );
  if (!kin.length) return [];
  const ids = [...new Set(kin.map((one) => one.id))];
  const there = await tx`
    select 1 from clinic_patient where org_id = ${institution} and id <> ${id}
      and id = any(string_to_array(${lines(ids)}, E'\\n'))`;
  if (there.length !== ids.length) throw new ClinicError("Elige a alguien que esté en Personas.");
  const parents = kin.filter(({ kind }) => kind !== "spouse").map((one) => one.id);
  const [below] = await tx`
    with recursive above(id) as (
      select unnest(string_to_array(${lines(parents)}, E'\\n'))
      union select k.relative_id from clinic_kin k join above a on a.id = k.person_id
        where k.kind <> 'spouse')
    select 1 from above where id = ${id}`;
  if (below) throw new ClinicError("Nadie puede ser antepasado de sí mismo: revisa la familia.");
  return kin;
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function keepKin(tx: Sql, id: string, kin: readonly Kin[]): Promise<void> {
  const had = await tx<Kin>`select kind, relative_id as id from clinic_kin where person_id = ${id}`;
  const said = (list: readonly Kin[]) =>
    list
      .map((one) => `${one.kind} ${one.id}`)
      .sort()
      .join();
  if (said(had) === said(kin)) return;
  await tx`delete from clinic_kin where person_id = ${id}`;
  for (const one of kin)
    await tx`insert into clinic_kin (person_id, kind, relative_id)
      values (${id}, ${one.kind}, ${one.id})`;
}

const same = (one: string, other: string) => documentKey(one) === documentKey(other);

/** Who may be the same person: the same name, or part of it and the same day of birth. */
async function alike(
  tx: Sql,
  institution: string,
  data: PatientData,
  digest: (term: string) => string,
): Promise<Patient[]> {
  const names = patientTerms({ ...data, documents: [], born: null }).filter((one) =>
    one.startsWith("w:"),
  );
  const found = new Map<string, Patient>();
  const add = (rows: Row[]) => rows.forEach((row) => found.set(row.id, patientOf(row)));
  if (names.length) add(await having(tx, institution, names.map(digest), 5));
  if (data.born) {
    const wanted = new Set(foldText(fullName(data)).split(/\s+/));
    const rows = await having(tx, institution, [digest(`b:${data.born}`)], 200);
    add(
      rows.filter((row) =>
        foldText(fullName(patientOf(row)))
          .split(/\s+/)
          .some((word) => word.length > 2 && wanted.has(word)),
      ),
    );
  }
  return [...found.values()].slice(0, 5);
}
