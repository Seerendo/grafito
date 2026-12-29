import { ChevronDown, ChevronRight } from "lucide-react";
import { memo } from "react";
import { t } from "@/app/i18n";
import type { TreeRow } from "@/domain/projects/gantt";
import { Marks } from "./Marks";
import { dateText, spanText, stateText } from "./text";
import type { GanttRow } from "./types";
import { COLUMNS, COLUMNS_WIDTH, ROW_HEIGHT, TITLE_WIDTH, type Column } from "./sizes";

function columnText(column: Column): string {
  switch (column) {
    case "title":
      return t("Título");
    case "start":
      return t("Comienzo");
    case "finish":
      return t("Fin");
    case "days":
      return t("Duración");
    case "progress":
      return t("Avance");
    case "float":
      return t("Holgura");
    case "critical":
      return t("Crítico");
    case "state":
      return t("Situación");
    case "before":
      return t("Predecesoras");
    case "deadline":
      return t("Fecha límite");
    case "baseline":
      return t("Línea base");
  }
}

function cellText(column: Column, row: GanttRow, before: string, today: string): string {
  switch (column) {
    case "title":
      return row.title;
    case "start":
      return dateText(row.start);
    case "finish":
      return dateText(row.finish);
    case "days":
      return row.days === null ? "" : `${row.days} d`;
    case "progress":
      return row.progress === null ? "" : `${row.progress} %`;
    case "float":
      return row.float === null ? "" : `${row.float} d`;
    case "critical":
      return row.critical ? t("Sí") : "";
    case "state":
      return stateText(row, today);
    case "before":
      return before;
    case "deadline":
      return dateText(row.deadline);
    case "baseline":
      return row.baseline ? spanText(row.baseline) : "";
  }
}

/** Names of the columns. All of them are there, also those the edge of the pane hides. */
export function TreeHeader({ titleWidth }: { titleWidth: number }) {
  return (
    <div role="row" aria-rowindex={1} className="flex h-full items-end">
      {COLUMNS.map(({ column, width }, at) => (
        <div
          key={column}
          role="columnheader"
          aria-colindex={at + 1}
          style={{ width: column === "title" ? titleWidth : width }}
          className="shrink-0 truncate px-2 pb-1.5 text-xs text-muted"
        >
          {columnText(column)}
        </div>
      ))}
    </div>
  );
}

/**
 * A row of the tree. The clicks are heard by the tree, through `data-toggle`. The columns the
 * edge of the pane hides exist only in the chosen row, which is the one a screen reader reads:
 * `aria-colcount` tells there are more. In every row they were a third of the work of a scroll.
 */
export const TreeLine = memo(function TreeLine({
  item,
  index,
  id,
  active,
  before,
  titleWidth,
  columns,
  stacked,
  today,
}: {
  item: TreeRow<GanttRow>;
  index: number;
  id: string;
  active: boolean;
  before: string;
  titleWidth: number;
  /** How many of them fit in the pane. */
  columns: number;
  /** Without room for them side by side, the title goes under what it is called. */
  stacked: boolean;
  today: string;
}) {
  const { row } = item;
  const Chevron = item.open ? ChevronDown : ChevronRight;
  return (
    <div
      role="row"
      id={id}
      data-row={index}
      tabIndex={active ? 0 : -1}
      aria-rowindex={index + 2}
      aria-level={item.level}
      aria-posinset={item.place}
      aria-setsize={item.siblings}
      aria-expanded={item.branch ? item.open : undefined}
      aria-selected={active}
      style={{
        top: index * ROW_HEIGHT,
        height: ROW_HEIGHT,
        width: COLUMNS_WIDTH - TITLE_WIDTH + titleWidth,
      }}
      className={`absolute left-0 flex contain-strict cursor-default items-center border-b border-line text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${active ? "bg-elevated" : "bg-surface"}`}
    >
      {(active ? COLUMNS : COLUMNS.slice(0, columns)).map(({ column, width }, at) =>
        column === "title" ? (
          <div
            key={column}
            role="rowheader"
            aria-colindex={at + 1}
            title={`${row.code} ${row.title}`}
            style={{
              width: titleWidth,
              paddingLeft: Math.min((item.level - 1) * 14, titleWidth / 3),
            }}
            className="flex h-full shrink-0 items-center gap-1 pr-2"
          >
            {item.branch ? (
              <span
                aria-hidden="true"
                data-toggle=""
                className="grid h-full w-6 shrink-0 cursor-pointer place-items-center text-muted hover:text-fg"
              >
                <Chevron className="size-4" />
              </span>
            ) : (
              <span className="w-6 shrink-0" />
            )}
            <span
              className={
                stacked
                  ? "grid min-w-0 flex-1 text-xs leading-4"
                  : "flex min-w-0 items-center gap-1"
              }
            >
              <span
                className={`text-muted ${stacked ? "truncate text-[11px]" : "shrink-0 text-xs"}`}
              >
                {row.code}
              </span>
              <span className={`truncate ${row.kind === "summary" ? "font-medium" : ""}`}>
                {row.title}
              </span>
            </span>
            <Marks row={row} today={today} />
          </div>
        ) : (
          <div
            key={column}
            role="gridcell"
            aria-colindex={at + 1}
            style={{ width }}
            className="shrink-0 truncate px-2 text-xs text-muted tabular-nums"
          >
            {cellText(column, row, before, today)}
          </div>
        ),
      )}
    </div>
  );
});
