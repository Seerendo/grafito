import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { useRoom } from "@/app/projects/in-page";
import {
  isSeen,
  kept,
  opening,
  wholeOf,
  zoomed,
  type Limits,
  type Seen,
  type Size,
  type Spot,
} from "@/domain/projects/view-box";

const TOOL =
  "flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg";
const STEP = 1.3;
/** A drawing wants at least this, and more than this says nothing. */
const [LEAST_HIGH, MOST_HIGH] = [220, 760];

/**
 * A drawing to look at: its tools always in sight over it, moved by dragging, bigger with the
 * buttons or Ctrl and the wheel. It takes the height there is in its page.
 */
export function DrawingBoard({
  label,
  limits,
  points,
  focus,
  legible,
  tools,
  foot,
  onSize,
  children,
}: {
  label: string;
  limits: Limits;
  /** The middle of everything that is drawn. */
  points: readonly Spot[];
  /** What is chosen: it opens there if not all can be read, and it is what gets bigger. */
  focus: Spot;
  /** The smallest scale at which its text is read. */
  legible: number;
  tools?: ReactNode;
  /** What is said of what is chosen. */
  foot?: ReactNode;
  onSize?: (size: Size) => void;
  children: (scale: number, reveal: (at: Spot) => void) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const height = useRoom(box, LEAST_HIGH, MOST_HIGH);
  const [size, setSize] = useState<Size | null>(null);
  /** As it opens, all of it, or where one has gone. */
  const [wanted, setWanted] = useState<"open" | "whole" | Seen>("open");
  const drag = useRef<{ x: number; y: number; seen: Seen } | null>(null);
  const told = useRef(onSize);
  useEffect(() => void (told.current = onSize));
  useLayoutEffect(() => {
    const board = svg.current!;
    const measure = () => {
      // As laid out: a window that comes back from the taskbar is drawn smaller meanwhile.
      const { clientWidth: width, clientHeight: height } = board;
      if (!width || !height) return;
      setSize((was) => (was?.width === width && was.height === height ? was : { width, height }));
      told.current?.({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    return () => observer.disconnect();
  }, []);

  const room = size ?? { width: 800, height: 400 };
  const seen =
    wanted === "open"
      ? opening(limits, room, focus, legible)
      : wanted === "whole"
        ? wholeOf(limits, room)
        : kept(wanted, limits, room);
  const now = useRef({ seen, room, limits, focus, points });
  useLayoutEffect(() => {
    now.current = { seen, room, limits, focus, points };
  });
  const zoom = useCallback((by: number) => {
    const { seen, room, limits, focus, points } = now.current;
    setWanted(zoomed(seen, by, limits, room, focus, points));
  }, []);
  const reveal = useCallback((at: Spot) => {
    const { seen, room } = now.current;
    if (!isSeen(at, seen, room, 24)) setWanted({ ...at, scale: seen.scale });
  }, []);
  // Another room: what was looked at by hand was for the one there was.
  const width = size?.width;
  useEffect(() => setWanted("open"), [height, width]);
  // Chosen somewhere else, in a list for one: it is brought into sight.
  const { x, y } = focus;
  useEffect(() => reveal({ x, y }), [reveal, x, y]);
  useEffect(() => {
    const board = svg.current;
    // React's own does not let the page be kept still. Only with Ctrl, or the page would stop here.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    board?.addEventListener("wheel", wheel, { passive: false });
    return () => board?.removeEventListener("wheel", wheel);
  }, [zoom]);

  const [wide, high] = [room.width / seen.scale, room.height / seen.scale];
  const fits = limits.right - limits.left <= wide + 1 && limits.bottom - limits.top <= high + 1;
  return (
    <div
      ref={box}
      data-ui="drawing-board"
      style={{ height }}
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface"
    >
      <div
        role="toolbar"
        aria-label={t("Tamaño del dibujo")}
        className="flex shrink-0 items-center gap-1 border-b border-line px-1"
      >
        {tools}
        <button
          type="button"
          onClick={() => zoom(1 / STEP)}
          aria-label={t("Alejar")}
          title={t("Alejar")}
          className={`${TOOL} ml-auto`}
        >
          <ZoomOut aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => zoom(STEP)}
          aria-label={t("Acercar")}
          title={t("Acercar")}
          className={TOOL}
        >
          <ZoomIn aria-hidden="true" className="size-4" />
        </button>
        <button type="button" onClick={() => setWanted("whole")} className={TOOL}>
          <Maximize2 aria-hidden="true" className="size-4" />
          {t("Ajustar todo")}
        </button>
      </div>
      <svg
        ref={svg}
        role="group"
        aria-label={label}
        data-scale={seen.scale.toFixed(3)}
        viewBox={`${seen.x - wide / 2} ${seen.y - high / 2} ${wide} ${high}`}
        // With all of it in sight, a finger moves the page.
        className={`block min-h-0 w-full flex-1 select-none ${fits ? "" : "cursor-grab touch-none"} ${size ? "" : "invisible"}`}
        onPointerDown={(event) => {
          if (fits || (event.target as Element).closest('[role="button"]')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, seen };
        }}
        onPointerMove={(event) => {
          const from = drag.current;
          if (!from) return;
          setWanted({
            x: from.seen.x - (event.clientX - from.x) / from.seen.scale,
            y: from.seen.y - (event.clientY - from.y) / from.seen.scale,
            scale: from.seen.scale,
          });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {children(seen.scale, reveal)}
      </svg>
      {foot ? (
        <div className="max-h-28 shrink-0 overflow-y-auto border-t border-line px-3 py-2 text-sm">
          {foot}
        </div>
      ) : null}
    </div>
  );
}
