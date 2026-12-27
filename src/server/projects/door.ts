import type { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import type { Problem } from "@/domain/projects/fields";
import type { Sql } from "@/lib/db";
import { logActivity, noteAccess, recordAudit } from "@/server/audit";
import { extensionActive } from "@/server/extensions";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile, type UserProfile } from "@/server/profile";
import { ProjectError, type Actor, type ProjectFault } from "./access.ts";

/** The way in of every server function of the projects, and what each one leaves written. */

export function actorOf(userId: string, profile: UserProfile): Actor {
  const name = profile.displayName || profile.loginName || "Alguien";
  const manages = allows(profile, PERMISSION.resourcesManage);
  return {
    id: userId,
    name,
    loginName: profile.loginName || name,
    passes: profile.roleId === "admin",
    creates: allows(profile, PERMISSION.projectsCreate),
    configures: allows(profile, PERMISSION.projectsAdmin),
    seesLoad: manages || allows(profile, PERMISSION.resourcesView),
    keepsCalendars: manages,
  };
}

export type Context = { sql: Sql; actor: Actor };

export async function openProjects(userId: string): Promise<Context> {
  const sql = await requireLease(userId);
  const [profile, active] = await Promise.all([
    readUserProfile(sql, userId),
    extensionActive(sql, "proyectos"),
  ]);
  if (!active) throw new ProjectError("Los proyectos no están activados.", "forbidden");
  if (!allows(profile, PERMISSION.projectsUse))
    throw new ProjectError("No tienes permiso para usar los proyectos.", "forbidden");
  return { sql, actor: actorOf(userId, profile) };
}

type Failed = { ok: false; error: string; code: ProjectFault | "failed"; fields: Problem[] };

/**
 * One function of the projects: the door, its answer and what goes wrong, always alike. The shape
 * is that of its validator, which has read the data already: here it only gives the type.
 */
export function door<Input, Output extends object>(
  _shape: z.ZodType<Input>,
  run: (context: Context, input: Input) => Promise<Output>,
) {
  return async ({ context, data }: { context: { userId: string }; data: Input }) => {
    try {
      return { ok: true as const, ...(await run(await openProjects(context.userId), data)) };
    } catch (error) {
      if (error instanceof ProjectError)
        return {
          ok: false,
          error: error.message,
          code: error.code,
          fields: error.fields,
        } satisfies Failed as Failed;
      console.error("[projects]", error);
      return { ok: false, error: "No se pudo completar.", code: "failed", fields: [] } as Failed;
    }
  };
}

/** What is done to who may do what, or to a whole project, is also for the administration. */
export async function audit(
  { sql, actor }: Context,
  target: string,
  detail: string,
): Promise<void> {
  await recordAudit(sql, {
    actorId: actor.id,
    actorName: actor.loginName,
    action: "projects",
    outcome: "ok",
    area: "Proyectos",
    target,
    detail,
  });
}

export const configured = ({ sql, actor }: Context, message: string) =>
  logActivity(sql, { actorId: actor.id, actorName: actor.loginName, area: "Proyectos", message });

/** An administrator who opens a project that nobody gave them, once an hour for each. */
const PASSED_MS = 3_600_000;
const passed = new Map<string, number>();
export function notePassing({ sql, actor }: Context, projectId: string): void {
  const key = `${actor.id}\n${projectId}`;
  if (Date.now() - (passed.get(key) ?? 0) < PASSED_MS) return;
  if (passed.size > 10_000) passed.clear();
  passed.set(key, Date.now());
  noteAccess(sql, {
    actorId: actor.id,
    actorName: actor.loginName,
    action: "projects",
    outcome: "ok",
    area: "Proyectos",
    target: projectId,
    detail: "Entra como administrador del sistema",
  });
}

/** The same for a door that reads a part of a project and does not know how they got there. */
export async function noteReading(context: Context, id: string): Promise<void> {
  const { sql, actor } = context;
  if (!actor.passes) return;
  const given =
    await sql`select 1 from project_access(${actor.id}, false) where project_id = ${id}`;
  if (!given[0]) notePassing(context, id);
}
