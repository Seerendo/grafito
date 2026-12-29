import {
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Maximize2,
  CalendarDays,
  ChartGantt,
  Ellipsis,
  List,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { t } from "@/app/i18n";
import { showInPage } from "@/app/projects/in-page";
import { MenuButton } from "@/components/ui/MenuButton";
import { Select } from "@/components/ui/Select";
import { dayNumber } from "@/domain/calendar/time";
import {
  DAY_WIDTH,
  boxOf,
  diamondOf,
  dragged,
  inView,
  linkIndex,
  linkType,
  timeScale,
  treeRows,
  xOf,
  ZOOMS,
  type DaySpan,
  type GanttZoom,
} from "@/domain/projects/gantt";
import { followPointer, scrollAt } from "@/lib/follow-pointer";
import { DatesDialog } from "./DatesDialog";
import { GanttChosen } from "./GanttChosen";
import { Bar, Drawing, TimeHeader } from "./GanttDrawing";
import { GanttList } from "./GanttList";
import { TreeHeader, TreeLine } from "./GanttTree";
import {
  BAR_HEIGHT,
  COLUMNS,
  columnsIn,
  COLUMNS_WIDTH,
  HEADER_HEIGHT,
  NARROW,
  reachOf,
  ROW_HEIGHT,
  rowBox,
  TITLE_WIDTH,
} from "./sizes";
import { linkText, spanOf, spanText, zoomText } from "./text";
import type { GanttLink, GanttProposal, GanttProps, GanttRow } from "./types";

/** Rows, and pixels across, that are drawn beyond what is in view, and in what steps. */
const ROWS_MORE = 8;
const ROWS_STEP = 4;
const PIXELS_MORE = 400;
const PIXELS_STEP = 200;

type Side = "start" | "finish";
type Drag =
  | { kind: "bar"; row: GanttRow; span: DaySpan }
  | {
      kind: "link";
      from: number;
      side: Side;
      x: number;
      y: number;
      to: { index: number; side: Side } | null;
    };

const NO_LINKS: readonly GanttLink[] = [];
const TOOL =
  "flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg disabled:opacity-40";

/**
 * The plan of a project: a tree with its columns, and beside it the same drawn in time. Only
 * what is in view exists in the page. It decides no date: it asks, and shows what comes back.
 */
const NO_AWAY = { before: 0, after: 0, last: -Infinity, next: Infinity };
const AWAY =
  "absolute bottom-4 z-20 flex h-11 items-center gap-2 rounded-full border border-line bg-elevated px-4 text-sm text-fg shadow-lg";

export function Gantt({
  label,
  rows,
  links,
  today,
  zoom,
  onZoom,
  closed,
  onToggle,
  onOpen,
  onChange,
  isWorking,
}: GanttProps) {
  const base = useId();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [part, setPart] = useState({ first: 0, last: 0, left: 0, right: 0 });
  const [wanted, setWanted] = useState(TITLE_WIDTH + 192);
  const [drawn, setDrawn] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** The row of the bar under the pointer: only that one has its handles. */
  const [pointed, setPointed] = useState(-1);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [waiting, setWaiting] = useState<ReadonlyMap<string, DaySpan>>(new Map());
  const [saving, setSaving] = useState(0);
  const [refused, setRefused] = useState<string | null>(null);
  /** The day in the middle of the drawing: it stays there when the scale changes. */
  const centre = useRef<number | null>(null);
  const wantsFocus = useRef(false);
  /** Bars that are only before, or only after, what is seen, and the nearest one of each side. */
  const [away, setAway] = useState(NO_AWAY);

  const narrow = box.width < NARROW;
  const asList = narrow && !drawn;
  const pane = narrow
    ? Math.min(150, box.width / 2)
    : Math.max(160, Math.min(wanted, COLUMNS_WIDTH, box.width - 240));
  const titleWidth = Math.min(TITLE_WIDTH, pane);
  const columns = columnsIn(pane);

  const list = useMemo(() => treeRows(rows, closed), [rows, closed]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const rowOf = useMemo(() => new Map(list.map((item, at) => [item.row.id, at])), [list]);
  const index = useMemo(() => linkIndex(links, rowOf, list.length), [links, rowOf, list.length]);
  const before = useMemo(() => {
    const found = new Map<string, GanttLink[]>();
    for (const link of links) {
      const same = found.get(link.to);
      if (same) same.push(link);
      else found.set(link.to, [link]);
    }
    return found;
  }, [links]);
  const scale = useMemo(() => {
    const dates = [today];
    for (const row of rows) {
      if (row.start) dates.push(row.start);
      if (row.finish) dates.push(row.finish);
      if (row.deadline) dates.push(row.deadline);
      if (row.baseline) dates.push(row.baseline.start, row.baseline.finish);
    }
    return timeScale(dates, zoom, box.width);
  }, [rows, today, zoom, box.width]);

  const spans = useMemo(
    () =>
      list.flatMap(({ row }) => {
        const span = spanOf(row);
        return span ? [{ from: dayNumber(span.start), to: dayNumber(span.finish) + 1 }] : [];
      }),
    [list],
  );
  /** Where it opens: today, or the nearest day with something if the plan is not there. */
  const start = useMemo(() => {
    const now = dayNumber(today);
    let [low, high] = [Infinity, -Infinity];
    for (const span of spans) [low, high] = [Math.min(low, span.from), Math.max(high, span.to)];
    return low > high ? now : Math.max(low, Math.min(high, now));
  }, [spans, today]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      // As laid out: a window that comes back from the taskbar is drawn smaller meanwhile.
      const { offsetWidth: width, offsetHeight: height } = element;
      // Minimized it is nowhere: it keeps what it had.
      if (!width || !height) return;
      setBox((was) => (was.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Asked for from the list, the drawing is what one wants to see.
  useEffect(() => {
    if (drawn && root.current) showInPage(root.current, 8);
  }, [drawn]);

  /** What there is to draw. In steps: most movements of the scroll change nothing. */
  const look = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = element;
    const down = inView(
      scrollTop / ROW_HEIGHT,
      (clientHeight - HEADER_HEIGHT) / ROW_HEIGHT,
      list.length,
      ROWS_MORE,
      ROWS_STEP,
    );
    // The tree covers the left of the drawing.
    const across = inView(
      scrollLeft + pane,
      clientWidth - pane,
      pane + scale.width,
      PIXELS_MORE,
      PIXELS_STEP,
    );
    const next = {
      ...down,
      left: Math.max(0, across.first - pane),
      right: Math.max(0, across.last - pane),
    };
    setPart((was) =>
      was.first === next.first &&
      was.last === next.last &&
      was.left === next.left &&
      was.right === next.right
        ? was
        : next,
    );
    const left = scale.first + scrollLeft / scale.day;
    const right = left + (clientWidth - pane) / scale.day;
    const seen = { ...NO_AWAY };
    for (const { from, to } of spans) {
      if (to <= left) {
        seen.before += 1;
        seen.last = Math.max(seen.last, to);
      } else if (from >= right) {
        seen.after += 1;
        seen.next = Math.min(seen.next, from);
      }
    }
    setAway((was) =>
      was.before === seen.before &&
      was.after === seen.after &&
      was.last === seen.last &&
      was.next === seen.next
        ? was
        : seen,
    );
  }, [list.length, pane, scale, spans]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    centre.current =
      scale.first + (element.scrollLeft + (element.clientWidth - pane) / 2) / scale.day;
    // Before this frame is painted: later, a long jump would show a moment without rows.
    flushSync(look);
  };

  const showDay = useCallback(
    (day: number) => {
      const element = scroller.current;
      if (!element) return;
      element.scrollLeft = xOf(scale, day) - (element.clientWidth - pane) / 2;
      centre.current = day;
    },
    [scale, pane],
  );

  // Another scale, or more dates before the first one: the same day stays in the middle.
  useLayoutEffect(() => {
    if (asList || box.width === 0) return;
    showDay(centre.current ?? start);
    look();
  }, [asList, box, showDay, look, start]);

  // Rows and links change with the plan; the part is only valid for as many as there are.
  const first = Math.min(part.first, list.length);
  const last = Math.min(part.last, list.length);
  const inChart = { first, last, left: part.left, right: Math.min(part.right, scale.width) };
  const active = Math.max(0, chosen === null ? 0 : (rowOf.get(chosen) ?? 0));
  const shown: number[] = [];
  // The row with the focus stays in the page, or the keyboard would lose its place.
  if (active < first && active < list.length) shown.push(active);
  for (let at = first; at < last; at++) shown.push(at);
  if (active >= last && active < list.length) shown.push(active);

  // Of the rows in view, those with something in the days in view.
  const bars: number[] = [];
  for (let at = first; at < last; at++) {
    const reach = reachOf(scale, list[at]!.row);
    if (reach && reach.right > inChart.left && reach.left < inChart.right) bars.push(at);
  }

  const idOf = (at: number) => `${base}${list[at]!.row.id}`;

  useEffect(() => {
    if (!wantsFocus.current || chosen === null) return;
    wantsFocus.current = false;
    document.getElementById(`${base}${chosen}`)?.focus({ preventScroll: true });
  });

  /** Choose a row, bring it into view and give it the focus. */
  const go = (at: number) => {
    const item = list[Math.max(0, Math.min(at, list.length - 1))];
    const element = scroller.current;
    if (!item || !element) return;
    const top = rowOf.get(item.row.id)! * ROW_HEIGHT;
    const room = element.clientHeight - HEADER_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT > element.scrollTop + room)
      element.scrollTop = top + ROW_HEIGHT - room;
    wantsFocus.current = true;
    setChosen(item.row.id);
    if (item.row.id === chosen) document.getElementById(idOf(at))?.focus({ preventScroll: true });
  };

  const showBar = (row: GanttRow) => {
    const span = spanOf(row);
    if (span) showDay(dayNumber(span.start));
  };

  /** The closest scale in which all of it is seen at once, and its middle. */
  const fit = () => {
    if (!spans.length) return;
    const low = Math.min(...spans.map((span) => span.from));
    const high = Math.max(...spans.map((span) => span.to));
    const room = box.width - pane - 48;
    const next = ZOOMS.find((one) => (high - low) * DAY_WIDTH[one] <= room) ?? ZOOMS.at(-1)!;
    centre.current = (low + high) / 2;
    if (next === zoom) showDay(centre.current);
    else onZoom(next);
  };

  const propose = async (proposal: GanttProposal, span?: DaySpan): Promise<string | null> => {
    if (!onChange) return null;
    const id = proposal.kind === "dates" ? proposal.id : null;
    setRefused(null);
    setSaving((count) => count + 1);
    if (id && span) setWaiting((was) => new Map(was).set(id, span));
    let answer: string | null;
    try {
      answer = await onChange(proposal);
    } catch {
      answer = t("No se pudo guardar el cambio.");
    }
    setSaving((count) => count - 1);
    if (id && span)
      setWaiting((was) => {
        // Moved again meanwhile: that one still waits.
        if (was.get(id) !== span) return was;
        const next = new Map(was);
        next.delete(id);
        return next;
      });
    return answer;
  };

  /** From the drawing there is no form to say why: it is said above. */
  const drop = (proposal: GanttProposal, span?: DaySpan) =>
    void propose(proposal, span).then((answer) => setRefused(answer));

  const spot = (event: { clientX: number; clientY: number }) => {
    const area = chart.current!.getBoundingClientRect();
    return { x: event.clientX - area.left, y: event.clientY - area.top };
  };

  /** Near a side of the drawing, the days go on. */
  const scrollAcross = (x: number) => {
    const element = scroller.current;
    if (!element) return;
    const area = element.getBoundingClientRect();
    if (x > area.right - 40) element.scrollBy(16, 0);
    else if (x < area.left + pane + 40) element.scrollBy(-16, 0);
  };

  const dragBar = (event: ReactPointerEvent, row: GanttRow, how: "move" | "stretch") => {
    const from = spanOf(row);
    if (!from) return;
    const start = spot(event).x;
    let span = from;
    followPointer(
      (moved) => {
        if (Math.abs(moved.clientX - event.clientX) > 4) scrollAcross(moved.clientX);
        const across = spot(moved).x - start;
        // A click that trembles moves nothing, not even where a pixel is two days.
        const days = Math.abs(across) < 4 ? 0 : Math.round(across / scale.day);
        const next = dragged(from, how, days);
        if (next.start === span.start && next.finish === span.finish) return;
        span = next;
        setDrag({ kind: "bar", row, span });
      },
      (kept) => {
        setDrag(null);
        if (!kept || (span.start === from.start && span.finish === from.finish)) return;
        drop(
          how === "stretch"
            ? { kind: "dates", id: row.id, finish: span.finish, since: span.start }
            : row.mode === "auto"
              ? { kind: "dates", id: row.id, notBefore: span.start }
              : { kind: "dates", id: row.id, start: span.start },
          span,
        );
      },
    );
  };

  const dragLink = (from: number, side: Side) => {
    let to: { index: number; side: Side } | null = null;
    followPointer(
      (moved) => {
        scrollAt(scroller.current, moved.clientY);
        scrollAcross(moved.clientX);
        const { x, y } = spot(moved);
        const at = Math.floor(y / ROW_HEIGHT);
        const target = at === from ? undefined : list[at];
        const bar = target ? rowBox(scale, target.row) : null;
        to = bar ? { index: at, side: x > bar.left + bar.width / 2 ? "finish" : "start" } : null;
        setDrag({ kind: "link", from, side, x, y, to });
      },
      (kept) => {
        setDrag(null);
        const target = to && list[to.index];
        if (!kept || !to || !target) return;
        drop({
          kind: "link",
          from: list[from]!.row.id,
          to: target.row.id,
          type: linkType(side, to.side),
          lag: 0,
          lagUnit: "working",
        });
      },
    );
  };

  const grab = (event: ReactPointerEvent) => {
    // A finger scrolls; it changes dates in the form.
    if (!onChange || event.button !== 0 || event.pointerType === "touch") return;
    const target = event.target as HTMLElement;
    const at = Number(target.closest<HTMLElement>("[data-index]")?.dataset.index ?? -1);
    const row = list[at]?.row;
    if (!row || waiting.has(row.id)) return;
    const what = target.closest<HTMLElement>("[data-part]")?.dataset.part;
    // No text is chosen while something is dragged.
    event.preventDefault();
    if (what === "from-start" || what === "from-finish")
      dragLink(at, what === "from-start" ? "start" : "finish");
    else if (what === "stretch") dragBar(event, row, "stretch");
    else if (row.movable) dragBar(event, row, "move");
  };

  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.getAttribute("role") !== "row" || event.ctrlKey || event.altKey || event.metaKey)
      return;
    const item = list[active];
    if (!item) return;
    const page = Math.max(1, Math.floor((box.height - 140) / ROW_HEIGHT));
    const side = event.key === "ArrowLeft" ? -1 : 1;
    switch (event.key) {
      case "ArrowDown":
        go(active + 1);
        break;
      case "ArrowUp":
        go(active - 1);
        break;
      case "PageDown":
        go(active + page);
        break;
      case "PageUp":
        go(active - page);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(list.length - 1);
        break;
      case "ArrowLeft":
      case "ArrowRight":
        if (event.shiftKey) scroller.current?.scrollBy(side * 160, 0);
        else if (side > 0 && item.branch && !item.open) onToggle(item.row.id, true);
        else if (side > 0 && item.open) go(active + 1);
        else if (side < 0 && item.open) onToggle(item.row.id, false);
        else if (side < 0 && item.row.parentId !== null) go(rowOf.get(item.row.parentId) ?? active);
        break;
      case "Enter":
        onOpen(item.row.id);
        break;
      case "F2":
        if (onChange) setEditing(item.row.id);
        break;
      case " ":
        showBar(item.row);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const endEditing = useCallback(() => {
    // The focus goes back to the row the form was about.
    if (editing !== null) setChosen(editing);
    wantsFocus.current = true;
    setEditing(null);
  }, [editing]);

  const splitBy = (width: number) =>
    setWanted(Math.max(160, Math.min(width, COLUMNS_WIDTH, box.width - 240)));

  const at = ZOOMS.indexOf(zoom);
  const edited = editing === null ? undefined : byId.get(editing);
  const height = list.length * ROW_HEIGHT;
  const ghosts = [...waiting].flatMap(([id, span]) => {
    const row = byId.get(id);
    return row && rowOf.has(id) ? [{ row, span, held: false }] : [];
  });
  if (drag?.kind === "bar") ghosts.push({ row: drag.row, span: drag.span, held: true });

  const scales = (className: string) => (
    <Select
      label={t("Escala de tiempo")}
      value={zoom}
      onChange={(value) => onZoom(value as GanttZoom)}
      height="h-9"
      className={`text-sm ${className}`}
    >
      {ZOOMS.map((one) => (
        <option key={one} value={one}>
          {zoomText(one)}
        </option>
      ))}
    </Select>
  );
  /** Without room for all of them: what is used less, by its name. */
  const more = () => [
    ...(at > 0 ? [{ label: t("Acercar"), onClick: () => onZoom(ZOOMS[at - 1]!) }] : []),
    ...(at < ZOOMS.length - 1
      ? [{ label: t("Alejar"), onClick: () => onZoom(ZOOMS[at + 1]!) }]
      : []),
    ...(spans.length ? [{ label: t("Ajustar al proyecto"), onClick: fit }] : []),
  ];

  return (
    <div ref={root} className="relative flex h-full min-h-0 w-full flex-col bg-surface text-fg">
      <div
        data-ui="gantt-tools"
        className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1"
      >
        {narrow ? (
          <>
            {/* First, and in the same place both ways: what comes after it gives way. */}
            <button
              type="button"
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line px-2 text-sm text-fg hover:bg-elevated"
              onClick={() => setDrawn(!drawn)}
            >
              {asList ? (
                <ChartGantt aria-hidden="true" className="size-4" />
              ) : (
                <List aria-hidden="true" className="size-4" />
              )}
              {asList ? t("Ver el diagrama") : t("Ver la lista")}
            </button>
            {asList ? null : (
              <>
                {scales("ml-auto max-w-28 min-w-20 flex-1")}
                <button type="button" className={TOOL} onClick={() => showDay(dayNumber(today))}>
                  {t("Hoy")}
                </button>
                <MenuButton label={t("Más opciones")} items={more} className={TOOL}>
                  <Ellipsis aria-hidden="true" className="size-4" />
                </MenuButton>
              </>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className={TOOL}
              disabled={at === ZOOMS.length - 1}
              onClick={() => onZoom(ZOOMS[at + 1]!)}
              aria-label={t("Alejar")}
            >
              <ZoomOut aria-hidden="true" className="size-4" />
            </button>
            {scales("w-32 shrink-0")}
            <button
              type="button"
              className={TOOL}
              disabled={at === 0}
              onClick={() => onZoom(ZOOMS[at - 1]!)}
              aria-label={t("Acercar")}
            >
              <ZoomIn aria-hidden="true" className="size-4" />
            </button>
            <button type="button" className={TOOL} onClick={() => showDay(dayNumber(today))}>
              {t("Hoy")}
            </button>
            <button
              type="button"
              className={TOOL}
              disabled={!spans.length}
              onClick={fit}
              aria-label={t("Ajustar al proyecto")}
              title={t("Ajustar al proyecto")}
            >
              <Maximize2 aria-hidden="true" className="size-4" />
              {box.width < 900 ? null : t("Ajustar al proyecto")}
            </button>
            {list[active] ? (
              <button
                type="button"
                className={TOOL}
                disabled={!spanOf(list[active].row)}
                onClick={() => showBar(list[active]!.row)}
                aria-label={t("Ir a la tarea {0}", { 0: list[active].row.title })}
                title={`${t("Ir a la tarea elegida")} (${t("barra espaciadora")})`}
              >
                <Crosshair aria-hidden="true" className="size-4" />
                {box.width < 900 ? null : t("Ir a la tarea")}
              </button>
            ) : null}
            {onChange && list[active] ? (
              <button
                type="button"
                className={TOOL}
                onClick={() => setEditing(list[active]!.row.id)}
                aria-label={t("Cambiar fechas de {0}", { 0: list[active].row.title })}
                title={`${t("Cambiar fechas")} (F2)`}
              >
                <CalendarDays aria-hidden="true" className="size-4" />
                {t("Cambiar fechas")}
              </button>
            ) : null}
          </>
        )}
        <span
          role="status"
          className={`shrink-0 text-xs text-muted ${narrow && !asList ? "sr-only" : "ml-auto"}`}
        >
          {saving > 0 ? t("Guardando…") : ""}
        </span>
      </div>
      <p
        role="alert"
        className="shrink-0 border-b border-line px-3 py-1.5 text-sm text-danger empty:hidden"
      >
        {refused}
      </p>
      {asList ? (
        <GanttList
          label={label}
          rows={rows}
          today={today}
          height={box.height}
          closed={closed}
          onToggle={onToggle}
          onOpen={onOpen}
          onDates={onChange ? setEditing : undefined}
        />
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            role="treegrid"
            aria-label={label}
            aria-rowcount={list.length + 1}
            aria-colcount={COLUMNS.length}
            onScroll={onScroll}
            onKeyDown={onKey}
            className="absolute inset-0 overflow-auto overscroll-x-contain"
          >
            <div
              className="sticky top-0 z-20 flex"
              style={{ height: HEADER_HEIGHT, width: pane + scale.width }}
            >
              <div
                role="rowgroup"
                style={{ width: pane }}
                className="sticky left-0 z-10 shrink-0 overflow-clip border-r border-b border-line bg-surface"
              >
                <TreeHeader titleWidth={titleWidth} />
              </div>
              <div
                aria-hidden="true"
                style={{ width: scale.width }}
                className="relative shrink-0 bg-surface"
              >
                <TimeHeader scale={scale} left={inChart.left} right={inChart.right} pane={pane} />
              </div>
            </div>
            <div className="flex" style={{ height, width: pane + scale.width }}>
              <div
                role="rowgroup"
                style={{ width: pane }}
                className="sticky left-0 z-10 shrink-0 overflow-clip border-r border-line bg-surface"
                onFocus={(event) => {
                  const line = (event.target as HTMLElement).dataset.row;
                  if (line !== undefined) setChosen(list[Number(line)]?.row.id ?? null);
                }}
                onClick={(event) => {
                  const target = event.target as HTMLElement;
                  const line = target.closest<HTMLElement>("[data-row]")?.dataset.row;
                  const item = line === undefined ? undefined : list[Number(line)];
                  if (item && target.closest("[data-toggle]")) onToggle(item.row.id, !item.open);
                }}
                onDoubleClick={(event) => {
                  const target = event.target as HTMLElement;
                  const line = target.closest<HTMLElement>("[data-row]")?.dataset.row;
                  const item = line === undefined ? undefined : list[Number(line)];
                  if (item && !target.closest("[data-toggle]")) onOpen(item.row.id);
                }}
              >
                {shown.map((line) => {
                  const item = list[line]!;
                  return (
                    <TreeLine
                      key={item.row.id}
                      item={item}
                      index={line}
                      id={idOf(line)}
                      active={line === active}
                      before={(before.get(item.row.id) ?? NO_LINKS)
                        .map((link) => linkText(link, byId.get(link.from)))
                        .join(", ")}
                      titleWidth={titleWidth}
                      columns={columns}
                      stacked={narrow}
                      today={today}
                    />
                  );
                })}
              </div>
              {/* All of it is in the columns too: a screen reader does not need it. */}
              <div
                ref={chart}
                aria-hidden="true"
                style={{ width: scale.width }}
                className="relative shrink-0 overflow-clip"
                onPointerDown={grab}
                onPointerOver={(event) => {
                  if (!onChange || event.pointerType === "touch") return;
                  const bar = (event.target as HTMLElement).closest<HTMLElement>("[data-index]");
                  setPointed(bar ? Number(bar.dataset.index) : -1);
                }}
                onPointerLeave={() => setPointed(-1)}
                onClick={(event) => go(Math.floor(spot(event).y / ROW_HEIGHT))}
                onDoubleClick={(event) => {
                  const item = list[Math.floor(spot(event).y / ROW_HEIGHT)];
                  if (item) onOpen(item.row.id);
                }}
              >
                {list.length > 0 ? (
                  <div
                    style={{ top: active * ROW_HEIGHT, height: ROW_HEIGHT }}
                    className="absolute inset-x-0 bg-elevated"
                  />
                ) : null}
                <Drawing
                  list={list}
                  links={links}
                  index={index}
                  scale={scale}
                  first={inChart.first}
                  last={inChart.last}
                  left={inChart.left}
                  right={inChart.right}
                  active={active}
                  today={today}
                  isWorking={isWorking}
                />
                {bars.map((line) => (
                  <Bar
                    key={list[line]!.row.id}
                    row={list[line]!.row}
                    index={line}
                    scale={scale}
                    today={today}
                    faded={ghosts.some((ghost) => ghost.row.id === list[line]!.row.id)}
                    editable={onChange !== undefined}
                    pointed={line === pointed}
                  />
                ))}
                {ghosts.map(({ row, span, held }) => {
                  const line = rowOf.get(row.id) ?? 0;
                  const place =
                    row.kind === "milestone" ? diamondOf(scale, span.finish) : boxOf(scale, span);
                  const from = spanOf(row);
                  const back = from !== null && span.start < from.start;
                  return (
                    <div
                      key={`${row.id} ${held}`}
                      style={{
                        ...place,
                        top: line * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2,
                        height: BAR_HEIGHT,
                      }}
                      className={`pointer-events-none absolute z-[5] rounded-md border-2 border-accent ${held ? "bg-accent/30" : "border-dotted"}`}
                    >
                      <span className="absolute top-full left-0 mt-1 rounded-md border border-line bg-elevated px-2 py-1 text-xs whitespace-nowrap text-fg shadow-lg">
                        {row.kind === "milestone" ? spanText(span).split(" – ")[0] : spanText(span)}
                        {held && back && row.mode === "auto" && before.has(row.id) ? (
                          <span className="block text-muted">
                            {t("Es automático: sus predecesoras pueden no dejarlo empezar antes.")}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
                {drag?.kind === "link" ? <LinkGhost drag={drag} box={boxAt(drag)} /> : null}
              </div>
            </div>
          </div>
          {away.before ? (
            <button
              type="button"
              data-ui="gantt-before"
              style={{ left: pane + 12 }}
              onClick={() => showDay(away.last)}
              className={AWAY}
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
              {away.before === 1 ? t("1 tarea antes") : t("{0} tareas antes", { 0: away.before })}
            </button>
          ) : null}
          {away.after ? (
            <button
              type="button"
              data-ui="gantt-after"
              style={{ right: 20 }}
              onClick={() => showDay(away.next)}
              className={AWAY}
            >
              {away.after === 1 ? t("1 tarea después") : t("{0} tareas después", { 0: away.after })}
              <ArrowRight aria-hidden="true" className="size-4" />
            </button>
          ) : null}
          {narrow ? null : (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Ancho de las columnas")}
              aria-valuemin={160}
              aria-valuemax={COLUMNS_WIDTH}
              aria-valuenow={Math.round(pane)}
              tabIndex={0}
              style={{ left: pane - 4 }}
              onPointerDown={(event) => {
                event.preventDefault();
                const from = pane - event.clientX;
                followPointer(
                  (moved) => splitBy(from + moved.clientX),
                  (kept) => {
                    if (!kept) setWanted(pane);
                  },
                );
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                splitBy(pane + (event.key === "ArrowLeft" ? -32 : 32));
              }}
              className="absolute inset-y-0 z-30 w-2 cursor-col-resize touch-none outline-none hover:bg-accent/30 focus-visible:bg-accent/60"
            />
          )}
        </div>
      )}
      {narrow && !asList && list[active] ? (
        <GanttChosen
          row={list[active].row}
          onShow={() => showBar(list[active]!.row)}
          onDates={onChange ? () => setEditing(list[active]!.row.id) : undefined}
          onOpen={() => onOpen(list[active]!.row.id)}
        />
      ) : null}
      {edited && onChange ? (
        <DatesDialog
          key={edited.id}
          row={edited}
          before={before.get(edited.id) ?? NO_LINKS}
          rows={rows}
          byId={byId}
          onPropose={propose}
          onClose={endEditing}
        />
      ) : null}
    </div>
  );

  function boxAt(link: Extract<Drag, { kind: "link" }>) {
    const start = rowBox(scale, list[link.from]!.row);
    const end = link.to ? rowBox(scale, list[link.to.index]!.row) : null;
    return {
      start: start ? { x: link.side === "start" ? start.left : start.left + start.width } : null,
      end: end && link.to ? { ...end, top: link.to.index * ROW_HEIGHT, side: link.to.side } : null,
    };
  }
}

/** The line that follows the pointer from one bar to another, and the end it would take. */
function LinkGhost({
  drag,
  box,
}: {
  drag: { from: number; x: number; y: number };
  box: {
    start: { x: number } | null;
    end: { left: number; width: number; top: number; side: Side } | null;
  };
}) {
  if (!box.start) return null;
  const y = drag.from * ROW_HEIGHT + ROW_HEIGHT / 2;
  const left = Math.min(box.start.x, drag.x);
  const top = Math.min(y, drag.y);
  return (
    <>
      <svg
        style={{ left, top }}
        width={Math.abs(drag.x - box.start.x) + 2}
        height={Math.abs(drag.y - y) + 2}
        className="pointer-events-none absolute z-[5] overflow-visible fill-none stroke-accent"
      >
        <path
          d={`M${box.start.x - left} ${y - top}L${drag.x - left} ${drag.y - top}`}
          strokeWidth={2}
          strokeDasharray="4 3"
        />
      </svg>
      {box.end ? (
        <div
          style={{ left: box.end.left - 4, width: box.end.width + 8, top: box.end.top + 5 }}
          className={`pointer-events-none absolute z-[5] h-[26px] rounded-md border-2 border-accent/40 ${box.end.side === "start" ? "border-l-accent border-l-4" : "border-r-accent border-r-4"}`}
        />
      ) : null}
    </>
  );
}
