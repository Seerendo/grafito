import { AlarmClock, Lock, Zap } from "lucide-react";
import { isLate } from "./text";
import type { GanttRow } from "./types";

/** Critical, blocked and overdue, by their shape and not only their colour. */
export function Marks({ row, today }: { row: GanttRow; today: string }) {
  return (
    <>
      {row.critical ? <Zap aria-hidden="true" className="size-3.5 shrink-0 text-danger" /> : null}
      {row.blocked ? <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted" /> : null}
      {isLate(row, today) ? (
        <AlarmClock aria-hidden="true" className="size-3.5 shrink-0 text-danger" />
      ) : null}
    </>
  );
}
