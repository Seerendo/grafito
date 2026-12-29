import { randomUUID } from "node:crypto";
import type { Level } from "@/domain/classification";
import { GUEST_SOURCE } from "@/domain/federation/guests";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";
import { containing, peopleAllowed, peopleNames } from "../people.ts";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";

/** Who is in a project: people, teams and organizations, each with a role of the project. */

export type MemberKind = "user" | "team" | "org";

export type ProjectMember = {
  id: string;
  kind: MemberKind;
  /** Of the person, the team or the organization. */
  subjectId: string;
  name: string;
  /** How many people come with a team or an organization. */
  people: number;
  roleId: string;
  roleName: string;
  level: number;
};

export async function membersOf(sql: Sql, projectId: string): Promise<ProjectMember[]> {
  return sql<ProjectMember>`
    select m.id, case when m.user_id is not null then 'user' when m.team_id is not null then 'team'
        else 'org' end as kind,
      coalesce(m.user_id, m.team_id, m.org_id) as "subjectId",
      coalesce(u.name, t.name, o.name, '') as name,
      (case when m.team_id is not null
          then (select count(*) from work_team_member x where x.team_id = m.team_id)
        when m.org_id is not null
          then (select count(*) from app_org_member x where x.org_id = m.org_id)
        else 1 end)::int as people,
      r.id as "roleId", r.name as "roleName", r.level
    from project_member m join project_role r on r.id = m.role_id
    left join "user" u on u.id = m.user_id left join work_team t on t.id = m.team_id
    left join app_org o on o.id = m.org_id
    where m.project_id = ${projectId}
    order by r.position, r.id, 2 desc, lower(coalesce(u.name, t.name, o.name, '')), m.id
  `;
}

/** The teams and organizations of a template, with their roles; none of its people. */
export async function copyRoles(
  tx: Sql,
  actor: Actor,
  templateId: string,
  projectId: string,
): Promise<void> {
  await tx`
    insert into project_member (id, project_id, role_id, team_id, org_id, added_at)
    select gen_random_uuid()::text, ${projectId}, role_id, team_id, org_id, ${Date.now()}::bigint
    from project_member where project_id = ${templateId} and user_id is null
  `;
  for (const member of await membersOf(tx, projectId))
    if (member.kind !== "user")
      await writeChange(tx, projectId, actor, "member-added", [
        { field: member.kind, to: member.name },
        { field: "role", to: member.roleName },
      ]);
}

/** Whether the project keeps somebody who runs it without counting `memberId`. */
async function managedWithout(tx: Sql, projectId: string, memberId: string): Promise<boolean> {
  const rows = await tx<{ managed: boolean }>`
    select project_managed(${projectId}, ${memberId}) as managed
  `;
  return rows[0]?.managed === true;
}

/** The levels of the roles stay as they are until this ends (see `saveRole`). */
const holdRoles = (tx: Sql) =>
  tx`select pg_advisory_xact_lock_shared(hashtext('grafito project roles'))`;

const ALONE = "Es quien queda dirigiendo el proyecto: antes pon a alguien más con ese papel.";

type Role = { id: string; name: string; level: number };

async function roleFor(tx: Sql, roleId: string): Promise<Role> {
  const rows = await tx<Role>`
    select id, name, level from project_role where id = ${roleId} and not archived
  `;
  if (!rows[0]) throw new ProjectError("Ese papel no existe.");
  return rows[0];
}

const ONLY_LOOK = "Las personas de otras instancias solo miran: elige un papel de solo lectura.";

/** The name of somebody of another instance; null for anybody else. */
async function guestName(sql: Sql, id: string): Promise<string | null> {
  const [row] = await sql<{ name: string }>`
    select u.name from "user" u join app_user_role r on r.user_id = u.id
    where u.id = ${id} and r.source = ${GUEST_SOURCE}
  `;
  return row?.name ?? null;
}

/**
 * Somebody of another instance only looks, and at what may go out. They do not enter here: from
 * their own instance they see the packages cited there (elsewhere.ts).
 */
async function requireLooking(tx: Sql, projectId: string, id: string, role: Role): Promise<void> {
  if ((await guestName(tx, id)) === null) return;
  if (role.level !== LEVEL.read) throw new ProjectError(ONLY_LOOK);
  const [project] = await tx<{ level: Level }>`select level from project where id = ${projectId}`;
  if (!project || !(await readPolicy(tx))[project.level].outside)
    throw new ProjectError("Su clasificación no permite compartirlo con otras instancias.");
}

/** The subject's name, when it can be in a project; a role without projects cannot. */
async function subjectName(tx: Sql, actor: Actor, kind: MemberKind, id: string): Promise<string> {
  if (kind === "user") {
    const guest = await guestName(tx, id);
    if (guest !== null) return guest;
    const rows = await tx<{ name: string }>`
      select u.name from "user" u where u.id = ${id} and (
        exists (select 1 from app_admin a where a.user_id = u.id)
        or exists (select 1 from app_user_role r join app_role_permission p on p.role_id = r.role_id
          where r.user_id = u.id and p.permission_key = 'projects.use'))
    `;
    if (rows[0]) return rows[0].name;
    throw new ProjectError("Esa persona no puede usar los proyectos.");
  }
  if (kind === "team") {
    const found = (await teamsFor(tx, actor, "")).find((team) => team.id === id);
    if (found) return found.name;
    throw new ProjectError("Ese equipo no existe.");
  }
  const rows = await tx<{ name: string }>`select name from app_org where id = ${id}`;
  if (rows[0]) return rows[0].name;
  throw new ProjectError("Esa organización no existe.");
}

/** Put somebody in, with a role. A person may have several: what each one allows adds up. */
export async function addMember(
  sql: Sql,
  actor: Actor,
  projectId: string,
  input: { kind: MemberKind; subjectId: string; roleId: string },
): Promise<{ name: string; role: string }> {
  return sql.transaction(async (tx) => {
    await holdRoles(tx);
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const role = await roleFor(tx, input.roleId);
    const name = await subjectName(tx, actor, input.kind, input.subjectId);
    if (input.kind === "user") await requireLooking(tx, projectId, input.subjectId, role);
    const of = (kind: MemberKind) => (input.kind === kind ? input.subjectId : null);
    const rows = await tx`
      insert into project_member (id, project_id, role_id, user_id, team_id, org_id, added_at)
      values (${randomUUID()}, ${projectId}, ${role.id}, ${of("user")}, ${of("team")}, ${of("org")},
        ${Date.now()}::bigint)
      on conflict do nothing returning id
    `;
    if (!rows[0]) throw new ProjectError("Ya tiene ese papel en el proyecto.");
    await writeChange(tx, projectId, actor, "member-added", [
      { field: input.kind, to: name },
      { field: "role", to: role.name },
    ]);
    return { name, role: role.name };
  });
}

/** Give a member another role, or take them out with none. */
export async function setMember(
  sql: Sql,
  actor: Actor,
  projectId: string,
  memberId: string,
  roleId: string | null,
): Promise<{ name: string; from: string; to: string | null }> {
  return sql.transaction(async (tx) => {
    await holdRoles(tx);
    await holdOpenProject(tx, projectId);
    const level = await requireLevel(tx, actor.id, projectId, LEVEL.read);
    const member = (await membersOf(tx, projectId)).find((one) => one.id === memberId);
    if (!member) throw new ProjectError("Ya no está en el proyecto.");
    // Anybody may leave by themselves.
    const leaves = roleId === null && member.kind === "user" && member.subjectId === actor.id;
    if (level < LEVEL.manage && !leaves)
      throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    const role = roleId === null ? null : await roleFor(tx, roleId);
    if (role?.id === member.roleId) return { name: member.name, from: role.name, to: role.name };
    if (role && member.kind === "user") await requireLooking(tx, projectId, member.subjectId, role);
    if (
      member.level === LEVEL.manage &&
      role?.level !== LEVEL.manage &&
      // With an administrator there is always who runs it.
      !actor.passes &&
      !(await managedWithout(tx, projectId, memberId))
    )
      throw new ProjectError(ALONE);
    if (role) {
      const twice = await tx`
        select 1 from project_member where project_id = ${projectId} and role_id = ${role.id}
          and coalesce(user_id, team_id, org_id) = ${member.subjectId}
      `;
      if (twice[0]) throw new ProjectError("Ya tiene ese papel en el proyecto.");
      await tx`update project_member set role_id = ${role.id} where id = ${memberId}`;
    } else await tx`delete from project_member where id = ${memberId}`;
    await writeChange(tx, projectId, actor, role ? "member-changed" : "member-removed", [
      { field: member.kind, to: member.name },
      { field: "role", from: member.roleName, to: role?.name },
    ]);
    // Whoever led it and is no longer in it does not go on as its lead.
    const [led] = await tx<{ lead_id: string }>`
      select lead_id from project p where id = ${projectId} and lead_id is not null
        and not exists (select 1 from project_access(p.lead_id) a where a.project_id = p.id)
    `;
    if (led) {
      await tx`
        update project set lead_id = null, version = version + 1, updated_at = ${Date.now()}::bigint
        where id = ${projectId}
      `;
      await writeChange(tx, projectId, actor, "updated", [
        { field: "leadId", from: led.lead_id, to: null },
      ]);
    }
    return { name: member.name, from: member.roleName, to: role?.name ?? null };
  });
}

/** Teams the person may put in a project: those of their organizations, or all if they set them up. */
async function teamsFor(
  sql: Sql,
  actor: Actor,
  query: string,
): Promise<{ id: string; name: string; detail: string }[]> {
  return sql<{ id: string; name: string; detail: string }>`
    with recursive mine(id) as (
      select org_id from app_org_member where user_id = ${actor.id}
      union
      select o.parent_id from app_org o join mine on mine.id = o.id where o.parent_id is not null
    )
    select t.id, t.name, o.name as detail from work_team t join app_org o on o.id = t.org_id
    where t.archived_at is null and lower(t.name) like ${containing(query)}
      and (${actor.passes || actor.configures}::boolean or t.org_id in (select id from mine))
    order by lower(t.name), t.id limit 100
  `;
}

/** `off`: found, but of a role that may not use the projects. */
export type Candidate = {
  kind: MemberKind;
  id: string;
  name: string;
  detail: string;
  off?: boolean;
};
/** Of those, how many are told of. */
const MOST_OFF = 10;

/** Who may be put in a project, by name. */
export async function memberCandidates(
  sql: Sql,
  actor: Actor,
  projectId: string,
  kind: MemberKind,
  query: string,
): Promise<Candidate[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  if (kind === "team")
    return (await teamsFor(sql, actor, query)).map((team) => ({ kind, ...team }));
  if (kind === "org")
    return (
      await sql<{ id: string; name: string }>`
        select id, name from app_org where lower(name) like ${containing(query)}
        order by lower(name), id limit 100
      `
    ).map((org) => ({ kind, ...org, detail: "" }));
  const people = await peopleNames(sql, await peopleAllowed(sql, "projects.use", query, actor.id));
  // Who is looked for by name and is missing: it is said why. Guests are told apart below.
  const without = query.trim()
    ? (await peopleAllowed(sql, "projects.use", query, actor.id, true)).slice(0, MOST_OFF + 20)
    : [];
  const guests = await sql<{ id: string; name: string }>`
    select u.id, u.name from "user" u join app_user_role r on r.user_id = u.id
    where r.source = ${GUEST_SOURCE} and lower(u.name) like ${containing(query)}
    order by lower(u.name), u.id limit 20
  `;
  const outside = await Promise.all(without.map((id) => guestName(sql, id)));
  const off = await peopleNames(
    sql,
    without.filter((_, at) => outside[at] === null).slice(0, MOST_OFF),
  );
  return [
    ...people.map(({ id, name, loginName }) => ({ kind, id, name, detail: loginName })),
    ...off.map(({ id, name, loginName }) => ({ kind, id, name, detail: loginName, off: true })),
    ...guests.map((one) => ({ kind, ...one, detail: "" })),
  ];
}

/** Who takes part in a project, by name: those who may lead it. */
export async function peopleIn(sql: Sql, actor: Actor, projectId: string) {
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  return sql<{ id: string; name: string }>`
    with recursive given as (
      select m.user_id, m.team_id, coalesce(m.org_id, t.org_id) as org_id from project_member m
      left join work_team t on t.id = m.team_id
      where m.project_id = ${projectId} and t.archived_at is null
    ),
    below(root, id) as (
      select org_id, org_id from given where org_id is not null
      union
      select b.root, o.id from app_org o join below b on o.parent_id = b.id
    )
    select u.id, u.name from "user" u where u.id in (
      select user_id from given where user_id is not null
      union
      select g.user_id from given d join below b on b.root = d.org_id
        join app_org_member g on g.org_id = b.id where d.team_id is null
      union
      -- Of a team, those who are still in its organization.
      select x.user_id from given d join work_team_member x on x.team_id = d.team_id
        join below b on b.root = d.org_id
        join app_org_member g on g.org_id = b.id and g.user_id = x.user_id
    )
    order by lower(u.name), u.id limit 500
  `;
}

/** Who can be given something in it: its people and, asking, an administrator who is not one of them. */
export async function assignableIn(sql: Sql, actor: Actor, projectId: string) {
  const people = await peopleIn(sql, actor, projectId);
  return !actor.passes || people.some((one) => one.id === actor.id)
    ? people
    : [{ id: actor.id, name: actor.name }, ...people];
}
