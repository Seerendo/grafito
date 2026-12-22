import { GripVertical } from "lucide-react";
import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { t } from "@/app/i18n";
import { placed, type Place } from "@/domain/vault/order";
import { MAX_TALL, MAX_WIDE, MIN_TALL } from "@/domain/vault/pivot";

/**
 * The cards of a dashboard: four columns where there is room, two in less and one on a phone.
 * Whoever edits it drags a card by its grip and changes its size by its corner; both also work
 * with the arrow keys.
 */

type Card = { id: string; wide: number | null; tall: number | null };
type Size = { wide: number | null; tall: number | null };

/** What each step of height is, in pixels. */
const STEP = 64;
const GAP = 12;
const SPAN = [
  "",
  "",
  "@xl:col-span-2",
  "@xl:col-span-2 @5xl:col-span-3",
  "@xl:col-span-2 @5xl:col-span-4",
];

const between = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));

const columnsIn = (grid: HTMLElement) =>
  getComputedStyle(grid).gridTemplateColumns.split(" ").length;

export function WidgetGrid<T extends Card>({
  items,
  editable,
  nameOf,
  wideOf,
  onChange,
  children,
}: {
  items: T[];
  editable: boolean;
  nameOf: (item: T) => string;
  /** The width of a card that was given none. */
  wideOf: (item: T) => number;
  onChange: (items: T[]) => void;
  children: (item: T, parts: { grip: ReactNode; fill: boolean }) => ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; to: Place | null } | null>(null);
  const [sizing, setSizing] = useState<(Size & { id: string }) | null>(null);

  const grab = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    let to: Place | null = null;
    const scroller = grid.current!.closest<HTMLElement>("[data-widget-scroll]");
    follow(
      (at) => {
        if (scroller) {
          const box = scroller.getBoundingClientRect();
          if (at.clientY < box.top + 40) scroller.scrollBy(0, -16);
          else if (at.clientY > box.bottom - 40) scroller.scrollBy(0, 16);
        }
        const card = document
          .elementFromPoint(at.clientX, at.clientY)
          ?.closest<HTMLElement>("[data-widget]");
        if (!card || !grid.current?.contains(card)) return;
        const box = card.getBoundingClientRect();
        // Cards one over another: by their height.
        const stacked = box.width > grid.current.clientWidth - GAP;
        to = {
          id: card.dataset.widget!,
          after: stacked
            ? at.clientY > box.top + box.height / 2
            : at.clientX > box.left + box.width / 2,
        };
        setDrag({ id, to });
      },
      (kept) => {
        setDrag(null);
        if (!kept || !to) return;
        const next = placed(items, id, to);
        if (next !== items) onChange(next);
      },
    );
  };

  const step = (event: KeyboardEvent, id: string) => {
    const by = ["ArrowLeft", "ArrowUp"].includes(event.key)
      ? -1
      : ["ArrowRight", "ArrowDown"].includes(event.key)
        ? 1
        : 0;
    const other = items[items.findIndex((item) => item.id === id) + by];
    if (!by) return;
    event.preventDefault();
    if (other) onChange(placed(items, id, { id: other.id, after: by > 0 }));
  };

  const save = (id: string, size: Partial<Size>) =>
    onChange(items.map((item) => (item.id === id ? { ...item, ...size } : item)));

  const resize = (event: ReactPointerEvent<HTMLElement>, item: T) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const box = event.currentTarget.closest("[data-widget]")!.getBoundingClientRect();
    const columns = columnsIn(grid.current!);
    const column = (grid.current!.clientWidth - GAP * (columns - 1)) / columns;
    const from = { x: event.clientX, y: event.clientY };
    let size: Size = { wide: item.wide, tall: item.tall };
    follow(
      (at) => {
        const [right, down] = [at.clientX - from.x, at.clientY - from.y];
        const spans = between(
          Math.round((box.width + right + GAP) / (column + GAP)),
          1,
          Math.min(columns, MAX_WIDE),
        );
        size = {
          // In a narrower window a card that was wider keeps its width for the wide ones.
          wide:
            Math.abs(right) < 8 || spans === Math.min(columns, item.wide ?? wideOf(item))
              ? item.wide
              : spans,
          tall:
            Math.abs(down) < 8
              ? item.tall
              : between(Math.round((box.height + down) / STEP), MIN_TALL, MAX_TALL),
        };
        setSizing({ id: item.id, ...size });
      },
      (kept) => {
        setSizing(null);
        if (kept && (size.wide !== item.wide || size.tall !== item.tall)) save(item.id, size);
      },
    );
  };

  const stretch = (event: KeyboardEvent<HTMLElement>, item: T) => {
    const wide = item.wide ?? wideOf(item);
    const now =
      item.tall ?? Math.round(event.currentTarget.closest("[data-widget]")!.clientHeight / STEP);
    const size: Partial<Size> | null =
      event.key === "ArrowRight"
        ? { wide: between(wide + 1, 1, MAX_WIDE) }
        : event.key === "ArrowLeft"
          ? { wide: between(wide - 1, 1, MAX_WIDE) }
          : event.key === "ArrowDown"
            ? { tall: between(now + 1, MIN_TALL, MAX_TALL) }
            : event.key === "ArrowUp"
              ? { tall: between(now - 1, MIN_TALL, MAX_TALL) }
              : null;
    if (!size) return;
    event.preventDefault();
    save(item.id, size);
  };

  return (
    <div className="@container">
      <div ref={grid} className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @5xl:grid-cols-4">
        {items.map((item) => {
          const size = sizing?.id === item.id ? sizing : item;
          const wide = between(size.wide ?? wideOf(item), 1, MAX_WIDE);
          const mark = drag?.to?.id === item.id && drag.id !== item.id ? drag.to : null;
          const name = nameOf(item);
          return (
            <div
              key={item.id}
              data-widget={item.id}
              style={size.tall ? { height: size.tall * STEP } : undefined}
              className={`relative min-w-0 ${SPAN[wide]} ${drag?.id === item.id ? "opacity-50" : ""} ${sizing?.id === item.id ? "rounded-lg ring-2 ring-accent" : ""}`}
            >
              {children(item, {
                fill: Boolean(size.tall),
                grip:
                  editable && items.length > 1 ? (
                    <button
                      type="button"
                      data-ui="widget-grip"
                      aria-label={t("Mover «{0}»", { 0: name })}
                      title={t("Arrastra para moverlo, o usa las flechas")}
                      onPointerDown={(event) => grab(event, item.id)}
                      onKeyDown={(event) => step(event, item.id)}
                      className="-ml-1.5 grid size-7 shrink-0 cursor-grab touch-none place-items-center rounded text-faint hover:bg-elevated hover:text-fg"
                    >
                      <GripVertical className="size-4" />
                    </button>
                  ) : null,
              })}
              {mark ? (
                <span
                  aria-hidden
                  className={`pointer-events-none absolute inset-y-0 w-1 rounded bg-accent ${mark.after ? "-right-2" : "-left-2"}`}
                />
              ) : null}
              {editable ? (
                <button
                  type="button"
                  data-ui="widget-size"
                  aria-label={t("Tamaño de «{0}»", { 0: name })}
                  title={t("Arrastra para cambiar el tamaño; doble clic lo devuelve al de siempre")}
                  onPointerDown={(event) => resize(event, item)}
                  onDoubleClick={() => save(item.id, { wide: null, tall: null })}
                  onKeyDown={(event) => stretch(event, item)}
                  className="absolute right-0 bottom-0 size-5 cursor-nwse-resize touch-none rounded-br-lg text-faint hover:text-accent focus-visible:text-accent"
                >
                  <span
                    aria-hidden
                    className="absolute right-1 bottom-1 size-2 border-r-2 border-b-2 border-current"
                  />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Follow the pointer until it is let go; Escape, or the system taking it, leaves all as it was. */
function follow(move: (event: PointerEvent) => void, end: (kept: boolean) => void) {
  const stop = (kept: boolean) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    end(kept);
  };
  const up = () => stop(true);
  const cancel = () => stop(false);
  const key = (event: globalThis.KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop(false);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
}
