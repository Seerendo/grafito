import { randomUUID } from "node:crypto";
import {
  checkQuery,
  groups,
  layoutSchema,
  querySchema,
  type Layout,
  type ViewInput,
  type ViewKind,
  type WorkQuery,
} from "@/domain/projects/query";
import { checkReport } from "@/domain/projects/report";
import type { Sql } from "@/lib/db";
import { storableText } from "@/domain/storable";
import { LEVEL, levelIn, ProjectError, requireLevel, writeChange, type Actor } from "./access.ts";
import { readFields } from "./forms.ts";

/** Views of the work that somebody kept, for them or for a whole project. */

export type SavedView = {
  id: string;
  projectId: string | null;
  mine: boolean;
  name: string;
  kind: ViewKind;
  query: WorkQuery;
  layout: Layout;
  version: number;
};
type ViewRow = {
  id: string;
  project_id: string | null;
  owner_id: string | null;
  name: string;
  kind: ViewKind;
  query: unknown;
  layout: unknown;
  version: number;
};
const MOST_VIEWS = 100;

/** One that can no longer be read is left out: the rest are still there. */
function read(row: ViewRow): SavedView[] {
  const query = querySchema.safeParse(row.query);
  const layout = layoutSchema.safeParse(row.layout);
  if (!query.success || !layout.success) return [];
  return [
    {
      id: row.id,
      projectId: row.project_id,
      mine: row.owner_id !== null,
      name: row.name,
      kind: row.kind,
      query: query.data,
      layout: layout.data,
      version: row.version,
    },
  ];
}

/** Those of a project, theirs there and everybody's; without a project, theirs over all of them. */
export async function readViews(
  sql: Sql,
  actor: Pick<Actor, "id">,
  projectId: string | null,
): Promise<SavedView[]> {
  if (projectId) await requireLevel(sql, actor.id, projectId, LEVEL.read);
  const rows = await sql<ViewRow>`
    select id, project_id, owner_id, name, kind, query, layout, version from work_view
    where project_id is not distinct from ${projectId}::text
      and (owner_id is null or owner_id = ${actor.id})
    order by owner_id is not null, position, updated_at, id limit ${MOST_VIEWS * 2}
  `;
  return rows.flatMap(read);
}

export function saveView(
  sql: Sql,
  actor: Actor,
  ask: { id?: string; version?: number; projectId: string | null; mine: boolean; view: ViewInput },
): Promise<{ id: string; version: number }> {
  const { projectId, mine } = ask;
  if (!projectId && !mine) throw new ProjectError("Una vista sin proyecto es solo tuya.");
  const name = storableText(ask.view.name).trim();
  // In a project it is about that project, whatever it says.
  const query = projectId ? { ...ask.view.query, projects: [projectId] } : ask.view.query;
  return sql.transaction(async (tx) => {
    // One at a time: two at once would both see room for one more.
    await tx`select pg_advisory_xact_lock(hashtext(${`grafito views ${mine ? actor.id : projectId}`}))`;
    if (projectId) await requireLevel(tx, actor.id, projectId, mine ? LEVEL.read : LEVEL.manage);
    const known = new Map((await readFields(tx)).map((field) => [field.id, field]));
    const problems = checkQuery(query, known);
    if (problems.length)
      throw new ProjectError("La consulta tiene algo que corregir.", "invalid", problems);
    if (ask.view.layout.group && !groups(ask.view.layout.group, known))
      throw new ProjectError("No se puede agrupar por ese campo.");
    const owner = mine ? actor.id : null;
    // Only a board has limits: elsewhere they would come back to one made from it.
    const { report, paper, ...rest } = ask.view.layout;
    const layout = {
      ...rest,
      limits: ask.view.kind === "board" ? rest.limits : {},
      ...(ask.view.kind === "report" && { report }),
      ...(ask.view.kind === "paper" && { paper }),
    };
    if (ask.view.kind === "report") {
      const wrong = report ? checkReport(report, known) : [{ field: "rows", message: "Falta." }];
      if (wrong.length)
        throw new ProjectError("El informe tiene algo que corregir.", "invalid", wrong);
    }
    if (ask.view.kind === "paper") {
      const wrong = paper
        ? paper.blocks.flatMap((block) =>
            block.kind === "table"
              ? [...checkQuery(block.query, known), ...checkReport(block.report, known)]
              : [],
          )
        : [{ field: "blocks", message: "Falta." }];
      if (wrong.length)
        throw new ProjectError("El informe tiene algo que corregir.", "invalid", wrong);
    }
    const saved = [name, ask.view.kind, JSON.stringify(query), JSON.stringify(layout)] as const;
    let done: { id: string; version: number } | undefined;
    if (ask.id) {
      const [was] = await tx<{ version: number }>`
        select version from work_view where id = ${ask.id}
          and project_id is not distinct from ${projectId}::text
          and owner_id is not distinct from ${owner}::text for update
      `;
      if (!was) throw new ProjectError("Esa vista ya no existe.", "missing");
      if (was.version !== ask.version)
        throw new ProjectError("Alguien cambió esta vista: ábrela otra vez.", "conflict");
      [done] = await tx<{ id: string; version: number }>`
        update work_view set name = ${saved[0]}, kind = ${saved[1]}, query = ${saved[2]}::jsonb,
          layout = ${saved[3]}::jsonb, updated_at = ${Date.now()}::bigint, version = version + 1
        where id = ${ask.id} returning id, version
      `;
    } else {
      const [count] = await tx<{ count: number }>`
        select count(*)::int as count from work_view
        where project_id is not distinct from ${projectId}::text
          and owner_id is not distinct from ${owner}::text
      `;
      if (Number(count!.count) >= MOST_VIEWS)
        throw new ProjectError("Ya hay demasiadas vistas: quita alguna.");
      [done] = await tx<{ id: string; version: number }>`
        insert into work_view (id, project_id, owner_id, name, kind, query, layout, position, updated_at)
        values (${randomUUID()}, ${projectId}, ${owner}, ${saved[0]}, ${saved[1]}, ${saved[2]}::jsonb,
          ${saved[3]}::jsonb, ${Number(count!.count)}, ${Date.now()}::bigint)
        returning id, version
      `;
    }
    if (projectId && !mine)
      await writeChange(tx, projectId, actor, "view-saved", [{ field: "name", to: name }]);
    return done!;
  });
}

export function removeView(sql: Sql, actor: Actor, id: string): Promise<void> {
  return sql.transaction(async (tx) => {
    const [view] = await tx<ViewRow>`
      select id, project_id, owner_id, name from work_view where id = ${id} for update
    `;
    const gone = () => new ProjectError("Esa vista ya no existe.", "missing");
    if (!view || (view.owner_id !== null && view.owner_id !== actor.id)) throw gone();
    if (view.owner_id === null) {
      const level = await levelIn(tx, actor.id, view.project_id!);
      if (!level) throw gone();
      if (level < LEVEL.manage)
        throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    }
    await tx`delete from work_view where id = ${id}`;
    if (view.owner_id === null)
      await writeChange(tx, view.project_id!, actor, "view-removed", [
        { field: "name", from: view.name, to: null },
      ]);
  });
}
