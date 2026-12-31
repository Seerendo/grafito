import { randomUUID } from "node:crypto";
import {
  CATALOG_START,
  SHARED_CATALOGS,
  validHours,
  validZone,
  type CatalogDetails,
  type CatalogItem,
  type CatalogKind,
} from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { foldText } from "@/domain/search-text";
import type { Sql } from "@/lib/db";
import { logActivity } from "@/server/audit";
import { ClinicError, requireCentre, requireKey, type ClinicContext } from "./door";

/** What a centre chooses from: its services, and the lists of `clinic_catalog`. */
type Row = Omit<CatalogItem, "details"> & { details: string };
const itemOf = (row: Row): CatalogItem => ({
  ...row,
  active: Boolean(row.active),
  details: JSON.parse(row.details) as CatalogDetails,
});

const ownerOf = (kind: CatalogKind, centre: { id: string; institution: string }) =>
  SHARED_CATALOGS.includes(kind) ? centre.institution : centre.id;

/** What it starts with, the first time it is asked for. */
async function begin(sql: Sql, org: string, kinds: readonly CatalogKind[]): Promise<void> {
  for (const kind of kinds) {
    const start = CATALOG_START[kind];
    if (!start) continue;
    const [had] = await sql`
      select 1 from clinic_catalog where org_id = ${org} and kind = ${kind} limit 1`;
    if (had) continue;
    for (const { id, code, name, minutes } of start)
      await sql`insert into clinic_catalog (org_id, id, kind, code, name, details, created_at)
        values (${org}, ${id}, ${kind}, ${code}, ${name},
          ${JSON.stringify(minutes ? { minutes } : {})}, ${Date.now()}::bigint)
        on conflict do nothing`;
  }
}

/** Of a centre and its institution, everything there is to choose, in use or not. */
export async function catalogOf(
  sql: Sql,
  centre: { id: string; institution: string },
): Promise<CatalogItem[]> {
  await begin(sql, centre.id, ["visit"]);
  await begin(sql, centre.institution, SHARED_CATALOGS);
  const rows = await sql<Row>`
    select id, 'service' as kind, code, name, not archived as active,
      case when specialty_id is null then '{}'
        else json_build_object('specialtyId', specialty_id)::text end as details
    from clinic_service where org_id = ${centre.id}
    union all
    select id, kind, code, name, active, details from clinic_catalog
    where (org_id = ${centre.id} and kind not in ('document', 'relation'))
      or (org_id = ${centre.institution} and kind in ('document', 'relation'))`;
  return rows
    .map(itemOf)
    .sort((one, other) =>
      one.active === other.active ? one.name.localeCompare(other.name, "es") : one.active ? -1 : 1,
    );
}

export async function readCatalog(context: ClinicContext, orgId: string) {
  const centre = await requireCentre(context, orgId);
  return { items: await catalogOf(context.sql, centre) };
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
  const all = (await catalogOf(sql, centre)).filter((one) => one.kind === kind);
  const had = input.id ? all.find((one) => one.id === input.id) : undefined;
  if (input.id && !had) throw new ClinicError("Eso ya no está en el catálogo.");
  const id = had?.id ?? randomUUID();
  const others = all.filter((one) => one.id !== id);
  const same = (one: string, other: string) => foldText(one) === foldText(other);
  if (others.some((one) => same(one.name, name)))
    throw new ClinicError("Ya hay uno con ese nombre.");
  const code = input.code || had?.code || newCode(name, others);
  if (others.some((one) => same(one.code, code)))
    throw new ClinicError("Ya hay uno con ese código.");
  const details = await cleaned(sql, org, kind, input.details, had?.details ?? {});
  try {
    await sql.transaction(async (tx) => {
      if (had?.active && !active) await requireUnused(tx, org, kind, id);
      if (kind === "service")
        await tx`
          insert into clinic_service (id, org_id, code, name, archived, specialty_id, created_at)
          values (${id}, ${org}, ${code}, ${name}, ${!active}, ${details.specialtyId ?? null},
            ${Date.now()}::bigint)
          on conflict (id) do update set code = excluded.code, name = excluded.name,
            archived = excluded.archived, specialty_id = excluded.specialty_id
            where clinic_service.org_id = excluded.org_id`;
      else
        await tx`
          insert into clinic_catalog (org_id, id, kind, code, name, active, details, created_at)
          values (${org}, ${id}, ${kind}, ${code}, ${name}, ${active}, ${JSON.stringify(details)},
            ${Date.now()}::bigint)
          on conflict (org_id, id) do update set code = excluded.code, name = excluded.name,
            active = excluded.active, details = excluded.details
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
    message: `Guardó en el catálogo ${had && had.name !== name ? `${had.name} como ` : ""}${name} (${code})${active ? "" : ", fuera de uso"}`,
  });
  return { item: { id, kind, code, name, active, details } satisfies CatalogItem };
}

/** Three letters of the name, with a number if they are taken. */
function newCode(name: string, others: readonly CatalogItem[]): string {
  const start =
    (foldText(name).match(/[a-z0-9]/g) ?? []).slice(0, 3).join("").toUpperCase() || "COD";
  const taken = new Set(others.map((one) => one.code.toUpperCase()));
  if (!taken.has(start)) return start;
  for (let count = 2; ; count++) if (!taken.has(`${start}${count}`)) return `${start}${count}`;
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
  if ((kind === "service" || kind === "professional") && given.specialtyId) {
    const [row] = await sql<{ active: boolean }>`
      select active from clinic_catalog
      where org_id = ${org} and id = ${given.specialtyId} and kind = 'specialty'`;
    if (!row || (!row.active && had.specialtyId !== given.specialtyId))
      throw new ClinicError("Elige una especialidad que esté en uso.");
    details.specialtyId = given.specialtyId;
  }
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
  if (kind === "document" || kind === "relation") return;
  if (kind === "service") {
    const [busy] = await tx`
      select 1 from clinic_encounter where service_id = ${id}
        and status in ('arrived', 'triaged', 'in-progress', 'onleave') limit 1`;
    if (busy) throw new ClinicError("Ese servicio todavía tiene pacientes.");
  }
  const [waiting] = await tx`
    select 1 from clinic_appointment where org_id = ${org} and status = 'booked'
      and starts_at > ${Date.now()}::bigint
      and ${id} in (service_id, professional_id, room_id, visit_id) limit 1`;
  if (waiting) throw new ClinicError(SOMEBODY);
}
