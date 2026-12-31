import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { nextRevision } from "./vault";
import { orgTree, wouldCycle, type Org } from "@/domain/orgs";
import { PAGE, peopleMembersFirst, peopleNames, type PageQuery } from "./people";

/** Server organization data access; see migration 0007. */

export async function listOrgs(sql: Sql): Promise<Org[]> {
  const orgs = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from app_org order by name
  `;
  return orgs.map((org) => ({ id: org.id, name: org.name, parentId: org.parent_id }));
}

/** A page of the tree of organizations, or of those with `query` in their path. */
export function orgsPage<T extends Org>(orgs: readonly T[], { query, page }: PageQuery) {
  const needle = query.trim().toLowerCase();
  const rows = orgTree(orgs).filter((org) => !needle || org.path.toLowerCase().includes(needle));
  const from = page * PAGE;
  return { rows: rows.slice(from, from + PAGE), more: rows.length > from + PAGE };
}

/** How many people are directly in each of some organizations. */
export async function directMembers(
  sql: Sql,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const rows = await sql<{ org_id: string; n: unknown }>`
    select org_id, count(*)::int as n from app_org_member
    where org_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
    group by org_id
  `;
  return new Map(rows.map((row) => [row.org_id, Number(row.n)]));
}

/** How many people are in each of some organizations or in those below it. */
export async function reachOf(sql: Sql, ids: readonly string[]): Promise<Map<string, number>> {
  const rows = await sql<{ root: string; n: unknown }>`
    with recursive tree(root, id) as (
      select id, id from app_org
      where id = any(string_to_array(${ids.join("\n")}, E'\\n'))
      union
      select t.root, c.id from app_org c join tree t on c.parent_id = t.id
    )
    select t.root, count(distinct m.user_id)::int as n
    from tree t join app_org_member m on m.org_id = t.id group by t.root
  `;
  return new Map(rows.map((row) => [row.root, Number(row.n)]));
}

/** The tree of organizations for its administration, with the direct members of each. */
export async function orgsWithMembers(sql: Sql, ask: PageQuery) {
  const orgs = await listOrgs(sql);
  const { rows, more } = orgsPage(orgs, ask);
  const parents = new Set(orgs.map((org) => org.parentId));
  const counts = await directMembers(
    sql,
    rows.map((org) => org.id),
  );
  return {
    more,
    orgs: rows.map((org) => ({
      ...org,
      members: counts.get(org.id) ?? 0,
      hasChildren: parents.has(org.id),
    })),
  };
}

/** How many people are in an organization, and with those below it. */
export async function orgCounts(sql: Sql, id: string): Promise<{ members: number; reach: number }> {
  const [row] = await sql<{ members: unknown; reach: unknown }>`
    with recursive tree(id) as (
      select id from app_org where id = ${id}
      union
      select c.id from app_org c join tree t on c.parent_id = t.id
    )
    select (select count(*)::int from app_org_member where org_id = ${id}) as members,
      (select count(distinct m.user_id)::int
        from app_org_member m join tree t on t.id = m.org_id) as reach
  `;
  return { members: Number(row?.members ?? 0), reach: Number(row?.reach ?? 0) };
}

/** An organization and a page of people to put in it, those already in it first. */
export async function orgDetail(sql: Sql, id: string, ask: PageQuery) {
  const above = await sql<{ id: string; name: string; parent_id: string | null }>`
    with recursive up(id, name, parent_id, n) as (
      select id, name, parent_id, 0 from app_org where id = ${id}
      union all
      select o.id, o.name, o.parent_id, up.n + 1
      from app_org o join up on o.id = up.parent_id where up.n < 100
    )
    select id, name, parent_id from up order by n desc
  `;
  const org = above.at(-1);
  if (!org) return null;
  const { ids, more } = await peopleMembersFirst(sql, id, ask);
  const members = new Set(
    (
      await sql<{ user_id: string }>`
        select user_id from app_org_member
        where org_id = ${id} and user_id = any(string_to_array(${ids.join("\n")}, E'\\n'))
      `
    ).map((row) => row.user_id),
  );
  return {
    org: {
      id: org.id,
      name: org.name,
      parentId: org.parent_id,
      path: above.map((item) => item.name).join(" › "),
      ...(await orgCounts(sql, id)),
    },
    people: (await peopleNames(sql, ids)).map((person) => ({
      ...person,
      member: members.has(person.id),
    })),
    more,
  };
}

function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, 80);
}

async function nameTaken(
  sql: Sql,
  name: string,
  parentId: string | null,
  exceptId?: string,
): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    select id from app_org
    where lower(name) = lower(${name})
      and coalesce(parent_id, '') = coalesce(${parentId}, '')
      and id <> coalesce(${exceptId ?? null}, '')
    limit 1
  `;
  return rows.length > 0;
}

export async function createOrg(
  sql: Sql,
  name: string,
  parentId: string | null,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const clean = cleanName(name);
  if (!clean) return { ok: false, error: "Escribe un nombre." };
  if (parentId) {
    const parent = await sql<{ id: string }>`select id from app_org where id = ${parentId} limit 1`;
    if (!parent[0]) return { ok: false, error: "La organización madre no existe." };
  }
  if (await nameTaken(sql, clean, parentId))
    return { ok: false, error: "Ya hay una organización con ese nombre ahí." };
  const id = randomUUID();
  await sql`insert into app_org (id, name, parent_id) values (${id}, ${clean}, ${parentId})`;
  return { ok: true, id };
}

export async function renameOrg(
  sql: Sql,
  id: string,
  name: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const clean = cleanName(name);
  if (!clean) return { ok: false, error: "Escribe un nombre." };
  const rows = await sql<{
    parent_id: string | null;
  }>`select parent_id from app_org where id = ${id} limit 1`;
  if (!rows[0]) return { ok: false, error: "Esa organización no existe." };
  if (await nameTaken(sql, clean, rows[0].parent_id, id))
    return { ok: false, error: "Ya hay una organización con ese nombre ahí." };
  await sql`update app_org set name = ${clean} where id = ${id}`;
  // Keep workspace account, root portfolio and share names aligned with the organization.
  const workspace = await sql<{ owner_id: string; root_portfolio_id: string; share_id: string }>`
    select owner_id, root_portfolio_id, share_id from workspace where org_id = ${id} limit 1
  `;
  if (workspace[0]) {
    const { owner_id: owner, root_portfolio_id: root, share_id: share } = workspace[0];
    await sql`update "user" set name = ${clean} where id = ${owner}`;
    // Advance the revision so indexes and synchronization observe the change.
    const rev = await nextRevision(sql, owner);
    await sql`update vault_portfolio set name = ${clean}, rev = ${rev} where user_id = ${owner} and id = ${root}`;
    await sql`update share_item set title = ${clean} where id = ${share}`;
  }
  return { ok: true };
}

export async function moveOrg(
  sql: Sql,
  id: string,
  parentId: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const orgs = await listOrgs(sql);
  const org = orgs.find((item) => item.id === id);
  if (!org) return { ok: false, error: "Esa organización no existe." };
  if (wouldCycle(orgs, id, parentId))
    return { ok: false, error: "No se puede mover dentro de sí misma." };
  if (await nameTaken(sql, org.name, parentId, id))
    return { ok: false, error: "Ya hay una organización con ese nombre ahí." };
  await sql`update app_org set parent_id = ${parentId} where id = ${id}`;
  return { ok: true };
}

/**
 * Delete an organization and those below it. Not while a workspace of theirs keeps documents, in
 * its trash too: they belong to that workspace, and nobody could open them again. Nor while they
 * have projects, which always belong to an organization.
 */
export async function deleteOrg(
  sql: Sql,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return sql.transaction(async (tx) => {
    const spaces = await tx<{ owner_id: string; full: unknown }>`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      )
      select w.owner_id, (exists (
        select 1 from vault_doc d
        where d.user_id = w.owner_id and (not d.deleted or d.deleted_at is not null)
      ))::int as full
      from workspace w join tree t on t.id = w.org_id
    `;
    if (spaces.some((space) => Number(space.full)))
      return {
        ok: false as const,
        error:
          "Su espacio de trabajo, o el de una sub-organización, todavía guarda documentos. Muévelos o elimínalos, también de su papelera, antes de borrar la organización.",
      };
    const projects = await tx`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      )
      select 1 from project where org_id in (select id from tree)
      union all
      -- Of others too: what they have in them would go, and maybe who runs them.
      select 1 from project_member where org_id in (select id from tree)
        or team_id in (select w.id from work_team w join tree t on t.id = w.org_id)
      limit 1
    `;
    if (projects[0])
      return {
        ok: false as const,
        error:
          "Esta organización, o una de las que tiene dentro, tiene proyectos o participa en ellos, también con sus equipos. Pásalos a otra, elimínalos o sácala de ellos antes de borrarla.",
      };
    const stock = await tx`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      )
      select 1 from stock_move where org_id in (select id from tree) limit 1
    `;
    if (stock[0])
      return {
        ok: false as const,
        error:
          "Esta organización, o una de las que tiene dentro, tiene movimientos en el inventario.",
      };
    await tx`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      ), items as (delete from stock_item where org_id in (select id from tree))
      delete from stock_place where org_id in (select id from tree)
    `;
    const patients = await tx`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      )
      select 1 from tree where exists (select 1 from clinic_patient p where p.org_id = tree.id)
        or exists (select 1 from clinic_encounter e where e.org_id = tree.id)
        or exists (select 1 from clinic_appointment c where c.org_id = tree.id)
        or exists (select 1 from clinic_nursing u where u.org_id = tree.id)
        or exists (select 1 from clinic_care q where q.org_id = tree.id)
        or exists (select 1 from clinic_access a where a.org_id = tree.id) limit 1
    `;
    if (patients[0])
      return {
        ok: false as const,
        error: "Esta organización, o una de las que tiene dentro, tiene pacientes en Salud.",
      };
    await tx`
      with recursive tree(id) as (
        select id from app_org where id = ${id}
        union
        select c.id from app_org c join tree t on c.parent_id = t.id
      ), services as (delete from clinic_service where org_id in (select id from tree)),
      items as (delete from clinic_catalog where org_id in (select id from tree))
      delete from clinic_institution where org_id in (select id from tree)
    `;
    await tx`delete from app_org where id = ${id}`;
    // The internal accounts of the workspaces, with their empty folders.
    for (const space of spaces) await tx`delete from "user" where id = ${space.owner_id}`;
    return { ok: true as const };
  });
}

/**
 * Direct organization membership. Joining a descendant also adds ancestors; leaving one
 * organization does not leave the others.
 */
export async function setOrgMember(
  sql: Sql,
  id: string,
  userId: string,
  member: boolean,
): Promise<void> {
  if (!member) {
    await sql`delete from app_org_member where org_id = ${id} and user_id = ${userId}`;
    return;
  }
  const joined = await sql<{ org_id: string }>`
    insert into app_org_member (org_id, user_id)
    select ${id}, u.id from "user" u where u.id = ${userId}
    on conflict do nothing returning org_id
  `;
  if (!joined.length) return;
  await sql`
    with recursive up(id, parent_id) as (
      select id, parent_id from app_org where id = ${id}
      union
      select o.id, o.parent_id from app_org o join up on o.id = up.parent_id
    )
    insert into app_org_member (org_id, user_id)
    select up.id, u.id from up, "user" u where u.id = ${userId} and up.id <> ${id}
    on conflict do nothing
  `;
}
