import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { ProjectError, type Actor } from "./access.ts";
import type { Tag } from "./projects.ts";

/**
 * What is common to every project: the roles there are in them, the states and the priorities.
 * Nothing in use is deleted: it is put away, and who has it keeps it.
 */

export const CHOICE_KINDS = [
  "project_state",
  "priority",
  "status",
  "severity",
  "resolution",
] as const;
export type ChoiceKind = (typeof CHOICE_KINDS)[number];
export const CATEGORIES = ["open", "active", "done", "cancelled"] as const;
export const COLORS = ["slate", "blue", "green", "amber", "red", "violet"] as const;

export type CatalogRole = {
  id: string;
  name: string;
  level: number;
  archived: boolean;
  /** In how many projects somebody has it. */
  projects: number;
};
export type CatalogChoice = Tag & { kind: ChoiceKind; archived: boolean };

export async function readCatalog(
  sql: Sql,
): Promise<{ roles: CatalogRole[]; choices: CatalogChoice[]; orgIds: string[] }> {
  const [roles, choices, orgs] = await Promise.all([
    sql<CatalogRole>`
      select r.id, r.name, r.level, r.archived,
        (select count(distinct m.project_id)::int from project_member m where m.role_id = r.id) as projects
      from project_role r order by r.archived, r.position, r.id
    `,
    sql<CatalogChoice>`
      select id, kind, name, color, category, archived from work_choice
      order by kind, archived, position, id
    `,
    sql<{ org_id: string }>`select org_id from project_org_enabled order by org_id`,
  ]);
  return { roles, choices, orgIds: orgs.map((org) => org.org_id) };
}

export function requireConfigures(actor: Actor): void {
  if (!actor.configures)
    throw new ProjectError("Tu rol no permite configurar los proyectos.", "forbidden");
}

export const cleanName = (name: string) => {
  const clean = name.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!clean) throw new ProjectError("Escribe un nombre.");
  return clean;
};

/** One at a time: whatever the flows, the types and the forms take for granted of each other. */
export const holdSetup = (tx: Sql) =>
  tx`select pg_advisory_xact_lock(hashtext('grafito work setup'))`;

/** Make a role, or change one: its level reaches every project that uses it. */
export async function saveRole(
  sql: Sql,
  actor: Actor,
  input: { id?: string; name: string; level: number; archived: boolean },
): Promise<string> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('grafito project roles'))`;
    const taken = await tx`
      select id from project_role where lower(name) = lower(${name}) and id <> ${input.id ?? ""}
    `;
    if (taken[0]) throw new ProjectError("Ya hay un papel con ese nombre.");
    const id = input.id ?? randomUUID();
    const [was] = await tx<{ level: number }>`select level from project_role where id = ${id}`;
    if (input.id) {
      const rows = await tx`
        update project_role set name = ${name}, level = ${input.level}, archived = ${input.archived}
        where id = ${id} returning id
      `;
      if (!rows[0]) throw new ProjectError("Ese papel no existe.", "missing");
    } else
      await tx`
        insert into project_role (id, name, level, position) values (${id}, ${name}, ${input.level},
          (select coalesce(max(position), 0) + 1 from project_role))
      `;
    // Without one, a new project would have nobody who runs it.
    const manages = await tx`select 1 from project_role where level = 3 and not archived limit 1`;
    if (!manages[0]) throw new ProjectError("Tiene que quedar un papel que dirija los proyectos.");
    // Nor may one that exists be left so.
    if (was?.level !== 3 || input.level === 3) return id;
    const lost = await tx`
      select 1 from project_member where role_id = ${id} and not project_managed(project_id) limit 1
    `;
    if (lost[0])
      throw new ProjectError(
        "Hay proyectos que solo dirige gente con ese papel: dales otro antes.",
      );
    return id;
  });
}

export async function saveChoice(
  sql: Sql,
  actor: Actor,
  input: {
    id?: string;
    kind: ChoiceKind;
    name: string;
    color: string;
    category: string | null;
    archived: boolean;
  },
): Promise<string> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  const grouped = input.kind === "project_state" || input.kind === "status";
  const category = grouped ? (input.category ?? "open") : null;
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    const id = input.id ?? randomUUID();
    if (input.id && input.kind === "status") await keepsStatus(tx, id, category, input.archived);
    if (input.id) {
      const rows = await tx`
        update work_choice set name = ${name}, color = ${input.color}, category = ${category},
          archived = ${input.archived} where id = ${id} and kind = ${input.kind} returning id
      `;
      if (!rows[0]) throw new ProjectError("Eso ya no existe.", "missing");
    } else
      await tx`
        insert into work_choice (id, kind, name, color, category, position)
        values (${id}, ${input.kind}, ${name}, ${input.color}, ${category},
          (select coalesce(max(position), 0) + 1 from work_choice where kind = ${input.kind}))
      `;
    const left = await tx`
      select 1 from work_choice where kind = 'project_state' and not archived limit 1
    `;
    if (!left[0]) throw new ProjectError("Tiene que quedar al menos un estado.");
    return id;
  });
}

/** A state of the packages means the same while there are packages, or flows, that count on it. */
async function keepsStatus(
  tx: Sql,
  id: string,
  category: string | null,
  archived: boolean,
): Promise<void> {
  const [was] = await tx<{ category: string; archived: boolean }>`
    select category, archived from work_choice where id = ${id}
  `;
  if (!was) return;
  if (was.category !== category) {
    const used = await tx`select 1 from work_package where status_id = ${id} limit 1`;
    if (used[0])
      throw new ProjectError("Hay paquetes en ese estado: no se cambia lo que significa.");
  }
  if (archived && !was.archived) {
    const used = await tx`
      select 1 from work_flow_version f
      where f.definition -> 'statuses' @> to_jsonb(${id}::text) and (f.state = 'draft'
        or exists (select 1 from project_type u where u.flow_id = f.flow_id and u.flow_number = f.number)
        or f.number = (select max(l.number) from work_flow_version l
          where l.flow_id = f.flow_id and l.state = 'published')) limit 1
    `;
    if (used[0]) throw new ProjectError("Ese estado está en un flujo en uso: quítalo antes de él.");
  }
}

/** The organizations that have projects; none, all of them. Those that exist already stay. */
export async function setProjectOrgs(sql: Sql, actor: Actor, ids: string[]): Promise<void> {
  requireConfigures(actor);
  await sql.transaction(async (tx) => {
    await tx`delete from project_org_enabled`;
    await tx`
      insert into project_org_enabled (org_id)
      select id from app_org where id = any(string_to_array(${ids.join("\n")}, E'\\n'))
    `;
  });
}
