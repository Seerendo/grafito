import { Focus, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { AROUND_LOOK, placeAround, type Point } from "@/app/projects/around";
import type { Around } from "@/domain/projects/around";

type View = { x: number; y: number; scale: number };
const [LEAST, MOST] = [0.15, 3];
const WIDE = 900;
const HIGH = 560;
/** With more than these, only the names of what is chosen and what is next to it. */
const NAMED = 60;
const short = (name: string) => (name.length > 24 ? `${name.slice(0, 23)}…` : name);

/** The drawing: moved by dragging and made bigger with the wheel. The list below says the same. */
export function AroundDrawing({
  found,
  center,
  selected,
  onSelect,
}: {
  found: Around;
  center: string;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const [before, setBefore] = useState<{ found: Around; at: Map<string, Point> } | null>(null);
  const at = useMemo(
    () => (before?.found === found ? before.at : placeAround(found, center, before?.at)),
    [found, center, before],
  );
  if (before?.found !== found) setBefore({ found, at });
  const whole = useMemo((): View => {
    const points = [...at.values()];
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const [left, right] = [Math.min(...xs) - 90, Math.max(...xs) + 90];
    const [top, bottom] = [Math.min(...ys) - 50, Math.max(...ys) + 60];
    const scale = Math.min(WIDE / (right - left), HIGH / (bottom - top), 1.4);
    return { x: (left + right) / 2, y: (top + bottom) / 2, scale };
  }, [at]);
  /** Null: all of it, whatever comes. */
  const [moved, setMoved] = useState<View | null>(null);
  const view = moved ?? whole;
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const near = useMemo(() => {
    const keys = new Set([selected]);
    for (const { from, to } of found.edges) {
      if (from === selected) keys.add(to);
      if (to === selected) keys.add(from);
    }
    return keys;
  }, [found.edges, selected]);
  const zoom = (by: number) =>
    setMoved({ ...view, scale: Math.min(MOST, Math.max(LEAST, view.scale * by)) });
  const latest = useRef(zoom);
  useEffect(() => void (latest.current = zoom));
  useEffect(() => {
    const board = svg.current;
    // React's own does not let the page be kept still. Only with Ctrl, or the page would stop here.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      latest.current(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    board?.addEventListener("wheel", wheel, { passive: false });
    return () => board?.removeEventListener("wheel", wheel);
  }, []);
  const [wide, high] = [WIDE / view.scale, HIGH / view.scale];
  const buttons = [
    { name: "Acercar", icon: Plus, run: () => zoom(1.3) },
    { name: "Alejar", icon: Minus, run: () => zoom(1 / 1.3) },
    { name: "Ver todo", icon: Focus, run: () => setMoved(null) },
  ];
  return (
    <div className="relative min-w-0 overflow-hidden rounded-xl border border-line bg-surface">
      <svg
        ref={svg}
        role="group"
        aria-label={t("Dibujo de las relaciones: abajo está lo mismo en lista")}
        viewBox={`${view.x - wide / 2} ${view.y - high / 2} ${wide} ${high}`}
        className="block aspect-[9/8] w-full cursor-grab touch-pan-y select-none @3xl:aspect-[900/560]"
        onPointerDown={(event) => {
          if ((event.target as Element).closest("[data-node]")) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, view };
        }}
        onPointerMove={(event) => {
          const from = drag.current;
          if (!from) return;
          const box = event.currentTarget.getBoundingClientRect();
          const each = Math.max(wide / box.width, high / box.height);
          setMoved({
            ...from.view,
            x: from.view.x - (event.clientX - from.x) * each,
            y: from.view.y - (event.clientY - from.y) * each,
          });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {found.edges.map(({ from, to, label }) => {
          const [a, b] = [at.get(from), at.get(to)];
          if (!a || !b) return null;
          const lit = from === selected || to === selected;
          return (
            <line
              key={`${from} ${label} ${to}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={lit ? "var(--color-accent)" : "currentColor"}
              strokeOpacity={lit ? 0.9 : 0.18}
              strokeWidth={lit ? 1.6 : 1}
            />
          );
        })}
        {found.nodes.map((node) => {
          const { x, y } = at.get(node.key)!;
          const { icon: Icon, color, one } = AROUND_LOOK[node.kind];
          const size = node.key === center ? 20 : node.kind === "project" ? 16 : 12;
          const named =
            found.nodes.length <= NAMED || near.has(node.key) || node.kind === "project";
          return (
            <g
              key={node.key}
              data-node={node.key}
              role="button"
              tabIndex={0}
              aria-pressed={node.key === selected}
              aria-label={`${t(one)}: ${node.ref ? `${node.ref} ` : ""}${node.name}`}
              transform={`translate(${x} ${y})`}
              className="cursor-pointer outline-none focus-visible:[&>circle]:stroke-fg"
              opacity={near.has(node.key) || selected === center ? 1 : 0.45}
              onClick={() => onSelect(node.key)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onSelect(node.key);
              }}
            >
              <title>{node.name}</title>
              <circle
                r={size}
                fill={color}
                stroke={
                  node.key === selected
                    ? "var(--color-accent)"
                    : node.blocked
                      ? "var(--color-danger)"
                      : "var(--color-surface)"
                }
                strokeWidth={node.key === selected || node.blocked ? 3 : 2}
              />
              <Icon
                aria-hidden="true"
                x={-size * 0.6}
                y={-size * 0.6}
                width={size * 1.2}
                height={size * 1.2}
                color="#fff"
              />
              {named ? (
                <text
                  y={size + 13}
                  textAnchor="middle"
                  fontSize={11}
                  className="fill-fg"
                  stroke="var(--color-surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {short(node.kind === "package" ? node.ref! : node.name)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="absolute right-2 bottom-2 flex gap-1 rounded-lg border border-line bg-surface p-1">
        {buttons.map(({ name, icon: Icon, run }) => (
          <button
            key={name}
            type="button"
            onClick={run}
            aria-label={t(name)}
            title={t(name)}
            className="grid size-9 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <Icon className="size-4" />
          </button>
        ))}
      </div>
    </div>
  );
}
