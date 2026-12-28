import type { Dependency } from "@/domain/projects/schedule";
import { edgeOf, requireSound } from "./plan-input.ts";
import { stricter } from "@/domain/classification";
import { formatRef } from "@/domain/projects/refs";
import { readFlow } from "@/domain/projects/flow";
import type { Sql } from "@/lib/db";
import {
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
  type Change,
} from "./access.ts";
import { holdPackage, missingPackage, type Held, requireCreates } from "./packages.ts";

/** Taking packages to another project, to the trash and back, and starting them from a template. */

/** A package and all inside it, the trash too: they have to stay in one project. */
const treeOf = (tx: Sql, projectId: string, id: string) => tx<{ id: string }>`
  with recursive inside(id) as (
    select id from work_package where id = ${id}
    union
    select w.id from work_package w join inside on w.parent_id = inside.id
      where w.project_id = ${projectId}
  )
  select id from inside
`;

/** What a move may take away from a package, which its history has to say. */
const PLACE = [
  ["parentId", "parent_id"],
  ["teamId", "team_id"],
  ["assigneeId", "assignee_id"],
  ["responsibleId", "responsible_id"],
  ["foundVersionId", "found_version_id"],
  ["targetVersionId", "target_version_id"],
  ["sprintId", "sprint_id"],
] as const;
type Placed = { id: string; number: number; version: number } & Record<
  (typeof PLACE)[number][1],
  string | null
>;

export type Moved = { ref: string; projectId: string; from: string; lost: string[] };

/** A package with all inside it to another project. Its old references go on leading to it. */
export async function movePackage(
  sql: Sql,
  actor: Actor,
  id: string,
  toId: string,
): Promise<Moved> {
  return sql.transaction(async (tx) => {
    const [at] = await tx<{ project_id: string }>`
      select project_id from work_package where id = ${id} and deleted_at is null
    `;
    if (!at || !(await levelIn(tx, actor.id, at.project_id))) throw missingPackage();
    await requireLevel(tx, actor.id, toId, LEVEL.work);
    if (at.project_id === toId) throw new ProjectError("Ya está en ese proyecto.");
    // Both projects held, always in the same order, before anything of them.
    const held = await tx<{
      id: string;
      level: Held["project_level"];
      archived: boolean;
      name: string;
      last_number: number;
    }>`
      select id, level, name, last_number, archived_at is not null as archived from project
      where id in (${at.project_id}, ${toId}) order by id for update
    `;
    const [from, to] = [at.project_id, toId].map((one) => held.find((row) => row.id === one));
    if (!from) throw missingPackage();
    if (!to) throw missing();
    await requireLevel(tx, actor.id, to.id, LEVEL.work);
    // A project that asks for less care: only who manages the one it leaves may do it.
    const looser = from.level !== to.level && stricter(from.level, to.level) === from.level;
    await requireLevel(tx, actor.id, from.id, looser ? LEVEL.manage : LEVEL.work);
    if (from.archived || to.archived) throw new ProjectError("Ese proyecto está archivado.");
    const root = await holdPackage(tx, actor, id);
    if (root.project_id !== from.id)
      throw new ProjectError("Alguien lo está moviendo: prueba otra vez.", "conflict");
    const ids = (await treeOf(tx, from.id, id)).map((row) => row.id).join("\n");
    // Once started, taking it where the rules are others would be a way around its flow.
    if ((await checkFits(tx, ids, to.id)) && root.mine < LEVEL.manage)
      throw new ProjectError(
        "Ya está en marcha y allí sigue otro flujo: solo lo mueve quien dirige el proyecto.",
        "forbidden",
      );
    const types = await tx<{ type_id: string }>`
      select distinct type_id from work_package where id = any(string_to_array(${ids}, E'\\n'))
    `;
    await requireCreates(
      tx,
      actor,
      to.id,
      types.map((one) => one.type_id),
    );
    const ticket = await tx`
      select 1 from desk_ticket where package_id = any(string_to_array(${ids}, E'\\n')) limit 1
    `;
    if (ticket[0])
      throw new ProjectError("Un ticket se queda en el proyecto donde se pidió: relaciona otro.");
    // Others manage the other project, and they would see it.
    const secret = await tx`
      select 1 from work_package where id = any(string_to_array(${ids}, E'\\n')) and reserved limit 1
    `;
    if (secret[0] && root.mine < LEVEL.manage)
      throw new ProjectError("Solo quien dirige el proyecto se lleva algo reservado.", "forbidden");
    const moving = await tx<Placed>`
      select id, number, version, parent_id, team_id, assignee_id, responsible_id,
        found_version_id, target_version_id, sprint_id
      from work_package where id = any(string_to_array(${ids}, E'\\n'))
      order by number for update
    `;
    const now = Date.now();
    await tx`
      insert into work_alias (project_id, number, package_id)
      select project_id, number, id from work_package where id = any(string_to_array(${ids}, E'\\n'))
    `;
    // In one statement: a parent and those inside it have to change project together.
    await tx`
      update work_package w set project_id = ${to.id}, number = ${Number(to.last_number)}::bigint + n.place,
        position = ${Number(to.last_number)}::bigint + n.place, version = w.version + 1,
        updated_at = ${now}::bigint, found_version_id = null, target_version_id = null,
        sprint_id = null,
        parent_id = case when w.id = ${id} then null else w.parent_id end,
        team_id = case when exists (select 1 from project_member m
          where m.project_id = ${to.id} and m.team_id = w.team_id) then w.team_id end
      from (select id, row_number() over (order by number) as place from work_package
        where id = any(string_to_array(${ids}, E'\\n'))) n
      where n.id = w.id
    `;
    await tx`
      update project set last_number = last_number + ${moving.length}::bigint where id = ${to.id}
    `;
    const lost = await dropStrangers(tx, ids, to.id);
    // Who stays behind no longer sees what happened in it.
    await tx`update work_document set project_id = ${to.id}
      where package_id = any(string_to_array(${ids}, E'\\n'))`;
    await tx`update work_change set project_id = ${to.id}
      where package_id = any(string_to_array(${ids}, E'\\n'))`;
    const codes = await tx<{ project_id: string; code: string }>`
      select project_id, code from project_code
      where current and project_id in (${from.id}, ${to.id})
    `;
    const codeOf = (one: string) => codes.find((row) => row.project_id === one)?.code ?? "";
    const fresh = await tx<Placed>`
      select id, number, version, parent_id, team_id, assignee_id, responsible_id,
        found_version_id, target_version_id, sprint_id
      from work_package where id = any(string_to_array(${ids}, E'\\n'))
    `;
    const refs = new Map<string, string>();
    for (const row of fresh) {
      const old = moving.find((one) => one.id === row.id)!;
      const ref = formatRef(codeOf(to.id), Number(row.number));
      refs.set(row.id, ref);
      await writeChange(
        tx,
        to.id,
        actor,
        "moved",
        [
          { field: "ref", from: formatRef(codeOf(from.id), Number(old.number)), to: ref },
          ...PLACE.filter(([, column]) => old[column] !== row[column]).map(([field, column]) => ({
            field,
            from: old[column],
            to: row[column],
          })),
        ],
        { packageId: row.id, version: row.version },
      );
    }
    return { ref: refs.get(id)!, projectId: to.id, from: from.id, lost };
  });
}

/**
 * Their types have to be used in the project they go to, and to have the states they are in. True,
 * if some that has left its start would follow another flow there.
 */
async function checkFits(tx: Sql, ids: string, toId: string): Promise<boolean> {
  const rows = await tx<{
    status_id: string;
    flow: unknown;
    was: unknown;
    same: boolean;
  }>`
    select distinct on (w.type_id, w.status_id) w.status_id, f.definition as flow,
      b.definition as was, (o.flow_id, o.flow_number) = (u.flow_id, u.flow_number) as same
    from work_package w
    join project_type o on o.project_id = w.project_id and o.type_id = w.type_id
    join work_flow_version b on b.flow_id = o.flow_id and b.number = o.flow_number
    left join project_type u on u.project_id = ${toId} and u.type_id = w.type_id
    left join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where w.id = any(string_to_array(${ids}, E'\\n'))
  `;
  for (const row of rows) {
    const flow = row.flow ? readFlow(row.flow) : null;
    if (!flow) throw new ProjectError("Ese proyecto no usa alguno de los tipos que se mueven.");
    if (!flow.statuses.includes(row.status_id))
      throw new ProjectError("En ese proyecto no existe el estado de alguno de los que se mueven.");
  }
  return rows.some((row) => !row.same && readFlow(row.was)?.start !== row.status_id);
}

/** Who does not reach the new project is no longer in the package. Their names, to say it. */
async function dropStrangers(tx: Sql, ids: string, toId: string): Promise<string[]> {
  const people = await tx<{ id: string; name: string }>`
    with asked as (
      select assignee_id as id from work_package where id = any(string_to_array(${ids}, E'\\n'))
      union
      select responsible_id from work_package where id = any(string_to_array(${ids}, E'\\n'))
      union
      select user_id from work_person where package_id = any(string_to_array(${ids}, E'\\n'))
    )
    select u.id, u.name from asked join "user" u on u.id = asked.id
    where not exists (select 1 from project_access(u.id) a where a.project_id = ${toId})
    order by lower(u.name)
  `;
  if (!people.length) return [];
  const gone = people.map((person) => person.id).join("\n");
  await tx`
    update work_package set
      assignee_id = case when assignee_id = any(string_to_array(${gone}, E'\\n')) then null
        else assignee_id end,
      responsible_id = case when responsible_id = any(string_to_array(${gone}, E'\\n')) then null
        else responsible_id end
    where id = any(string_to_array(${ids}, E'\\n'))
  `;
  await tx`
    delete from work_person where package_id = any(string_to_array(${ids}, E'\\n'))
      and user_id = any(string_to_array(${gone}, E'\\n'))
  `;
  return people.map((person) => person.name);
}

// ── The trash ────────────────────────────────────────────────────────────────

/** To the trash: with all inside it, or leaving that one level up. */
export async function trashPackage(
  sql: Sql,
  actor: Actor,
  id: string,
  inside: "with" | "up",
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.work, { tree: true, right: "deletes" });
    const within = (await treeOf(tx, row.project_id, id))
      .map((one) => one.id)
      .filter((one) => one !== id);
    const [alive] = await tx<{ n: number }>`
      select count(*)::int as n from work_package
      where id = any(string_to_array(${within.join("\n")}, E'\\n')) and deleted_at is null
    `;
    if (row.mine < LEVEL.manage && (row.author_id !== actor.id || Number(alive!.n)))
      throw new ProjectError(
        "Solo puedes eliminar lo que creaste tú y no tiene nada dentro.",
        "forbidden",
      );
    const now = Date.now();
    if (inside === "up") {
      const raised = await tx<{ id: string; version: number }>`
        update work_package set parent_id = ${row.parent_id}, version = version + 1,
          updated_at = ${now}::bigint
        where project_id = ${row.project_id} and parent_id = ${id} and deleted_at is null
        returning id, version
      `;
      for (const one of raised)
        await writeChange(
          tx,
          row.project_id,
          actor,
          "updated",
          [{ field: "parentId", from: id, to: row.parent_id }],
          { packageId: one.id, version: one.version },
        );
    }
    const going = (inside === "up" ? [id] : [id, ...within]).join("\n");
    // All with the same moment, which is how they come back together.
    const gone = await tx<{ id: string; version: number }>`
      update work_package set deleted_at = ${now}::bigint, version = version + 1
      where id = any(string_to_array(${going}, E'\\n')) and deleted_at is null returning id, version
    `;
    for (const one of gone)
      await writeChange(tx, row.project_id, actor, "deleted", [], {
        packageId: one.id,
        version: one.version,
      });
    return { projectId: row.project_id };
  });
}

/** Back with its number, and with what went to the trash with it. */
export async function restorePackage(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.work, {
      deleted: true,
      tree: true,
      links: true,
      right: "deletes",
    });
    if (row.mine < LEVEL.manage && row.author_id !== actor.id)
      throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    const ids = (await treeOf(tx, row.project_id, id)).map((one) => one.id).join("\n");
    const back = await tx<{ id: string; version: number; parent_id: string | null }>`
      update work_package w set deleted_at = null, version = version + 1,
        updated_at = ${Date.now()}::bigint,
        -- What it was in may still be in the trash.
        parent_id = case when w.id = ${id} and exists (select 1 from work_package p
          where p.id = w.parent_id and p.deleted_at is not null) then null else w.parent_id end
      where w.id = any(string_to_array(${ids}, E'\\n')) and w.deleted_at = ${row.deleted_at}::bigint
      returning id, version, parent_id
    `;
    for (const one of back) {
      // Out of one that is still in the trash.
      const freed: Change[] =
        one.id === id && one.parent_id !== row.parent_id
          ? [{ field: "parentId", from: row.parent_id, to: null }]
          : [];
      await writeChange(tx, row.project_id, actor, "undeleted", freed, {
        packageId: one.id,
        version: one.version,
      });
    }
    const links = await tx<Pick<Dependency, "from" | "to" | "type">>`
      select d.from_id as "from", d.to_id as "to", d.type from work_dependency d
      join work_package f on f.id = d.from_id and f.deleted_at is null
      join work_package t on t.id = d.to_id and t.deleted_at is null
      where d.from_id = any(string_to_array(${ids}, E'\\n'))
        or d.to_id = any(string_to_array(${ids}, E'\\n'))
    `;
    await requireSound(tx, actor, row.project_id, links.map(edgeOf));
    return { projectId: row.project_id };
  });
}

/** For good, from the trash, with what went there with it. Its history goes with it; that of the project says which one it was. */
export async function purgePackage(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<{ projectId: string; ref: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.manage, { deleted: true, tree: true });
    const ref = formatRef(row.code, row.number);
    const ids = (await treeOf(tx, row.project_id, id)).map((one) => one.id).join("\n");
    const [logged] = await tx`
      select 1 from work_time_entry where package_id = any(string_to_array(${ids}, E'\\n')) limit 1
    `;
    if (logged)
      throw new ProjectError(
        "Tiene horas apuntadas: no se elimina para siempre mientras exista el proyecto.",
      );
    const gone = await tx<{ number: number }>`
      delete from work_package where id = any(string_to_array(${ids}, E'\\n'))
        and deleted_at = ${row.deleted_at}::bigint returning number
    `;
    for (const { number } of gone)
      await writeChange(tx, row.project_id, actor, "purged", [
        { field: "ref", from: formatRef(row.code, Number(number)), to: null },
      ]);
    return { projectId: row.project_id, ref };
  });
}

// ── From a template ──────────────────────────────────────────────────────────

/**
 * The packages of a template in a project just made: how long each one takes and what it waits for,
 * but neither their people nor their dates.
 */
export async function copyPackages(
  tx: Sql,
  actor: Actor,
  templateId: string,
  projectId: string,
): Promise<void> {
  const now = Date.now();
  const rows = await tx<{ id: string }>`
    with old as (
      select w.id, gen_random_uuid()::text as made, row_number() over (order by w.number) as place
      from work_package w where w.project_id = ${templateId} and w.deleted_at is null and not w.reserved
    )
    insert into work_package (id, project_id, number, type_id, parent_id, title, description,
      acceptance, status_id, priority_id, severity_id, author_id, author_name, team_id, level,
      labels, position, created_at, updated_at, schedule_mode, duration_days, duration_from,
      estimated_minutes, allocation_percent, weight, story_points, fields)
    select old.made, ${projectId}, old.place, w.type_id, up.made, w.title, w.description,
      w.acceptance, f.definition ->> 'start', w.priority_id, w.severity_id, ${actor.id},
      ${actor.name}, w.team_id, w.level, w.labels, old.place, ${now}::bigint, ${now}::bigint,
      w.schedule_mode, w.duration_days, w.duration_from, w.estimated_minutes, w.allocation_percent, w.weight,
      w.story_points,
      -- Those that name somebody, a day or something else of that project stay in it.
      (select coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb) from jsonb_each(w.fields) k
        join work_field d on d.id = k.key and d.type not in
          ('user', 'team', 'project', 'package', 'document', 'date', 'datetime'))
    from old join work_package w on w.id = old.id left join old up on up.id = w.parent_id
    join project_type u on u.project_id = ${projectId} and u.type_id = w.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    returning id
  `;
  await tx`update project set last_number = ${rows.length}::bigint where id = ${projectId}`;
  // Numbered in the same order: that is how each one finds the one it was made from.
  await tx`
    with old as (
      select id, row_number() over (order by number) as place from work_package
      where project_id = ${templateId} and deleted_at is null and not reserved)
    insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_by, created_at)
    select gen_random_uuid()::text, f.id, t.id, d.type, d.lag, d.lag_unit, ${actor.id}, ${now}::bigint
    from work_dependency d join old a on a.id = d.from_id join old b on b.id = d.to_id
    join work_package f on f.project_id = ${projectId} and f.number = a.place
    join work_package t on t.project_id = ${projectId} and t.number = b.place
  `;
  await tx`
    insert into work_change (project_id, at, actor_id, actor_name, kind, package_id, version)
    select ${projectId}, ${now}::bigint, ${actor.id}, ${actor.name}, 'created', id, 1
    from work_package where project_id = ${projectId} order by number
  `;
}
