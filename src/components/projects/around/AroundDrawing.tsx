import { useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { AROUND_LOOK, EDGE_NAME, placeAround, type Point } from "@/app/projects/around";
import { QUIET } from "@/app/projects/setup";
import type { Around } from "@/domain/projects/around";
import { DrawingBoard } from "../DrawingBoard";

/** It opens no smaller than this: the names keep their size, but would be one over another. */
const LEGIBLE = 0.6;
/** With more relations than these, their names are only in the detail. */
const TIES = 12;
/** With more than these, only the names of what is chosen and what is next to it. */
const NAMED = 60;
const short = (name: string) => (name.length > 24 ? `${name.slice(0, 23)}…` : name);

/** The drawing: moved by dragging and made bigger with the wheel. The list below says the same. */
export function AroundDrawing({
  found,
  center,
  selected,
  onSelect,
  onDetail,
}: {
  found: Around;
  center: string;
  selected: string;
  onSelect: (key: string) => void;
  /** To what is said of what is chosen, where it is not beside the drawing. */
  onDetail: () => void;
}) {
  const [before, setBefore] = useState<{ found: Around; at: Map<string, Point> } | null>(null);
  const at = useMemo(
    () => (before?.found === found ? before.at : placeAround(found, center, before?.at)),
    [found, center, before],
  );
  if (before?.found !== found) setBefore({ found, at });
  const points = useMemo(() => [...at.values()], [at]);
  const limits = useMemo(() => {
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    return {
      left: Math.min(...xs) - 80,
      right: Math.max(...xs) + 80,
      top: Math.min(...ys) - 40,
      bottom: Math.max(...ys) + 50,
    };
  }, [points]);
  /** Under the pointer or with the focus: while it is, it counts more than what is chosen. */
  const [pointed, setPointed] = useState<string | null>(null);
  const lit = pointed && at.has(pointed) ? pointed : selected;
  const near = useMemo(() => {
    const keys = new Set([lit]);
    for (const { from, to } of found.edges) {
      if (from === lit) keys.add(to);
      if (to === lit) keys.add(from);
    }
    return keys;
  }, [found.edges, lit]);
  const ties = found.edges.filter(({ from, to }) => from === lit || to === lit);
  const chosen = found.nodes.find((node) => node.key === selected);
  return (
    <DrawingBoard
      label={t("Dibujo de las relaciones: abajo está lo mismo en lista")}
      limits={limits}
      points={points}
      focus={at.get(selected) ?? points[0]!}
      legible={LEGIBLE}
      foot={
        chosen ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-muted">{t(AROUND_LOOK[chosen.kind].one)}</span>
            <strong className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">
              {chosen.ref ? `${chosen.ref} ` : ""}
              {chosen.name}
            </strong>
            <button type="button" onClick={onDetail} className={`${QUIET} @4xl:hidden`}>
              {t("Ver detalle")}
            </button>
          </div>
        ) : null
      }
    >
      {(scale, reveal) => {
        // Letters and what is pressed are never smaller on the screen than they can be.
        const letters = Math.max(12, 11.5 / scale);
        const finger = 22 / scale;
        return (
          <>
            {found.edges.map(({ from, to, label }) => {
              const [a, b] = [at.get(from), at.get(to)];
              if (!a || !b) return null;
              const on = from === lit || to === lit;
              return (
                <line
                  key={`${from} ${label} ${to}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={on ? "var(--color-accent)" : "currentColor"}
                  strokeOpacity={on ? 0.9 : 0.25}
                  strokeWidth={on ? 1.6 : 1}
                />
              );
            })}
            {found.nodes.map((node) => {
              const { x, y } = at.get(node.key)!;
              const { icon: Icon, color, one } = AROUND_LOOK[node.kind];
              const size = node.key === center ? 20 : node.kind === "project" ? 16 : 13;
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
                  opacity={near.has(node.key) || lit === center ? 1 : 0.45}
                  onClick={() => onSelect(node.key)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onSelect(node.key);
                  }}
                  onFocus={() => {
                    setPointed(node.key);
                    reveal({ x, y });
                  }}
                  onBlur={() => setPointed(null)}
                  onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(node.key)}
                  onPointerLeave={() => setPointed(null)}
                >
                  <title>{node.name}</title>
                  <circle r={Math.max(size, finger)} fill="transparent" />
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
                    <Halo y={size + letters + 2} size={letters}>
                      {short(node.kind === "package" ? node.ref! : node.name)}
                    </Halo>
                  ) : null}
                </g>
              );
            })}
            {ties.length <= TIES
              ? ties.map(({ from, to, label }, index) => {
                  const [a, b] = [at.get(from), at.get(to)];
                  if (!a || !b) return null;
                  // Two between the same ones are said one under the other.
                  const line = ties
                    .slice(0, index)
                    .filter(
                      (one) => [one.from, one.to].sort().join() === [from, to].sort().join(),
                    ).length;
                  return (
                    <g
                      key={`${from} ${label} ${to}`}
                      data-tie={label}
                      transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2})`}
                      pointerEvents="none"
                    >
                      <Halo y={letters / 3 + line * letters * 1.2} size={letters} quiet>
                        {t(EDGE_NAME[label]?.[from === lit ? 0 : 1] ?? label)}
                      </Halo>
                    </g>
                  );
                })
              : null}
          </>
        );
      }}
    </DrawingBoard>
  );
}

/** Letters that are read over a line. */
function Halo({
  y,
  size,
  quiet = false,
  children,
}: {
  y: number;
  size: number;
  quiet?: boolean;
  children: React.ReactNode;
}) {
  return (
    <text
      y={y}
      textAnchor="middle"
      fontSize={size}
      className={quiet ? "fill-muted" : "fill-fg"}
      stroke="var(--color-surface)"
      strokeWidth={size / 2}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {children}
    </text>
  );
}
