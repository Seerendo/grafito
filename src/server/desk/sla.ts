import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "@/server/projects/access";

/** What a queue promises: how long until the first answer and until it is solved, by priority. */

export type Promised = {
  /** Null: for the priorities that have none of their own. */
  priorityId: string | null;
  /** Minutes of the calendar of the project; null, nothing is promised. */
  first: number | null;
  solve: number | null;
};
export type Sla = { pauses: string[]; promises: Promised[] };

export async function slaOf(sql: Sql, queueIds: readonly string[]): Promise<Map<string, Sla>> {
  const ids = queueIds.join("\n");
  const queues = await sql<{ id: string; pauses: string[] }>`
    select id, sla_pauses as pauses from desk_queue where id = any(string_to_array(${ids}, E'\\n'))
  `;
  const rows = await sql<Promised & { queue_id: string }>`
    select queue_id, priority_id as "priorityId", first_minutes as first, solve_minutes as solve
    from desk_sla s left join work_choice c on c.id = s.priority_id
    where queue_id = any(string_to_array(${ids}, E'\\n')) order by c.position nulls first, s.id
  `;
  return new Map(
    queues.map(({ id, pauses }) => [
      id,
      {
        pauses,
        promises: rows
          .filter((row) => row.queue_id === id)
          .map(({ priorityId, first, solve }) => ({ priorityId, first, solve })),
      },
    ]),
  );
}

/** Save all that a queue promises. The open tickets go by it from now on; the closed ones stay. */
export async function saveSla(sql: Sql, actor: Actor, queueId: string, sla: Sla): Promise<void> {
  const seen = sla.promises.map((one) => one.priorityId);
  if (new Set(seen).size !== seen.length)
    throw new ProjectError("Hay dos plazos para la misma prioridad.");
  if (sla.promises.some((one) => one.first === null && one.solve === null))
    throw new ProjectError("Cada plazo necesita al menos un tiempo.");
  await sql.transaction(async (tx) => {
    const [queue] = await tx<{ project_id: string; name: string }>`
      select project_id, name from desk_queue where id = ${queueId}
    `;
    if (!queue) throw new ProjectError("Esa cola ya no existe.", "missing");
    await holdOpenProject(tx, queue.project_id);
    await requireLevel(tx, actor.id, queue.project_id, LEVEL.manage);
    const known = await tx<{ id: string; kind: string }>`
      select id, kind from work_choice where kind in ('status', 'priority')
    `;
    const isOne = (kind: string, id: string) =>
      known.some((one) => one.kind === kind && one.id === id);
    if (
      !sla.pauses.every((id) => isOne("status", id)) ||
      !seen.every((id) => id === null || isOne("priority", id))
    )
      throw new ProjectError("Ese estado o esa prioridad ya no existe.");
    await tx`
      update desk_queue set updated_at = ${Date.now()}::bigint,
        sla_pauses = array(select jsonb_array_elements_text(${JSON.stringify(sla.pauses)}::jsonb))
      where id = ${queueId}
    `;
    await tx`delete from desk_sla where queue_id = ${queueId}`;
    for (const one of sla.promises)
      await tx`
        insert into desk_sla (id, queue_id, priority_id, first_minutes, solve_minutes)
        values (${randomUUID()}, ${queueId}, ${one.priorityId}, ${one.first}, ${one.solve})
      `;
    await tx`
      update desk_clock set look_at = 0 where not ended and package_id in (
        select package_id from desk_ticket where queue_id = ${queueId})
    `;
    await writeChange(tx, queue.project_id, actor, "queue-sla", [
      { field: "name", to: queue.name },
    ]);
  });
}
