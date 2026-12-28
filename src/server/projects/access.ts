import type { Problem } from "@/domain/projects/fields";
import type { Sql } from "@/lib/db";

/**
 * Who reaches a project and how far. The rule is the SQL function `project_access` (migration
 * 0103), asked on every use: whoever left a team or an organization has nothing to clean up.
 */

export const LEVEL = { read: 1, work: 2, manage: 3 } as const;
export type ProjectLevel = (typeof LEVEL)[keyof typeof LEVEL];

export type Actor = {
  id: string;
  name: string;
  loginName: string;
  /** The system's administrator, or somebody with that role: they pass every project. */
  passes: boolean;
  /** Their role lets them make projects. */
  creates: boolean;
  /** Their role lets them set the roles, the lists and the teams up. */
  configures: boolean;
  /** The load of the people of the organizations they run; and their calendars. */
  seesLoad: boolean;
  keepsCalendars: boolean;
  /** A rule, or a repository, that acts with the access of who answers for it; or an assistant of the person. */
  via?: "rule" | "git" | "api" | "mcp" | "desk" | "import";
};

export type ProjectFault = "missing" | "forbidden" | "invalid" | "conflict";

export class ProjectError extends Error {
  readonly code: ProjectFault;
  /** What is wrong in each field, when it is known. */
  readonly fields: Problem[];
  constructor(message: string, code: ProjectFault = "invalid", fields: Problem[] = []) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}

/** Not there, and not allowed: the same answer, so that nobody finds out which. */
export const missing = () =>
  new ProjectError("Ese proyecto no existe o no participas en él.", "missing");

/** How far a person gets in a project; 0, not at all. */
export async function levelIn(sql: Sql, personId: string, projectId: string): Promise<number> {
  const rows = await sql<{ level: number }>`
    select level from project_access(${personId}) where project_id = ${projectId}
  `;
  return Number(rows[0]?.level ?? 0);
}

/** Refuse unless the person gets that far in the project. */
export async function requireLevel(
  sql: Sql,
  personId: string,
  projectId: string,
  level: ProjectLevel,
): Promise<number> {
  const found = await levelIn(sql, personId, projectId);
  if (!found) throw missing();
  if (found < level) throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
  return found;
}

/**
 * Hold the row of a project while something in it changes. It goes before asking for the level: who
 * was waiting here for somebody to take them out has to see that they are out.
 */
export async function holdProject(tx: Sql, projectId: string): Promise<{ archived: boolean }> {
  const rows = await tx<{ archived_at: number | null }>`
    select archived_at from project where id = ${projectId} for update
  `;
  if (!rows[0]) throw missing();
  return { archived: rows[0].archived_at !== null };
}

/** The same, for what is not done in an archived project. */
export async function holdOpenProject(tx: Sql, projectId: string): Promise<void> {
  if ((await holdProject(tx, projectId)).archived)
    throw new ProjectError("El proyecto está archivado: recupéralo para cambiarlo.");
}

/** What a field was and what it is. */
type Value = string | string[] | number | boolean | null;
/** `label`: only when it is read, the name of a custom field. */
export type Change = { field: string; label?: string; from?: Value; to?: Value };

/** Write in the history, in the transaction of what is told: of the project, or of a package of it. */
export async function writeChange(
  tx: Sql,
  projectId: string,
  actor: { id: string | null; name: string; via?: Actor["via"] },
  kind: string,
  changes: Change[] = [],
  /** `version` is the one this leaves the package in; without it, its version did not change. */
  of?: { packageId: string; version?: number },
): Promise<void> {
  await tx`
    insert into work_change (project_id, at, actor_id, actor_name, kind, changes, package_id, version, via)
    values (${projectId}, ${Date.now()}::bigint, ${actor.id}, ${actor.name}, ${kind},
      ${JSON.stringify(changes)}::jsonb, ${of?.packageId ?? null}, ${of?.version ?? null}::integer,
      ${actor.via ?? "web"})
  `;
}
