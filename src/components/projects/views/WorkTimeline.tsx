import { CalendarOff, ListTodo } from "lucide-react";
import { useMemo, useState } from "react";
import { intl, t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { useAllWork } from "@/app/projects/use-work";
import { groupName, keyOf, namesIn, type View } from "@/app/projects/views";
import { localDay } from "@/app/projects/work";
import { GanttExport } from "@/components/projects/gantt/Export";
import { Gantt } from "@/components/projects/gantt/Gantt";
import type { GanttLink, GanttRow } from "@/components/projects/gantt/types";
import { daysOf, TIMELINE_MOST, timelineOf, type Layout } from "@/domain/projects/query";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";

const NO_LINKS: readonly GanttLink[] = [];
/** Ids of the rows of the groups, which no package can have. */
const GROUP = "group:";

const isGroup = (id: string) => id.startsWith(GROUP);
const many = (count: number) => count.toLocaleString(intl());

/**
 * The same question as the table, drawn in time: a row for each group and its packages under it.
 * It is only looked at: the dates are changed in the package or in the plan.
 */
export function WorkTimeline({
  view,
  options,
  projectId,
  title,
  onLayout,
  onOpen,
  onUndated,
}: {
  view: View;
  options: WorkOptions;
  projectId: string | null;
  title: string;
  onLayout: (layout: Partial<Layout>) => void;
  onOpen: (ref: string) => void;
  /** The table, with those that have no dates. */
  onUndated: () => void;
}) {
  const { found, error, read } = useAllWork(view, projectId, TIMELINE_MOST);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { group, zoom } = view.layout;
  const today = localDay();

  const drawn = useMemo(() => {
    if (!found) return null;
    const names = { ...namesIn(found.packages), ...found.names };
    const { groups, undated } = timelineOf(found.packages, (item) =>
      group ? keyOf(item, group) : "",
    );
    const rows: GanttRow[] = [];
    const refs = new Map<string, string>();
    for (const one of groups) {
      const parent = group ? `${GROUP}${one.key}` : null;
      if (parent)
        rows.push({
          ...NOTHING,
          id: parent,
          code: "",
          title: `${groupName(group!, one.key, options, names)} (${many(one.items.length)})`,
          kind: "summary",
          start: one.span?.start ?? null,
          finish: one.span?.finish ?? null,
        });
      for (const item of one.items) {
        refs.set(item.id, item.ref);
        rows.push(rowOf(item, parent));
      }
    }
    return { rows, refs, undated };
  }, [found, group, options]);

  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!found || !drawn)
    return (
      <p role="status" className="text-sm text-muted">
        {read ? t("Cargando… {0}", { 0: many(read) }) : t("Cargando…")}
      </p>
    );
  if (!found.packages.length)
    return (
      <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
        <ListTodo aria-hidden="true" className="size-9 text-faint" />
        <p className="max-w-md text-sm text-muted">{t("No hay ningún paquete así.")}</p>
      </div>
    );

  const open = (id: string) => {
    const ref = drawn.refs.get(id);
    if (ref) onOpen(ref);
    // A group opens and closes, as its arrow does.
    else toggle(id, closed.has(id));
  };
  const toggle = (id: string, on: boolean) =>
    setClosed((was) => {
      const next = new Set(was);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const left = found.total - found.packages.length;
  return (
    <div data-ui="work-timeline" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
        {drawn.undated ? (
          <p className="flex flex-wrap items-center gap-2">
            <CalendarOff aria-hidden="true" className="size-4 shrink-0" />
            <span>
              {drawn.undated === 1
                ? t("1 sin fechas no se dibuja.")
                : t("{0} sin fechas no se dibujan.", { 0: many(drawn.undated) })}
            </span>
            <button type="button" onClick={onUndated} className={PLAIN}>
              {t("Verlos en la tabla")}
            </button>
          </p>
        ) : null}
        {left > 0 ? (
          <p role="status">
            {t("Se leen los primeros {0} de {1}: con más filtros se ve el resto.", {
              0: many(found.packages.length),
              1: many(found.total),
            })}
          </p>
        ) : null}
        <span className="ml-auto">
          <GanttExport
            rows={drawn.rows}
            links={NO_LINKS}
            today={today}
            zoom={zoom}
            title={title}
            isGroup={isGroup}
          />
        </span>
      </div>
      {drawn.rows.length ? (
        <div className="h-[70vh] min-h-80 overflow-hidden rounded-xl border border-line">
          <Gantt
            label={t("Cronología")}
            rows={drawn.rows}
            links={NO_LINKS}
            today={today}
            zoom={zoom}
            onZoom={(next) => onLayout({ zoom: next })}
            closed={closed}
            onToggle={toggle}
            onOpen={open}
          />
        </div>
      ) : null}
    </div>
  );
}

/** What a row of a group has that a package would say. */
const NOTHING: Omit<GanttRow, "id" | "code" | "title" | "kind"> = {
  parentId: null,
  mode: "auto",
  start: null,
  finish: null,
  notBefore: null,
  deadline: null,
  baseline: null,
  days: null,
  float: null,
  progress: null,
  critical: false,
  blocked: false,
  done: false,
  movable: false,
  resizable: false,
};

function rowOf(item: FoundPackage, parentId: string | null): GanttRow {
  const days = daysOf(item);
  return {
    ...NOTHING,
    id: item.id,
    parentId,
    code: item.ref,
    title: item.title,
    kind:
      item.type.planning === "milestone"
        ? "milestone"
        : item.type.planning === "summary"
          ? "summary"
          : "task",
    mode: item.scheduleMode,
    start: days?.start ?? null,
    finish: days?.finish ?? null,
    notBefore: item.notBefore,
    deadline: item.deadline,
    days: item.durationDays,
    blocked: item.blocked,
    done: item.closed,
  };
}
