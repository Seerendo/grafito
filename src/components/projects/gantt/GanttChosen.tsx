import { CalendarDays, Crosshair, SquareArrowOutUpRight } from "lucide-react";
import { t } from "@/app/i18n";
import { dateText, daysText, progressText, spanOf, spanText } from "./text";
import type { GanttRow } from "./types";

const DO =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40";

/**
 * Of the chosen row, what a narrow drawing has no room for: its whole title, and what can be done
 * with it. A tap on a row chooses it.
 */
export function GanttChosen({
  row,
  onShow,
  onDates,
  onOpen,
}: {
  row: GanttRow;
  onShow: () => void;
  onDates?: () => void;
  onOpen: () => void;
}) {
  const span = spanOf(row);
  const milestone = row.kind === "milestone";
  return (
    <div data-ui="gantt-chosen" className="shrink-0 border-t border-line px-3 pt-2 pb-1">
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="mr-1.5 text-xs text-muted">{row.code}</span>
        {row.title}
      </p>
      <div className="flex items-center">
        <p className="flex min-w-0 flex-1 flex-wrap gap-x-3 text-xs text-muted">
          {[
            span ? (milestone ? dateText(span.finish) : spanText(span)) : t("Sin fechas"),
            span && !milestone ? daysText(row) : "",
            progressText(row),
          ]
            .filter(Boolean)
            .map((one) => (
              <span key={one}>{one}</span>
            ))}
        </p>
        <button
          type="button"
          className={DO}
          disabled={!span}
          onClick={onShow}
          aria-label={t("Ir a la tarea {0}", { 0: row.title })}
        >
          <Crosshair aria-hidden="true" className="size-4" />
        </button>
        {onDates ? (
          <button
            type="button"
            className={DO}
            onClick={onDates}
            aria-label={t("Cambiar fechas de {0}", { 0: row.title })}
          >
            <CalendarDays aria-hidden="true" className="size-4" />
          </button>
        ) : null}
        <button
          type="button"
          className={DO}
          onClick={onOpen}
          aria-label={t("Abrir {0}", { 0: row.title })}
        >
          <SquareArrowOutUpRight aria-hidden="true" className="size-4" />
        </button>
      </div>
    </div>
  );
}
