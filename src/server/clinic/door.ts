import type { z } from "zod";
import type { ClinicCentre } from "@/domain/clinic";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import type { Sql } from "@/lib/db";
import { encryptionReady } from "@/server/crypto";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { MODULE_OFF, moduleOn } from "@/server/switches";

/**
 * The way in of every server function of Salud (docs/HIS-DESIGN.md). Here is who a patient is, and
 * that they came, and the clinical record: an administrator has it, as the rest of the modules. Before
 * the first real patient the record needs a reason to be with them, which is not asked for yet.
 */
export class ClinicError extends Error {}

export type ClinicActor = {
  id: string;
  name: string;
  /** An administrator of the system goes into every organization. */
  passes: boolean;
  can: (key: PermissionKey) => boolean;
};
export type ClinicContext = { sql: Sql; actor: ClinicActor };
export type Part =
  "salud" | "salud-admision" | "salud-citas" | "salud-enfermeria" | "salud-consulta";

/**
 * The centres a person works in: their organizations that have the module. Each one belongs to an
 * institution, which is what a patient is of: the nearest one above that has patients already, or
 * the top one. So an organization put under another keeps its own.
 */
export async function centresOf(
  { sql, actor }: ClinicContext,
  part: Part = "salud",
): Promise<ClinicCentre[]> {
  const [orgs, mine] = await Promise.all([
    sql<{ id: string; name: string; parent: string | null; has: boolean }>`
      select o.id, o.name, o.parent_id as parent, i.org_id is not null as has
      from app_org o left join clinic_institution i on i.org_id = o.id order by lower(o.name)`,
    sql<{ id: string }>`
      select o.id from app_org o
      where (${actor.passes}::boolean or exists (
          select 1 from app_org_member m where m.org_id = o.id and m.user_id = ${actor.id}))
        and module_open_org('salud', o.id) and module_open_org(${part}, o.id)`,
  ]);
  const byId = new Map(orgs.map((org) => [org.id, org]));
  const open = new Set(mine.map((org) => org.id));
  const institution = (id: string): string => {
    const seen = new Set<string>();
    let at = byId.get(id)!;
    while (!at.has && at.parent && byId.has(at.parent) && !seen.has(at.id)) {
      seen.add(at.id);
      at = byId.get(at.parent)!;
    }
    return at.id;
  };
  return orgs
    .filter((org) => open.has(org.id))
    .map(({ id, name }) => ({ id, name, institution: institution(id) }));
}

/** Not there and not allowed are the same answer. */
export async function requireCentre(
  context: ClinicContext,
  orgId: string,
  part?: Part,
): Promise<ClinicCentre> {
  const centre = (await centresOf(context, part)).find((one) => one.id === orgId);
  if (!centre) throw new ClinicError("No tienes acceso a los pacientes de esa organización.");
  return centre;
}

export function requireKey({ actor }: ClinicContext, key: PermissionKey): void {
  if (!actor.can(key)) throw new ClinicError("Tu rol no permite hacer esto.");
}

export type Seen = {
  orgId: string;
  patientId?: string;
  action: string;
  shown?: number;
  /** What is read again and again while it is in sight: written once in so many minutes. */
  every?: number;
};

/** Written before what it tells of is answered: what cannot be written is not shown. */
export async function wasSeen(
  sql: Sql,
  { id, name }: ClinicActor,
  { orgId, patientId, action, shown = 1, every }: Seen,
): Promise<void> {
  const now = Date.now();
  if (every) {
    const [last] = await sql`
      select 1 from clinic_access where actor_id = ${id} and org_id = ${orgId}
        and patient_id is not distinct from ${patientId ?? null}::text and action = ${action}
        and shown = ${shown} and at > ${now - every * 60_000}::bigint limit 1`;
    if (last) return;
  }
  await sql`
    insert into clinic_access (org_id, patient_id, action, shown, actor_id, actor_name, at)
    values (${orgId}, ${patientId ?? null}, ${action}, ${shown}, ${id}, ${name}, ${now}::bigint)`;
}

async function openClinic(userId: string, part: Part): Promise<ClinicContext> {
  const sql = await requireLease(userId);
  if (!(await moduleOn(sql, part))) throw new ClinicError(MODULE_OFF);
  const profile = await readUserProfile(sql, userId);
  if (!allows(profile, PERMISSION.clinicUse))
    throw new ClinicError("No tienes permiso para ver pacientes.");
  if (!encryptionReady())
    throw new ClinicError(
      "Falta la clave de cifrado del servidor, o no es la de estos datos: Salud no se puede usar.",
    );
  return {
    sql,
    actor: {
      id: userId,
      name: profile.displayName || profile.loginName || "Alguien",
      passes: profile.roleId === "admin",
      can: (key) => allows(profile, key),
    },
  };
}

/** The shape is that of its validator, which has read the data already: here it gives the type. */
export function clinicDoor<Input, Output extends object>(
  part: Part,
  _shape: z.ZodType<Input>,
  run: (context: ClinicContext, input: Input) => Promise<Output>,
) {
  return async ({ context, data }: { context: { userId: string }; data: Input }) => {
    try {
      return { ok: true as const, ...(await run(await openClinic(context.userId, part), data)) };
    } catch (error) {
      if (error instanceof ClinicError) return { ok: false as const, error: error.message };
      // Without the values of the query, which may be of a patient.
      console.error("[clinic]", error instanceof Error ? error.message : "error");
      return { ok: false as const, error: "No se pudo completar." };
    }
  };
}
