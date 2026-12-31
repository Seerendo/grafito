import { randomUUID } from "node:crypto";
import {
  CATALOG_WITHIN,
  SHARED_CATALOGS,
  validHours,
  validZone,
  type CatalogDetails,
  type CatalogItem,
  type CatalogKind,
  WORK_CATALOGS,
} from "@/domain/clinic-agenda";
import { REQUIRABLE } from "@/domain/clinic-fields";
import { standardOf } from "@/domain/clinic-standards";
import { PERMISSION } from "@/domain/permissions";
import { foldText } from "@/domain/search-text";
import type { Sql } from "@/lib/db";
import { logActivity } from "@/server/audit";
import { ClinicError, requireCentre, requireKey, type ClinicContext } from "./door";

/** What a centre chooses from: its services, and the lists of `clinic_catalog`. */
type Row = Omit<CatalogItem, "details"> & { details: string; parent: string };
const itemOf = ({ parent, ...row }: Row): CatalogItem => ({
  ...row,
  active: Boolean(row.active),
  details: {
    ...(JSON.parse(row.details) as CatalogDetails),
    ...(parent ? { parentId: parent } : {}),
  },
});

const ownerOf = (kind: CatalogKind, centre: { id: string; institution: string }) =>
  SHARED_CATALOGS.includes(kind) ? centre.institution : centre.id;

/** What each of them starts with, written the first time it is asked for. */
async function begin(sql: Sql, org: string, asked: readonly CatalogKind[]): Promise<void> {
  // What something is in goes before it.
  const kinds = [...new Set(asked.flatMap(upwards))];
  const rows = await sql<{ kind: CatalogKind }>`
    select distinct kind from clinic_catalog where org_id = ${org}
      and kind = any(string_to_array(${kinds.join()}, ','))
      -- Once these had nothing to begin with, and somebody may have written one by hand.
      and (kind not in ('canton', 'parish') or id like kind || '-%')`;
  const missing = kinds.filter((kind) => !rows.some((one) => one.kind === kind));
  if (!missing.length) return;
  const { CATALOG_START } = await import("./catalog-start");
  const startOf = (kind: CatalogKind) =>
    (CATALOG_START[kind]?.() ?? []).map(({ id, code, name, minutes, parent = "" }) => ({
      id,
      kind,
      code,
      name,
      parent,
      details: JSON.stringify(minutes ? { minutes } : {}),
    }));
  const write = async (start: ReturnType<typeof startOf>) => {
    if (start.length)
      await sql`insert into clinic_catalog (org_id, id, kind, code, name, details, parent_id, created_at)
        select ${org}, id, kind, code, name, details, parent, ${Date.now()}::bigint
        from json_to_recordset(${JSON.stringify(start)}::json)
          as line (id text, kind text, code text, name text, details text, parent text)
        on conflict do nothing`;
  };
  await write(missing.filter((kind) => !CATALOG_WITHIN[kind]).flatMap(startOf));
  for (const kind of missing) {
    const up = CATALOG_WITHIN[kind];
    if (!up) continue;
    // One written by hand is kept, and has inside what the official one would.
    const there = await sql<{ id: string; name: string; parent: string }>`
      select id, name, parent_id as parent from clinic_catalog where org_id = ${org} and kind = ${up}`;
    const ids = new Set(there.map((one) => one.id));
    const official = new Map(startOf(up).map((one) => [one.id, one]));
    const inside = (id: string) => {
      const wanted = official.get(id);
      return ids.has(id) || !wanted
        ? id
        : (there.find(
            (one) =>
              one.parent === wanted.parent && one.name.toLowerCase() === wanted.name.toLowerCase(),
          )?.id ?? id);
    };
    await write(startOf(kind).map((one) => ({ ...one, parent: inside(one.parent) })));
  }
}
const upwards = (kind: CatalogKind): CatalogKind[] => {
  const up = CATALOG_WITHIN[kind];
  return up ? [...upwards(up), kind] : [kind];
};

const BY_NAME = new Intl.Collator("es");

/** Of a centre and its institution, what there is to choose in some catalogues, in use or not. */
export async function catalogOf(
  sql: Sql,
  centre: { id: string; institution: string },
  kinds: readonly CatalogKind[] = WORK_CATALOGS,
  /** Only the parishes of these cantons: there are more than a thousand. */
  cantons?: readonly string[],
): Promise<CatalogItem[]> {
  const shared = kinds.filter((kind) => SHARED_CATALOGS.includes(kind));
  const own = kinds.filter((kind) => !SHARED_CATALOGS.includes(kind) && kind !== "service");
  if (own.length) await begin(sql, centre.id, own);
  if (shared.length) await begin(sql, centre.institution, shared);
  const rows = await sql<Row>`
    select id, 'service' as kind, code, name, not archived as active,
      json_strip_nulls(json_build_object('specialtyId', specialty_id,
        'firstStep', first_step))::text as details, '' as parent
    from clinic_service where org_id = ${centre.id} and ${kinds.includes("service")}
    union all
    select id, kind, code, name, active, details, parent_id as parent from clinic_catalog
    where (org_id = ${centre.id} and kind = any(string_to_array(${own.join()}, ',')))
      or (org_id = ${centre.institution} and kind = any(string_to_array(${shared.join()}, ','))
        and (${!cantons}::boolean or kind <> 'parish'
          or parent_id = any(string_to_array(${(cantons ?? []).join()}, ','))))`;
  return rows
    .map(itemOf)
    .sort((one, other) =>
      one.active === other.active ? BY_NAME.compare(one.name, other.name) : one.active ? -1 : 1,
    );
}

export async function readCatalog(
  context: ClinicContext,
  {
    orgId,
    kinds,
    cantons,
  }: { orgId: string; kinds?: readonly CatalogKind[]; cantons?: readonly string[] },
) {
  const centre = await requireCentre(context, orgId);
  return {
    items: await catalogOf(context.sql, centre, kinds, cantons),
    required: await requiredOf(context.sql, centre.institution),
  };
}

/** What an institution asks of every patient, besides their identification. */
export async function requiredOf(sql: Sql, institution: string): Promise<string[]> {
  const [row] = await sql<{ fields: string }>`
    select required_fields as fields from clinic_institution where org_id = ${institution}`;
  // One that is no longer asked for is not in the list.
  const said = row ? (JSON.parse(row.fields) as string[]) : [];
  return said.filter((key) => REQUIRABLE.includes(key));
}

/**
 * The patients there are stay as they are, and nothing of the database changes with it: what is
 * missing is asked for the next time somebody saves them.
 */
export async function saveRequired(
  context: ClinicContext,
  { orgId, required }: { orgId: string; required: readonly string[] },
) {
  requireKey(context, PERMISSION.clinicManage);
  const { sql, actor } = context;
  const { institution } = await requireCentre(context, orgId);
  const fields = JSON.stringify(REQUIRABLE.filter((key) => required.includes(key)));
  await sql`insert into clinic_institution (org_id, required_fields)
    values (${institution}, ${fields})
    on conflict (org_id) do update set required_fields = excluded.required_fields`;
  await logActivity(sql, {
    actorId: actor.id,
    actorName: actor.name,
    area: "Salud",
    message: "Cambió qué datos de un paciente son obligatorios",
  });
  return { required: JSON.parse(fields) as string[] };
}

export type CatalogInput = {
  id?: string;
  orgId: string;
  kind: CatalogKind;
  /** Without it, one is made from the name. */
  code: string;
  name: string;
  active: boolean;
  details: CatalogDetails;
};

const SOMEBODY = "Todavía tiene citas pendientes.";

export async function saveCatalogItem(context: ClinicContext, input: CatalogInput) {
  requireKey(context, PERMISSION.clinicManage);
  const centre = await requireCentre(context, input.orgId);
  const { sql, actor } = context;
  const { kind, name, active } = input;
  const org = ownerOf(kind, centre);
  const all = await catalogOf(sql, centre, [kind]);
  const had = input.id ? all.find((one) => one.id === input.id) : undefined;
  if (input.id && !had) throw new ClinicError("Eso ya no está en el catálogo.");
  const id = had?.id ?? randomUUID();
  const others = all.filter((one) => one.id !== id);
  const same = (one: string, other: string) => foldText(one) === foldText(other);
  const { parentId = "", ...details } = await cleaned(
    sql,
    org,
    kind,
    input.details,
    had?.details ?? {},
  );
  // Two parishes of different cantons may be called the same.
  if (others.some((one) => same(one.name, name) && (one.details.parentId ?? "") === parentId))
    throw new ClinicError("Ya hay uno con ese nombre.");
  const typed = input.code || had?.code || newCode(kind, name, others);
  const standard = standardOf(kind, typed);
  const code = standard?.code ?? typed;
  // Two lines may be the same for a standard, and not among those of the institution.
  if (!standard && others.some((one) => same(one.code, code)))
    throw new ClinicError("Ya hay uno con ese código.");
  try {
    await sql.transaction(async (tx) => {
      if (had?.active && !active) await requireUnused(tx, org, kind, id);
      if (kind === "service")
        await tx`
          insert into clinic_service (id, org_id, code, name, archived, specialty_id, first_step,
            created_at)
          values (${id}, ${org}, ${code}, ${name}, ${!active}, ${details.specialtyId ?? null},
            ${details.firstStep ?? "nursing"}, ${Date.now()}::bigint)
          on conflict (id) do update set code = excluded.code, name = excluded.name,
            archived = excluded.archived, specialty_id = excluded.specialty_id,
            first_step = excluded.first_step
            where clinic_service.org_id = excluded.org_id`;
      else
        await tx`
          insert into clinic_catalog (org_id, id, kind, code, name, active, details, parent_id, created_at)
          values (${org}, ${id}, ${kind}, ${code}, ${name}, ${active}, ${JSON.stringify(details)},
            ${parentId}, ${Date.now()}::bigint)
          on conflict (org_id, id) do update set code = excluded.code, name = excluded.name,
            active = excluded.active, details = excluded.details, parent_id = excluded.parent_id
            where clinic_catalog.kind = excluded.kind`;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new ClinicError("Ya hay uno con ese nombre o ese código.");
    throw error;
  }
  await logActivity(sql, {
    actorId: actor.id,
    actorName: actor.name,
    area: "Salud",
    message: `Guardó en el catálogo ${had && had.name !== name ? `${had.name} como ` : ""}${name} (${code})${active ? "" : ", eliminado"}`,
  });
  return {
    item: {
      id,
      kind,
      code,
      name,
      active,
      details: { ...details, ...(parentId ? { parentId } : {}) },
    } satisfies CatalogItem,
  };
}

/** Three letters of the name, with a number if they are taken or mean something in a standard. */
function newCode(kind: CatalogKind, name: string, others: readonly CatalogItem[]): string {
  const start =
    (foldText(name).match(/[a-z0-9]/g) ?? []).slice(0, 3).join("").toUpperCase() || "COD";
  const taken = new Set(others.map((one) => one.code.toUpperCase()));
  const free = (code: string) => !taken.has(code) && !standardOf(kind, code);
  if (free(start)) return start;
  for (let count = 2; ; count++) if (free(`${start}${count}`)) return `${start}${count}`;
}

/** Only what is of that kind, and pointing to what is there. */
async function cleaned(
  sql: Sql,
  org: string,
  kind: CatalogKind,
  given: CatalogDetails,
  had: CatalogDetails,
): Promise<CatalogDetails> {
  const details: CatalogDetails = {};
  const within = CATALOG_WITHIN[kind];
  if (within) {
    const [row] = await sql`
      select 1 from clinic_catalog
      where org_id = ${org} and id = ${given.parentId ?? ""} and kind = ${within}`;
    if (!row) throw new ClinicError("Elige de cuál es.");
    details.parentId = given.parentId;
  }
  if ((kind === "service" || kind === "professional") && given.specialtyId) {
    const [row] = await sql<{ active: boolean }>`
      select active from clinic_catalog
      where org_id = ${org} and id = ${given.specialtyId} and kind = 'specialty'`;
    if (!row || (!row.active && had.specialtyId !== given.specialtyId))
      throw new ClinicError("Elige una especialidad que esté en uso.");
    details.specialtyId = given.specialtyId;
  }
  if (kind === "service") details.firstStep = given.firstStep ?? had.firstStep ?? "nursing";
  if (kind === "visit") details.minutes = given.minutes ?? 30;
  if (kind === "professional") {
    const services = await sql<{ id: string }>`
      select id from clinic_service where org_id = ${org}`;
    const known = new Set(services.map((one) => one.id));
    details.serviceIds = [...new Set(given.serviceIds ?? [])].filter((id) => known.has(id));
    details.hours = given.hours ?? [];
    details.zone = given.zone ?? "UTC";
    if (!validHours(details.hours)) throw new ClinicError("Revisa el horario: se pisa o no acaba.");
    if (!validZone(details.zone)) throw new ClinicError("No se pudo completar.");
  }
  return details;
}

/** What is still needed is not put out of use. What is past keeps saying it. */
async function requireUnused(tx: Sql, org: string, kind: CatalogKind, id: string): Promise<void> {
  if (kind === "specialty") {
    const [used] = await tx`
      select 1 from clinic_service where org_id = ${org} and specialty_id = ${id} and not archived
      union all
      select 1 from clinic_catalog where org_id = ${org} and kind = 'professional' and active
        and details::json->>'specialtyId' = ${id} limit 1`;
    if (used) throw new ClinicError("Todavía hay servicios o profesionales de esa especialidad.");
    return;
  }
  // What is of a patient is sealed: nobody can tell who has it, and whoever does keeps it.
  if (SHARED_CATALOGS.includes(kind)) return;
  const [waiting] = await tx`
    select 1 from clinic_appointment where org_id = ${org} and status = 'booked'
      and starts_at > ${Date.now()}::bigint
      and ${id} in (service_id, professional_id, room_id, visit_id) limit 1`;
  if (waiting) throw new ClinicError(SOMEBODY);
}
