import { randomUUID } from "node:crypto";
import {
  checkFlow,
  checkMove,
  flowDiff,
  flowSchema,
  isClosed,
  lostStatuses,
  movedStatus,
  readFlow,
  type Catalogue,
  type Category,
  type Flow,
  type FlowProblem,
  type StatusMap,
} from "@/domain/projects/flow";
import type { Problem } from "@/domain/projects/fields";
import type { Sql } from "@/lib/db";
import { holdOpenProject, LEVEL, ProjectError, requireLevel, type Actor } from "./access.ts";
import { cleanName, holdSetup, requireConfigures } from "./catalog.ts";

/**
 * The types of package and their workflows. A published version never changes: another one is
 * published, and each project goes to it when somebody takes it there, with all its packages.
 */

export type WorkType = {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  planning: "work" | "summary" | "milestone";
  issue: boolean;
  template: string;
  flowId: string;
  archived: boolean;
};
export type FlowListed = {
  id: string;
  name: string;
  archived: boolean;
  /** The last one published; null, none yet. */
  number: number | null;
  published: Flow | null;
  draft: Flow | null;
  /** Of the draft: what is saved over it has to have seen it. */
  stamp: number | null;
  /** How many projects are on each version. */
  uses: { number: number; projects: number }[];
};

export async function readSetup(sql: Sql): Promise<{ types: WorkType[]; flows: FlowListed[] }> {
  const [types, flows, versions, uses] = await Promise.all([
    sql<WorkType>`
      select id, name, description, icon, color, planning, issue, template, flow_id as "flowId",
        archived from work_type order by archived, position, id
    `,
    sql<{ id: string; name: string; archived: boolean }>`
      select id, name, archived from work_flow order by archived, lower(name), id
    `,
    sql<{
      flow_id: string;
      number: number;
      state: string;
      definition: unknown;
      created_at: number;
    }>`
      select flow_id, number, state, definition, created_at from work_flow_version f
      where state = 'draft' or number = (select max(number) from work_flow_version l
        where l.flow_id = f.flow_id and l.state = 'published')
    `,
    sql<{ flow_id: string; number: number; projects: number }>`
      select flow_id, flow_number as number, count(distinct project_id)::int as projects
      from project_type group by 1, 2 order by 2
    `,
  ]);
  return {
    types,
    flows: flows.map((flow) => {
      const of = (state: string) =>
        versions.find((one) => one.flow_id === flow.id && one.state === state);
      const [last, draft] = [of("published"), of("draft")];
      return {
        ...flow,
        number: last?.number ?? null,
        published: last ? readFlow(last.definition) : null,
        draft: draft ? readFlow(draft.definition) : null,
        stamp: draft ? Number(draft.created_at) : null,
        uses: uses
          .filter((one) => one.flow_id === flow.id)
          .map(({ number, projects }) => ({ number, projects: Number(projects) })),
      };
    }),
  };
}

// ── Types ────────────────────────────────────────────────────────────────────

export async function saveType(
  sql: Sql,
  actor: Actor,
  input: Omit<WorkType, "id"> & { id?: string; everywhere: boolean },
): Promise<string> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    const taken = await tx`
      select 1 from work_type where lower(name) = lower(${name}) and id <> ${input.id ?? ""}
    `;
    if (taken[0]) throw new ProjectError("Ya hay un tipo con ese nombre.");
    const number = await lastPublished(tx, input.flowId);
    const id = input.id ?? randomUUID();
    const description = input.description.trim().slice(0, 500);
    const template = input.template.trim().slice(0, 20_000);
    if (input.id) {
      const [was] = await tx<{ planning: string }>`select planning from work_type where id = ${id}`;
      if (!was) throw new ProjectError("Eso ya no existe.", "missing");
      if (was.planning !== input.planning) {
        const used = await tx`select 1 from work_package where type_id = ${id} limit 1`;
        if (used[0])
          throw new ProjectError("Hay paquetes de ese tipo: no se cambia cómo se planifica.");
      }
      await tx`
        update work_type set name = ${name}, description = ${description}, icon = ${input.icon},
          color = ${input.color}, planning = ${input.planning}, issue = ${input.issue},
          template = ${template}, flow_id = ${input.flowId}, archived = ${input.archived}
        where id = ${id}
      `;
    } else
      await tx`
        insert into work_type (id, name, description, icon, color, planning, issue, template,
          flow_id, position)
        values (${id}, ${name}, ${description}, ${input.icon}, ${input.color}, ${input.planning},
          ${input.issue}, ${template}, ${input.flowId},
          (select coalesce(max(position), 0) + 1 from work_type))
      `;
    const left = await tx`select 1 from work_type where not archived limit 1`;
    if (!left[0]) throw new ProjectError("Tiene que quedar al menos un tipo.");
    // Those that exist chose theirs; a new one can be given to all at once.
    if (input.everywhere)
      await tx`
        insert into project_type (project_id, type_id, flow_id, flow_number)
        select id, ${id}, ${input.flowId}, ${number}::integer from project where archived_at is null
        on conflict do nothing
      `;
    return id;
  });
}

async function lastPublished(tx: Sql, flowId: string): Promise<number> {
  const [last] = await tx<{ number: number | null }>`
    select max(v.number) as number from work_flow_version v
    join work_flow f on f.id = v.flow_id and not f.archived
    where v.flow_id = ${flowId} and v.state = 'published'
  `;
  if (!last?.number) throw new ProjectError("Ese flujo no está publicado.");
  return last.number;
}

/** Use a type in a project, or stop using it while it has none. */
export async function setTypeUse(
  sql: Sql,
  actor: Actor,
  { projectId, typeId, on }: { projectId: string; typeId: string; on: boolean },
): Promise<void> {
  await sql.transaction(async (tx) => {
    // Before the project: giving a type to all of them goes in that order too.
    await holdSetup(tx);
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    if (on) {
      const [type] = await tx<{ flow_id: string }>`
        select flow_id from work_type where id = ${typeId} and not archived
      `;
      if (!type) throw new ProjectError("Eso ya no existe.", "missing");
      const number = await lastPublished(tx, type.flow_id);
      await tx`
        insert into project_type (project_id, type_id, flow_id, flow_number)
        values (${projectId}, ${typeId}, ${type.flow_id}, ${number}::integer) on conflict do nothing
      `;
      return;
    }
    const used = await tx`
      select 1 from work_package where project_id = ${projectId} and type_id = ${typeId} limit 1
    `;
    if (used[0])
      throw new ProjectError("Hay paquetes de ese tipo en el proyecto, quizá en la papelera.");
    await tx`delete from work_type_field where project_id = ${projectId} and type_id = ${typeId}`;
    await tx`delete from project_type where project_id = ${projectId} and type_id = ${typeId}`;
    const left = await tx`select 1 from project_type where project_id = ${projectId} limit 1`;
    if (!left[0]) throw new ProjectError("Tiene que quedar al menos un tipo.");
  });
}

// ── Drafts and versions ──────────────────────────────────────────────────────

/** Where each problem of a flow is, for the editor. */
const asProblems = (problems: readonly FlowProblem[]): Problem[] =>
  problems.map(({ transition, status, ...fault }) => ({
    field: transition ? `transition:${transition}` : status ? `status:${status}` : "",
    ...fault,
  }));

/** Write the draft of a flow, or of a new one. What works in it is only asked to publish it. */
export async function saveDraft(
  sql: Sql,
  actor: Actor,
  input: {
    id?: string;
    name: string;
    definition: unknown;
    stamp: number | null;
    archived: boolean;
  },
): Promise<{ id: string; stamp: number | null }> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  const read = flowSchema.safeParse(input.definition);
  if (input.definition !== null && !read.success)
    throw new ProjectError("Ese flujo no se puede leer.");
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    const id = input.id ?? randomUUID();
    const taken =
      await tx`select 1 from work_flow where lower(name) = lower(${name}) and id <> ${id}`;
    if (taken[0]) throw new ProjectError("Ya hay un flujo con ese nombre.");
    if (input.id) {
      const known = await tx`
        update work_flow set name = ${name}, archived = ${input.archived} where id = ${id} returning id
      `;
      if (!known[0]) throw new ProjectError("Eso ya no existe.", "missing");
      const used = await tx`select 1 from work_type where flow_id = ${id} and not archived limit 1`;
      if (input.archived && used[0])
        throw new ProjectError("Lo usa algún tipo: dale otro flujo antes de archivarlo.");
    } else await tx`insert into work_flow (id, name) values (${id}, ${name})`;
    if (!read.success) return { id, stamp: input.stamp };
    const [draft] = await tx<{ number: number; created_at: number }>`
      select number, created_at from work_flow_version where flow_id = ${id} and state = 'draft'
    `;
    if ((draft ? Number(draft.created_at) : null) !== input.stamp)
      throw new ProjectError(
        "Alguien lo cambió mientras lo editabas. Mira cómo está ahora y repite tu cambio.",
        "conflict",
      );
    const stamp = Math.max(Date.now(), (input.stamp ?? 0) + 1);
    await tx`
      insert into work_flow_version (flow_id, number, state, definition, author_name, created_at)
      values (${id}, coalesce(${draft?.number ?? null}::integer,
          (select coalesce(max(number), 0) + 1 from work_flow_version where flow_id = ${id})), 'draft', ${JSON.stringify(read.data)}::jsonb, ${actor.name}, ${stamp}::bigint)
      on conflict (flow_id, number) do update set definition = excluded.definition,
        author_name = excluded.author_name, created_at = excluded.created_at
    `;
    return { id, stamp };
  });
}

export async function dropDraft(sql: Sql, actor: Actor, flowId: string): Promise<void> {
  requireConfigures(actor);
  await sql.transaction(async (tx) => {
    await holdSetup(tx);
    await tx`delete from work_flow_version where flow_id = ${flowId} and state = 'draft'`;
    // One that was never published is nothing without its draft.
    await tx`
      delete from work_flow f where id = ${flowId}
        and not exists (select 1 from work_flow_version v where v.flow_id = f.id)
        and not exists (select 1 from work_type t where t.flow_id = f.id)
    `;
  });
}

async function catalogueFor(sql: Sql, flowId: string): Promise<Catalogue> {
  const [statuses, roles, fields, given] = await Promise.all([
    sql<Catalogue["statuses"][number]>`
      select id, category, archived from work_choice where kind = 'status'
    `,
    sql<Catalogue["roles"][number]>`select id, level, archived from project_role`,
    // Of the types that use it, and only what is in the form of the type: a project may lack its own.
    sql<{ id: string }>`
      select distinct x.field_id as id from work_type_field x
      join work_field d on d.id = x.field_id and not d.archived
      where x.project_id is null and not x.hidden and (
        exists (select 1 from work_type t where t.id = x.type_id and t.flow_id = ${flowId})
        or exists (select 1 from project_type u where u.type_id = x.type_id and u.flow_id = ${flowId}))
    `,
    sql<{ role_id: string }>`select distinct role_id from project_member`,
  ]);
  return {
    statuses,
    roles,
    fields: new Set(fields.map((row) => row.id)),
    given: new Set(given.map((row) => row.role_id)),
  };
}

/** What would stop a draft from being published, and what is worth a look. */
export async function reviewFlow(sql: Sql, actor: Actor, flowId: string, definition: unknown) {
  requireConfigures(actor);
  const flow = readFlow(definition);
  if (!flow) throw new ProjectError("Ese flujo no se puede leer.");
  const { stops, warns } = checkFlow(flow, await catalogueFor(sql, flowId));
  return { stops: asProblems(stops), warns: asProblems(warns) };
}

export async function publishFlow(
  sql: Sql,
  actor: Actor,
  { id, stamp }: { id: string; stamp: number },
): Promise<{ number: number; name: string; says: string }> {
  requireConfigures(actor);
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    const [draft] = await tx<{
      number: number;
      definition: unknown;
      created_at: number;
      name: string;
    }>`
      select v.number, v.definition, v.created_at, f.name from work_flow_version v
      join work_flow f on f.id = v.flow_id where v.flow_id = ${id} and v.state = 'draft'
    `;
    if (!draft) throw new ProjectError("No hay ningún borrador que publicar.", "missing");
    if (Number(draft.created_at) !== stamp)
      throw new ProjectError(
        "Alguien lo cambió mientras lo editabas. Mira cómo está ahora y repite tu cambio.",
        "conflict",
      );
    const flow = readFlow(draft.definition);
    if (!flow) throw new ProjectError("Ese flujo no se puede leer.");
    const { stops } = checkFlow(flow, await catalogueFor(tx, id));
    if (stops.length)
      throw new ProjectError(
        "El flujo tiene algo que corregir antes de publicarlo.",
        "invalid",
        asProblems(stops),
      );
    const [last] = await tx<{ definition: unknown }>`
      select definition from work_flow_version where flow_id = ${id} and state = 'published'
      order by number desc limit 1
    `;
    const names = new Map(
      (
        await tx<{ id: string; name: string }>`
          select id, name from work_choice where kind = 'status'
        `
      ).map((row) => [row.id, row.name]),
    );
    const { states, transitions, protects } = flowDiff(
      last ? readFlow(last.definition) : null,
      flow,
    );
    const called = (ids: string[]) => ids.map((one) => names.get(one) ?? one);
    const says = [
      ["estados nuevos", called(states.added)],
      ["estados que se quitan", called(states.removed)],
      ["pasos nuevos", transitions.added],
      ["pasos que se quitan", transitions.removed],
      ["pasos que cambian", transitions.changed],
    ]
      .flatMap(([what, list]) =>
        list!.length ? [`${what as string}: ${(list as string[]).join(", ")}`] : [],
      )
      .concat(protects ? ["cambian los campos protegidos"] : [])
      .join("; ");
    await tx`
      update work_flow_version set state = 'published', published_at = ${Date.now()}::bigint,
        author_name = ${actor.name} where flow_id = ${id} and number = ${draft.number}
    `;
    return { number: draft.number, name: draft.name, says };
  });
}

// ── Taking a project to another version ──────────────────────────────────────

export type FlowUse = {
  projectId: string;
  projectName: string;
  typeId: string;
  typeName: string;
  flowId: string;
  number: number;
  /** The flow its type has now, and its last version. */
  next: { flowId: string; number: number; name: string };
  /** The states with packages that the new one does not have, with how many. */
  lost: { status: string; count: number }[];
  statuses: string[];
};

/** Where a project, or each of those one manages, is behind the flow of its types. */
export async function flowUses(sql: Sql, actor: Actor, projectId?: string): Promise<FlowUse[]> {
  if (projectId) await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  else requireConfigures(actor);
  const rows = await sql<{
    project_id: string;
    project: string;
    type_id: string;
    type: string;
    flow_id: string;
    flow_number: number;
    next_id: string;
    next_number: number;
    next_name: string;
    definition: unknown;
  }>`
    select u.project_id, p.name as project, u.type_id, t.name as type, u.flow_id, u.flow_number,
      f.flow_id as next_id, f.number as next_number, w.name as next_name, f.definition
    from project_type u join project p on p.id = u.project_id and p.archived_at is null
    join project_access(${actor.id}) a on a.project_id = p.id and a.level = 3
    join work_type t on t.id = u.type_id join work_flow w on w.id = t.flow_id
    join work_flow_version f on f.flow_id = t.flow_id and f.number = (
      select max(number) from work_flow_version l where l.flow_id = t.flow_id and l.state = 'published')
    where (u.flow_id, u.flow_number) is distinct from (f.flow_id, f.number)
      and (${projectId ?? null}::text is null or p.id = ${projectId ?? null})
    order by lower(p.name), p.id, t.position limit 500
  `;
  const counts = rows.length
    ? await sql<{ project_id: string; type_id: string; status_id: string; n: number }>`
        select project_id, type_id, status_id, count(*)::int as n from work_package
        where project_id = any(string_to_array(${[...new Set(rows.map((row) => row.project_id))].join("\n")}, E'\\n'))
        group by 1, 2, 3
      `
    : [];
  return rows.flatMap((row) => {
    const next = readFlow(row.definition);
    if (!next) return [];
    const here = new Map(
      counts
        .filter((one) => one.project_id === row.project_id && one.type_id === row.type_id)
        .map((one) => [one.status_id, Number(one.n)]),
    );
    return [
      {
        projectId: row.project_id,
        projectName: row.project,
        typeId: row.type_id,
        typeName: row.type,
        flowId: row.flow_id,
        number: row.flow_number,
        next: { flowId: row.next_id, number: row.next_number, name: row.next_name },
        lost: lostStatuses(here, next),
        statuses: next.statuses,
      },
    ];
  });
}

/** One type of one project to the last version of its flow, all its packages in the same moment. */
export async function moveFlow(
  sql: Sql,
  actor: Actor,
  ask: { projectId: string; typeId: string; flowId: string; number: number; map: StatusMap },
): Promise<{ moved: number }> {
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    // `for update`: nobody makes nor changes a package of it meanwhile.
    await holdOpenProject(tx, ask.projectId);
    await requireLevel(tx, actor.id, ask.projectId, LEVEL.manage);
    const [next] = await tx<{ definition: unknown; name: string }>`
      select v.definition, t.name from work_type t join work_flow_version v on v.flow_id = t.flow_id
      join project_type u on u.type_id = t.id and u.project_id = ${ask.projectId}
      where t.id = ${ask.typeId} and v.flow_id = ${ask.flowId} and v.number = ${ask.number}
        and v.number = (select max(number) from work_flow_version
          where flow_id = v.flow_id and state = 'published')
    `;
    const flow = next && readFlow(next.definition);
    if (!flow)
      throw new ProjectError(
        "Ya no es la última versión de ese flujo: vuelve a mirar.",
        "conflict",
      );
    const counts = await tx<{ status_id: string; n: number }>`
      select status_id, count(*)::int as n from work_package
      where project_id = ${ask.projectId} and type_id = ${ask.typeId} group by 1
    `;
    const here = new Map(counts.map((row) => [row.status_id, Number(row.n)]));
    const problems = checkMove(here, flow, ask.map);
    if (problems.length)
      throw new ProjectError(
        "Falta decir a dónde van algunos estados.",
        "invalid",
        asProblems(problems),
      );
    const categories = new Map(
      (
        await tx<{ id: string; category: Category }>`
          select id, category from work_choice where kind = 'status'
        `
      ).map((row) => [row.id, row.category]),
    );
    const closes = (status: string) => isClosed(categories.get(status) ?? "open");
    // Closing is what the steps are for.
    const shut = Object.entries(ask.map).filter(([from, to]) => !closes(from) && closes(to));
    if (shut.length) {
      const message = "Lo que está abierto no pasa a un estado cerrado.";
      const fields = shut.map(([status]) => ({ field: `status:${status}`, message }));
      throw new ProjectError(message, "invalid", fields);
    }
    const now = Date.now();
    await tx`
      update work_approval set state = 'void', ended_at = ${now}::bigint where state = 'waiting'
        and package_id in (select id from work_package
          where project_id = ${ask.projectId} and type_id = ${ask.typeId})
    `;
    await tx`
      update project_type set flow_id = ${ask.flowId}, flow_number = ${ask.number}::integer
      where project_id = ${ask.projectId} and type_id = ${ask.typeId}
    `;
    let moved = 0;
    for (const [from] of here) {
      const to = movedStatus(from, flow, ask.map);
      if (to === from) continue;
      const closed = closes(to);
      const rows = await tx`
        with done as (
          update work_package set status_id = ${to}, version = version + 1, updated_at = ${now}::bigint,
            closed_at = case when ${closed}::boolean then coalesce(closed_at, ${now}::bigint) end
          where project_id = ${ask.projectId} and type_id = ${ask.typeId} and status_id = ${from}
          returning id, version
        )
        insert into work_change (project_id, at, actor_id, actor_name, kind, changes, package_id, version)
        select ${ask.projectId}, ${now}::bigint, ${actor.id}, ${actor.name}, 'moved-state',
          ${JSON.stringify([{ field: "statusId", from, to }])}::jsonb, id, version from done
        returning id
      `;
      moved += rows.length;
    }
    await tx`
      insert into work_change (project_id, at, actor_id, actor_name, kind, changes)
      values (${ask.projectId}, ${now}::bigint, ${actor.id}, ${actor.name}, 'flow-moved',
        ${JSON.stringify([
          { field: "typeId", to: ask.typeId },
          { field: "flow", to: String(ask.number) },
        ])}::jsonb)
    `;
    return { moved };
  });
}
