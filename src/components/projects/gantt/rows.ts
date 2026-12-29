import type { DaySpan } from "@/domain/projects/gantt";
import type { ReadPlan } from "@/server/projects/planning";
import type { GanttRow } from "./types";

/** The rows as they are drawn; of a simulation, where they would be, and under them where they are. */
export function rowsOf(
  plan: ReadPlan,
  real: ReadPlan | null,
  base: ReadonlyMap<string, DaySpan> | null,
): GanttRow[] {
  const were = new Map<string, DaySpan>(real ? [] : base);
  for (const { id, start, finish } of real?.rows ?? [])
    if (start && finish) were.set(id, { start, finish });
  return plan.rows.map((row) => {
    const { start, finish, days } = (real && row.next) || row;
    return {
      id: row.id,
      parentId: row.parentId,
      code: row.ref,
      title: row.title,
      kind: row.kind,
      mode: row.mode,
      start,
      finish,
      notBefore: row.notBefore,
      deadline: row.deadline,
      baseline: were.get(row.id) ?? null,
      days,
      float: row.float,
      progress: row.progress,
      critical: row.critical,
      blocked: row.blocked,
      done: row.done,
      movable: row.movable,
      resizable: row.resizable,
    };
  });
}
