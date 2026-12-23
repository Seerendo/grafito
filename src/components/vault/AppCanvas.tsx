import { BringToFront, Pencil, SendToBack, Trash2 } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { t } from "@/app/i18n";
import { asRead, type AppItem } from "@/domain/vault/app";
import {
  bottomOf,
  CANVAS_COLUMNS,
  CANVAS_ROW,
  within,
  type Canvas,
  type Spot,
} from "@/domain/vault/app-canvas";
import { followPointer, scrollAt } from "@/lib/follow-pointer";
import { canvasLook } from "./canvas-look";
import { IconButton } from "./TableDashboard";

/**
 * The canvas of a page: its components go wherever they are dragged, at any size, one over
 * another if one wants. In a narrow window they follow each other in the order they are read.
 */

/** Less than this, and there is no room to put one thing beside another. */
const NARROW = 560;
/** What is left between two that touch. */
const INSET = 6;

const SIDES = [
  { x: 1, y: 1, at: "-right-1 -bottom-1 size-4 cursor-nwse-resize", dot: true },
  { x: -1, y: -1, at: "-left-1 -top-1 size-4 cursor-nwse-resize", dot: true },
  { x: 1, y: -1, at: "-right-1 -top-1 size-4 cursor-nesw-resize", dot: true },
  { x: -1, y: 1, at: "-left-1 -bottom-1 size-4 cursor-nesw-resize", dot: true },
  { x: 1, y: 0, at: "-right-1 inset-y-3 w-2 cursor-ew-resize", dot: false },
  { x: -1, y: 0, at: "-left-1 inset-y-3 w-2 cursor-ew-resize", dot: false },
  { x: 0, y: 1, at: "-bottom-1 inset-x-3 h-2 cursor-ns-resize", dot: false },
  { x: 0, y: -1, at: "-top-1 inset-x-3 h-2 cursor-ns-resize", dot: false },
] as const;

export function AppCanvas({
  items,
  canvas,
  editable,
  nameOf,
  onChange,
  onEdit,
  onRemove,
  children,
}: {
  items: AppItem[];
  canvas: Canvas;
  editable: boolean;
  nameOf: (item: AppItem) => string;
  onChange: (items: AppItem[]) => void;
  onEdit: (item: AppItem) => void;
  onRemove: (item: AppItem) => void;
  children: (item: AppItem, parts: { fill: boolean }) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ id: string; spot: Spot } | null>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const narrow = width > 0 && width < NARROW;
  const spotOf = (item: AppItem): Spot =>
    moving?.id === item.id ? moving.spot : (item.spot ?? { x: 0, y: 0, w: 24, h: 10 });
  const place = (item: AppItem, spot: Spot) => {
    const next = within(spot);
    const now = spotOf(item);
    if ((["x", "y", "w", "h"] as const).some((key) => next[key] !== now[key]))
      onChange(items.map((one) => (one.id === item.id ? { ...one, spot: next } : one)));
  };

  /** Drag a component, or one of its sides when `side` says which. */
  const drag = (
    event: ReactPointerEvent<HTMLElement>,
    item: AppItem,
    side?: { x: number; y: number },
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setPicked(item.id);
    const element = box.current!;
    const scroller = element.closest<HTMLElement>("[data-widget-scroll]");
    const column = element.clientWidth / CANVAS_COLUMNS;
    const from = { x: event.clientX, y: event.clientY, top: element.getBoundingClientRect().top };
    const start = item.spot!;
    let to: Spot | null = null;
    followPointer(
      (at) => {
        scrollAt(scroller, at.clientY);
        // The canvas may have scrolled under the pointer.
        const down = at.clientY - from.y - (element.getBoundingClientRect().top - from.top);
        const right = at.clientX - from.x;
        if (!to && Math.hypot(right, down) < 4) return;
        const [dx, dy] = [Math.round(right / column), Math.round(down / CANVAS_ROW)];
        if (!side) to = within({ ...start, x: start.x + dx, y: start.y + dy });
        else {
          const [least, low] = [4, 3];
          // The side that is not held stays where it is.
          const left =
            side.x < 0 ? Math.max(0, Math.min(start.x + dx, start.x + start.w - least)) : start.x;
          const top =
            side.y < 0 ? Math.max(0, Math.min(start.y + dy, start.y + start.h - low)) : start.y;
          to = {
            x: left,
            y: top,
            w:
              side.x > 0
                ? Math.max(least, Math.min(start.w + dx, CANVAS_COLUMNS - start.x))
                : start.x + start.w - left,
            h: side.y > 0 ? Math.max(low, start.h + dy) : start.y + start.h - top,
          };
        }
        setMoving({ id: item.id, spot: to });
      },
      (kept) => {
        setMoving(null);
        if (kept && to) place({ ...item }, to);
      },
    );
  };

  const keys = (event: KeyboardEvent<HTMLElement>, item: AppItem) => {
    const step = (
      { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<
        string,
        [number, number]
      >
    )[event.key];
    if (event.key === "Enter") {
      event.preventDefault();
      onEdit(item);
    } else if (event.key === "Escape" && picked) {
      event.preventDefault();
      setPicked(null);
    } else if (step) {
      event.preventDefault();
      const [x, y] = step;
      const spot = item.spot!;
      place(
        item,
        event.shiftKey
          ? { ...spot, w: Math.min(spot.w + x, CANVAS_COLUMNS - spot.x), h: spot.h + y }
          : { ...spot, x: spot.x + x, y: spot.y + y },
      );
    }
  };
  /** What comes later is drawn over what came before. */
  const restack = (item: AppItem, front: boolean) => {
    const rest = items.filter((one) => one.id !== item.id);
    onChange(front ? [...rest, item] : [item, ...rest]);
  };

  const bar = (item: AppItem) => (
    <span
      role="group"
      aria-label={t("Acciones de «{0}»", { 0: nameOf(item) })}
      onPointerDown={(event) => event.stopPropagation()}
      className={`absolute top-1 right-1 z-20 rounded-md border border-line bg-surface shadow-lg ${picked === item.id ? "flex" : "hidden group-focus-within:flex group-hover:flex"}`}
    >
      <IconButton label={t("Editar «{0}»", { 0: nameOf(item) })} onClick={() => onEdit(item)}>
        <Pencil className="size-3.5" />
      </IconButton>
      {narrow ? null : (
        <>
          <IconButton label={t("Traer al frente")} onClick={() => restack(item, true)}>
            <BringToFront className="size-3.5" />
          </IconButton>
          <IconButton label={t("Enviar al fondo")} onClick={() => restack(item, false)}>
            <SendToBack className="size-3.5" />
          </IconButton>
        </>
      )}
      <IconButton label={t("Quitar «{0}»", { 0: nameOf(item) })} onClick={() => onRemove(item)}>
        <Trash2 className="size-3.5" />
      </IconButton>
    </span>
  );

  if (narrow)
    return (
      <div
        ref={box}
        data-ui="app-canvas"
        style={canvasLook(canvas)}
        className="space-y-3 rounded-lg p-2"
      >
        {asRead(items).map((item) => {
          const grows = item.type === "text" || item.type === "link";
          return (
            <div
              key={item.id}
              data-widget={item.id}
              style={grows ? undefined : { height: Math.max(item.spot!.h, 8) * CANVAS_ROW }}
              className="group relative min-w-0"
            >
              {children(item, { fill: !grows })}
              {editable ? bar(item) : null}
            </div>
          );
        })}
      </div>
    );

  // While something is dragged up the canvas does not shrink: it would move under the pointer.
  const bottom = bottomOf([
    ...items.flatMap((item) => item.spot ?? []),
    ...(moving ? [moving.spot] : []),
  ]);
  return (
    <div
      ref={box}
      data-ui="app-canvas"
      onPointerDown={editable ? () => setPicked(null) : undefined}
      style={{
        // To design it there is always room below.
        height: (editable ? Math.max(bottom + 12, 36) : Math.max(bottom, 4)) * CANVAS_ROW,
        ...canvasLook(
          editable && canvas.pattern === "none" ? { ...canvas, pattern: "dots" } : canvas,
        ),
      }}
      className={`relative rounded-lg ${editable ? "outline outline-1 outline-line outline-dashed" : ""}`}
    >
      {items.map((item) => {
        const { x, y, w, h } = spotOf(item);
        const name = nameOf(item);
        const held = moving?.id === item.id;
        return (
          <div
            key={item.id}
            data-widget={item.id}
            style={{
              left: `${(x / CANVAS_COLUMNS) * 100}%`,
              top: y * CANVAS_ROW,
              width: `${(w / CANVAS_COLUMNS) * 100}%`,
              height: h * CANVAS_ROW,
              padding: INSET,
            }}
            className={`group absolute min-w-0 ${held ? "z-10 opacity-80" : ""} ${editable ? "hover:z-10 focus-within:z-10" : ""}`}
          >
            {children(item, { fill: true })}
            {editable ? (
              <>
                <button
                  type="button"
                  data-ui="canvas-item"
                  aria-label={t("Mover «{0}»", { 0: name })}
                  aria-description={t(
                    "Arrástralo, o usa las flechas; con Mayús cambian su tamaño e Intro lo abre",
                  )}
                  title={name}
                  onPointerDown={(event) => drag(event, item)}
                  onDoubleClick={() => onEdit(item)}
                  onFocus={() => setPicked(item.id)}
                  onKeyDown={(event) => keys(event, item)}
                  className={`absolute inset-1 cursor-move touch-none rounded-lg outline-none ${picked === item.id ? "ring-2 ring-accent" : "hover:ring-1 hover:ring-accent"}`}
                />
                {picked === item.id
                  ? SIDES.map((side) => (
                      <span
                        key={side.at}
                        data-side={`${side.x},${side.y}`}
                        aria-hidden
                        onPointerDown={(event) => {
                          event.preventDefault();
                          drag(event, item, side);
                        }}
                        className={`absolute z-20 touch-none ${side.at}`}
                      >
                        {side.dot ? (
                          <span className="absolute inset-1 rounded-full border border-accent bg-surface" />
                        ) : null}
                      </span>
                    ))
                  : null}
                {held ? null : bar(item)}
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
