import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { peopleNames, peoplePage } from "../people.ts";
import { administeredOrgs } from "../share-admin.ts";
import { ProjectError, type Actor } from "./access.ts";

/**
 * Teams: people of an organization who take part together in its projects. They are set up by
 * whoever configures the projects or runs the organization, and not by who leads the team, who
 * would be letting people into projects. By itself a team gives nothing.
 */

export type Team = {
  id: string;
  orgId: string;
  orgName: string;
  name: string;
  leadId: string | null;
  archived: boolean;
  projects: number;
  people: { id: string; name: string }[];
};

/** The organizations whose teams a person sets up. */
export async function teamOrgs(sql: Sql, actor: Actor): Promise<{ id: string; name: string }[]> {
  const ids = await administeredOrgs(sql, actor.id, actor.passes || actor.configures);
  return sql<{ id: string; name: string }>`
    select id, name from app_org where id = any(string_to_array(${ids.join("\n")}, E'\\n'))
    order by lower(name), id
  `;
}

async function requireTeamOrg(sql: Sql, actor: Actor, orgId: string): Promise<void> {
  if (!(await teamOrgs(sql, actor)).some((org) => org.id === orgId))
    throw new ProjectError("No llevas los equipos de esa organización.", "forbidden");
}

async function teamFor(
  tx: Sql,
  actor: Actor,
  id: string,
): Promise<{ org_id: string; name: string }> {
  const rows = await tx<{ org_id: string; name: string }>`
    select org_id, name from work_team where id = ${id} for update
  `;
  if (!rows[0]) throw new ProjectError("Ese equipo no existe.", "missing");
  await requireTeamOrg(tx, actor, rows[0].org_id);
  return rows[0];
}

export async function listTeams(sql: Sql, actor: Actor): Promise<Team[]> {
  const orgs = await teamOrgs(sql, actor);
  return sql<Team>`
    select t.id, t.org_id as "orgId", o.name as "orgName", t.name, t.lead_id as "leadId",
      t.archived_at is not null as archived,
      (select count(distinct m.project_id)::int from project_member m where m.team_id = t.id) as projects,
      coalesce((select json_agg(json_build_object('id', u.id, 'name', u.name) order by lower(u.name), u.id)
        from work_team_member x join "user" u on u.id = x.user_id where x.team_id = t.id), '[]') as people
    from work_team t join app_org o on o.id = t.org_id
    where t.org_id = any(string_to_array(${orgs.map((org) => org.id).join("\n")}, E'\\n'))
    order by t.archived_at is not null, lower(t.name), t.id limit 1000
  `;
}

const cleanName = (name: string) =>
  name.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 80);

async function requireFreeName(tx: Sql, orgId: string, name: string, id: string): Promise<void> {
  const rows = await tx`
    select id from work_team where org_id = ${orgId} and lower(name) = lower(${name}) and id <> ${id}
  `;
  if (rows[0]) throw new ProjectError("Esa organización ya tiene un equipo con ese nombre.");
}

export async function createTeam(
  sql: Sql,
  actor: Actor,
  input: { orgId: string; name: string },
): Promise<string> {
  await requireTeamOrg(sql, actor, input.orgId);
  const name = cleanName(input.name);
  if (!name) throw new ProjectError("Escribe un nombre.");
  const id = randomUUID();
  await requireFreeName(sql, input.orgId, name, id);
  await sql`
    insert into work_team (id, org_id, name, created_at)
    values (${id}, ${input.orgId}, ${name}, ${Date.now()}::bigint)
  `;
  return id;
}

/**
 * The projects that a team runs, held until this ends; `check` refuses when what was done left one
 * of them with nobody.
 */
async function holdRun(tx: Sql, teamId: string): Promise<{ check: () => Promise<void> }> {
  const run = await tx<{ id: string }>`
    select p.id from project p where p.id in (
      select m.project_id from project_member m join project_role r on r.id = m.role_id
      where m.team_id = ${teamId} and r.level = 3)
    order by p.id for update
  `;
  const ids = run.map((project) => project.id).join("\n");
  const left = async () =>
    (
      await tx<{ id: string }>`
        select id from project
        where id = any(string_to_array(${ids}, E'\\n')) and not project_managed(id)
      `
    ).length;
  const before = await left();
  return {
    check: async () => {
      if ((await left()) > before)
        throw new ProjectError(
          "Hay proyectos que solo dirige este equipo: pon antes a alguien más que los dirija.",
        );
    },
  };
}

export async function updateTeam(
  sql: Sql,
  actor: Actor,
  id: string,
  patch: { name?: string; leadId?: string | null; archived?: boolean },
): Promise<string> {
  return sql.transaction(async (tx) => {
    const team = await teamFor(tx, actor, id);
    const name = patch.name === undefined ? team.name : cleanName(patch.name);
    if (!name) throw new ProjectError("Escribe un nombre.");
    await requireFreeName(tx, team.org_id, name, id);
    if (patch.leadId) {
      const rows = await tx`
        select 1 from work_team_member where team_id = ${id} and user_id = ${patch.leadId}
      `;
      if (!rows[0]) throw new ProjectError("Quien lo lidera tiene que ser del equipo.");
    }
    await tx`update work_team set name = ${name} where id = ${id}`;
    if (patch.leadId !== undefined)
      await tx`update work_team set lead_id = ${patch.leadId} where id = ${id}`;
    if (patch.archived !== undefined) {
      const run = await holdRun(tx, id);
      await tx`
        update work_team set archived_at = ${patch.archived ? Date.now() : null}::bigint
        where id = ${id}
      `;
      await run.check();
    }
    return name;
  });
}

/** Whether somebody is in an organization or in one below it: those count as its people. */
async function isOfOrg(tx: Sql, orgId: string, userId: string): Promise<boolean> {
  const rows = await tx`
    with recursive tree(id) as (
      select ${orgId}::text union select o.id from app_org o join tree t on o.parent_id = t.id
    )
    select 1 from app_org_member m join tree t on t.id = m.org_id where m.user_id = ${userId} limit 1
  `;
  return Boolean(rows[0]);
}

export async function setTeamMember(
  sql: Sql,
  actor: Actor,
  id: string,
  userId: string,
  member: boolean,
): Promise<{ team: string; person: string }> {
  return sql.transaction(async (tx) => {
    const team = await teamFor(tx, actor, id);
    if (member) {
      if (!(await isOfOrg(tx, team.org_id, userId)))
        throw new ProjectError("Esa persona no es de la organización del equipo.");
      await tx`
        insert into work_team_member (team_id, user_id, added_at)
        values (${id}, ${userId}, ${Date.now()}::bigint) on conflict do nothing
      `;
    } else {
      const run = await holdRun(tx, id);
      await tx`delete from work_team_member where team_id = ${id} and user_id = ${userId}`;
      await run.check();
      await tx`update work_team set lead_id = null where id = ${id} and lead_id = ${userId}`;
    }
    const [person] = await peopleNames(tx, [userId]);
    return { team: team.name, person: person?.name ?? "" };
  });
}

/** People of the organization of a team, by name. */
export async function teamCandidates(sql: Sql, actor: Actor, id: string, query: string) {
  const team = await teamFor(sql, actor, id);
  const below = await sql<{ id: string }>`
    with recursive tree(id) as (
      select ${team.org_id}::text union select o.id from app_org o join tree t on o.parent_id = t.id
    )
    select id from tree
  `;
  const { ids } = await peoplePage(
    sql,
    { query, page: 0 },
    below.map((org) => org.id),
  );
  return peopleNames(sql, ids);
}
