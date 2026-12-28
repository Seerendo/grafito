import { CircleCheck, CirclePlay, Plus } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { QUIET } from "@/app/projects/setup";
import {
  flowPlacer,
  LINE_HEIGHT,
  pathThrough,
  shortName,
  type FlowPlaces,
} from "@/domain/projects/flow-drawing";
import type { Flow, Transition } from "@/domain/projects/flow";
import { wholeOf, type Limits, type Size } from "@/domain/projects/view-box";
import { DrawingBoard } from "../DrawingBoard";

/** Smaller than this, its names are not read. */
const LEGIBLE = 0.75;
/** The same colours as the dot of a state. */
const COLOR: Record<string, string> = {
  slate: "#94a3b8",
  blue: "#3b82f6",
  green: "#22c55e",
  amber: "#f59e0b",
  red: "#ef4444",
  violet: "#8b5cf6",
};
const FOCUS = "cursor-pointer outline-none focus-visible:[&>rect]:stroke-fg";

const limitsOf = ({ width, height }: FlowPlaces): Limits => ({
  left: 0,
  right: width,
  top: 0,
  bottom: height,
});

/** The workflow drawn: the same transitions as its matrix, each one opens as there. */
export function FlowDrawing({
  flow,
  nameOf,
  colorOf,
  closed,
  faulty,
  onOpen,
  onMake,
}: {
  flow: Flow;
  nameOf: (status: string) => string;
  colorOf: (status: string) => string;
  closed: (status: string) => boolean;
  faulty: (transition: string) => boolean;
  onOpen: (transition: Transition) => void;
  onMake: (from: string) => void;
}) {
  const [place, setPlace] = useState<Awaited<ReturnType<typeof flowPlacer>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<Size>({ width: 900, height: 420 });
  const [chosen, setChosen] = useState<string | null>(null);
  /** Under the pointer, or with the focus: while it is, it counts more than what was chosen. */
  const [pointed, setPointed] = useState<string | null>(null);
  const arrow = useId().replace(/\W/g, "");
  useEffect(() => {
    let live = true;
    void flowPlacer().then(
      (ready) => live && setPlace(() => ready),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  const names = flow.statuses.map(nameOf).join("\n");
  const both = useMemo(
    () => (place ? [true, false].map((across) => place(flow, nameOf, across)) : null),
    // The names are what is used of `nameOf`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [place, flow, names],
  );
  if (failed || !both)
    return (
      <p role={failed ? "alert" : "status"} className="p-3 text-sm text-muted">
        {failed ? t("No se pudo dibujar. La matriz dice lo mismo.") : t("Dibujando diagrama…")}
      </p>
    );
  // Across or down: whichever is seen bigger here.
  const [across, down] = both as [FlowPlaces, FlowPlaces];
  const drawn =
    wholeOf(limitsOf(across), size).scale >= wholeOf(limitsOf(down), size).scale ? across : down;
  const states = new Map(drawn.states.map((state) => [state.id, state]));
  const known = (id: string | null) => (id && states.has(id) ? id : null);
  const lit = known(pointed) ?? known(chosen);
  const focus = states.get(known(chosen) ?? flow.start) ?? drawn.states[0]!;
  const near = new Set([lit]);
  for (const { from, to } of drawn.pairs) {
    if (from === lit) near.add(to);
    if (to === lit) near.add(from);
  }
  // What is said is of the chosen one: with the pointer it would change the room of the drawing.
  const told = known(chosen);
  const said = (from: boolean) =>
    drawn.pairs
      .filter((pair) => (from ? pair.from : pair.to) === told)
      .map(
        (pair) =>
          `${nameOf(from ? pair.to : pair.from)} (${pair.items.map((item) => item.name).join(", ")})`,
      )
      .join(" · ");

  return (
    <DrawingBoard
      label={t("Dibujo del flujo: la matriz dice lo mismo")}
      limits={limitsOf(drawn)}
      points={drawn.states}
      focus={focus}
      legible={LEGIBLE}
      onSize={setSize}
      foot={
        told ? (
          <div data-ui="flow-state" className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <strong className="font-semibold">{nameOf(told)}</strong>
            <span>
              <span className="text-muted">{t("Llega desde:")}</span> {said(false) || "—"}
            </span>
            <span>
              <span className="text-muted">{t("Sale hacia:")}</span> {said(true) || "—"}
            </span>
            <button type="button" onClick={() => onMake(told)} className={`${QUIET} ml-auto`}>
              <Plus aria-hidden="true" className="size-4" />
              {t("Nueva transición desde {0}", { 0: nameOf(told) })}
            </button>
          </div>
        ) : size.width < 560 ? null : (
          <p className="text-muted">
            {t(
              "Elige un estado para ver de dónde se llega y a dónde sale; o una transición, para abrirla.",
            )}
          </p>
        )
      }
    >
      {(_, reveal) => (
        <>
          <defs>
            {[false, true].map((on) => (
              <marker
                key={String(on)}
                id={`${arrow}${on ? "on" : "off"}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                orient="auto-start-reverse"
              >
                <path d="M0 0L8 4L0 8z" fill={on ? "var(--color-accent)" : "var(--color-muted)"} />
              </marker>
            ))}
          </defs>
          {drawn.pairs.map(({ from, to, points }) => {
            const on = lit !== null && (from === lit || to === lit);
            return (
              <path
                key={`${from} ${to}`}
                data-pair={`${from} ${to}`}
                d={pathThrough(points)}
                fill="none"
                stroke={on ? "var(--color-accent)" : "var(--color-muted)"}
                strokeWidth={on ? 2 : 1.25}
                opacity={lit && !on ? 0.25 : 1}
                markerEnd={`url(#${arrow}${on ? "on" : "off"})`}
              />
            );
          })}
          {drawn.states.map(({ id, x, y, width, height }) => {
            const [first, last] = [id === flow.start, closed(id)];
            const Mark = first ? CirclePlay : CircleCheck;
            const what = [first ? t("Inicio") : "", last ? t("Final") : ""]
              .filter(Boolean)
              .join(" · ");
            return (
              <g
                key={id}
                data-status={id}
                role="button"
                tabIndex={0}
                aria-pressed={id === chosen}
                aria-label={what ? `${nameOf(id)}: ${what}` : nameOf(id)}
                transform={`translate(${x - width / 2} ${y - height / 2})`}
                opacity={lit && !near.has(id) ? 0.4 : 1}
                className={FOCUS}
                onClick={() => setChosen(id === chosen ? null : id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  setChosen(id === chosen ? null : id);
                }}
                onFocus={() => {
                  setPointed(id);
                  reveal({ x, y });
                }}
                onBlur={() => setPointed(null)}
                onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(id)}
                onPointerLeave={() => setPointed(null)}
              >
                <title>{nameOf(id)}</title>
                <rect
                  width={width}
                  height={height}
                  rx={first ? height / 2 : 10}
                  fill="var(--color-elevated)"
                  stroke={id === lit ? "var(--color-accent)" : "var(--color-line)"}
                  strokeWidth={id === lit ? 2.5 : 1.5}
                />
                {last ? (
                  <rect
                    x={4}
                    y={4}
                    width={width - 8}
                    height={height - 8}
                    rx={first ? height / 2 - 4 : 7}
                    fill="none"
                    stroke="var(--color-muted)"
                    pointerEvents="none"
                  />
                ) : null}
                <circle
                  cx={20}
                  cy={what ? 20 : height / 2}
                  r={5}
                  fill={COLOR[colorOf(id)] ?? COLOR.slate}
                />
                <text x={32} y={what ? 24 : height / 2 + 4.5} fontSize={14} className="fill-fg">
                  {shortName(nameOf(id))}
                </text>
                {what ? (
                  <>
                    <Mark
                      aria-hidden="true"
                      x={14}
                      y={30}
                      width={12}
                      height={12}
                      color="var(--color-muted)"
                    />
                    <text x={32} y={40} fontSize={11} className="fill-muted">
                      {what}
                    </text>
                  </>
                ) : null}
              </g>
            );
          })}
          {drawn.pairs.map(({ from, to, items, label, width, height }) => (
            <g
              key={`${from} ${to}`}
              transform={`translate(${label.x - width / 2} ${label.y - height / 2})`}
              opacity={lit && from !== lit && to !== lit ? 0.25 : 1}
            >
              {items.map((item, line) => (
                <g
                  key={item.id}
                  data-transition={item.id}
                  role="button"
                  tabIndex={0}
                  aria-label={t("{0}, de {1} a {2}", {
                    0: item.name,
                    1: nameOf(from),
                    2: nameOf(to),
                  })}
                  transform={`translate(0 ${line * LINE_HEIGHT})`}
                  className={`${FOCUS} hover:underline`}
                  onClick={() => onOpen(item)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onOpen(item);
                  }}
                  onFocus={() => reveal(label)}
                >
                  <title>{item.name}</title>
                  <rect
                    width={width}
                    height={LINE_HEIGHT}
                    rx={6}
                    fill="var(--color-surface)"
                    stroke="transparent"
                    strokeWidth={1.5}
                  />
                  <text
                    x={width / 2}
                    y={LINE_HEIGHT / 2 + 4}
                    textAnchor="middle"
                    fontSize={12}
                    className={faulty(item.id) ? "fill-danger" : "fill-fg"}
                  >
                    {shortName(item.name)}
                  </text>
                </g>
              ))}
            </g>
          ))}
        </>
      )}
    </DrawingBoard>
  );
}
