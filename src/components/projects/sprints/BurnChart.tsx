import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { amount, UNIT_NAME } from "@/app/projects/sprints";
import { Select } from "@/components/ui/Select";
import { burnOf, UNITS, type BurnDay, type Unit } from "@/domain/projects/sprint";
import type { SprintRead } from "@/server/projects/sprints";

const HEIGHT = 260;
const PAD = { top: 16, right: 16, bottom: 28, left: 52 };
type Kind = "down" | "up";

/** Round steps: 1, 2 or 5 by a power of ten; of the effort, whole hours. */
function stepsOf(most: number, unit: Unit): number[] {
  const one = unit === "minutes" ? 60 : 1;
  const rough = Math.max(1, most / one / 4);
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((by) => by * ten).find((by) => by >= rough)! * one;
  const out = [0];
  while (out.at(-1)! < most) out.push(out.at(-1)! + step);
  return out.length > 1 ? out : [0, step];
}

/** A line for each run of days that were written down: over a gap there is nothing. */
function runs(values: (number | null)[], x: (index: number) => number, y: (v: number) => number) {
  const out: { x: number; y: number }[][] = [];
  let open = false;
  values.forEach((value, index) => {
    if (value === null) {
      open = false;
      return;
    }
    if (!open) out.push([]);
    open = true;
    out.at(-1)!.push({ x: x(index), y: y(value) });
  });
  return out;
}
const pathOf = (points: { x: number; y: number }[]) =>
  points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join("");

function sayDay(day: BurnDay, unit: Unit, kind: Kind): string {
  const when = showDay(day.day);
  const parts =
    day.left === null
      ? [day.gap ? t("sin datos de ese día") : t("todavía no ha llegado")]
      : kind === "down"
        ? [t("quedan {0}", { 0: amount(day.left, unit) })]
        : [
            t("hecho: {0}", { 0: amount(day.done!, unit) }),
            t("en el sprint: {0}", { 0: amount(day.scope!, unit) }),
          ];
  if (kind === "down" && day.ideal !== null)
    parts.push(t("a ritmo parejo: {0}", { 0: amount(day.ideal, unit) }));
  return `${when} · ${parts.join(" · ")}`;
}

/**
 * What is left of a sprint day by day against an even pace, or what is done against all there is in
 * it. A day that nobody wrote down is a gap. The same is below, as a table.
 */
export function BurnChart({ read, first }: { read: SprintRead; first: Unit }) {
  const [unit, setUnit] = useState<Unit>(first);
  const [kind, setKind] = useState<Kind>("down");
  const [at, setAt] = useState<number | null>(null);
  const [width, setWidth] = useState(640);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(260, element.clientWidth)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { range, days: photos, worked, today } = read;
  const days = useMemo(
    () => (range ? burnOf(range, photos, unit, { today, worked }) : []),
    [range, photos, worked, today, unit],
  );
  if (!range || !photos.length) return null;

  const most = Math.max(1, ...days.flatMap((day) => [day.scope ?? 0, day.left ?? 0]));
  const steps = stepsOf(most, unit);
  const top = steps.at(-1)!;
  const inner = width - PAD.left - PAD.right;
  const x = (index: number) =>
    PAD.left + (days.length < 2 ? inner / 2 : (index / (days.length - 1)) * inner);
  const y = (value: number) =>
    HEIGHT - PAD.bottom - (value / top) * (HEIGHT - PAD.top - PAD.bottom);
  const main = runs(
    days.map((day) => (kind === "down" ? day.left : day.done)),
    x,
    y,
  );
  const scope =
    kind === "up"
      ? runs(
          days.map((day) => day.scope),
          x,
          y,
        )
      : [];
  const pace = runs(
    days.map((day) => day.ideal),
    x,
    y,
  )[0];
  const lastWritten = days.reduce((last, day, index) => (day.left === null ? last : index), -1);
  const chosen = at ?? Math.max(0, lastWritten);
  const day = days[chosen]!;
  const every = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(inner / 90))));
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const left = event.clientX - event.currentTarget.getBoundingClientRect().left - PAD.left;
    setAt(
      Math.min(days.length - 1, Math.max(0, Math.round((left / inner) * (days.length - 1) || 0))),
    );
  };
  const keys = (event: KeyboardEvent) => {
    const to = {
      ArrowLeft: chosen - 1,
      ArrowRight: chosen + 1,
      Home: 0,
      End: days.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setAt(Math.min(days.length - 1, Math.max(0, to)));
  };
  const title = kind === "down" ? t("Lo que queda cada día") : t("Lo hecho cada día");
  const value = kind === "down" ? day.left : day.done;

  return (
    <section data-ui="sprint-burn" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">{title}</h2>
        <Select
          label={t("Qué se dibuja")}
          value={kind}
          onChange={(next) => setKind(next === "up" ? "up" : "down")}
        >
          <option value="down">{t("Lo que queda")}</option>
          <option value="up">{t("Lo hecho")}</option>
        </Select>
        <Select
          label={t("Medido en")}
          value={unit}
          onChange={(next) => setUnit(UNITS.find((one) => one === next) ?? "points")}
        >
          {UNITS.map((one) => (
            <option key={one} value={one}>
              {t(UNIT_NAME[one])}
            </option>
          ))}
        </Select>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-0.5 w-5 rounded bg-accent" />
          {kind === "down" ? t("Queda") : t("Hecho")}
        </li>
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`w-5 border-t-2 border-muted ${kind === "down" ? "border-dashed" : ""}`}
          />
          {kind === "down" ? t("Ritmo parejo") : t("Todo lo que hay en el sprint")}
        </li>
      </ul>
      <div ref={box} className="min-w-0">
        <svg
          width={width}
          height={HEIGHT}
          role="slider"
          tabIndex={0}
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={days.length - 1}
          aria-valuenow={chosen}
          aria-valuetext={sayDay(day, unit, kind)}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setAt(null)}
          onKeyDown={keys}
          className="block max-w-full touch-pan-y rounded-md"
        >
          {steps.map((step) => (
            <g key={step}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(step)}
                y2={y(step)}
                className="stroke-line"
              />
              <text
                x={PAD.left - 8}
                y={y(step) + 4}
                textAnchor="end"
                className="fill-muted text-[11px] tabular-nums"
              >
                {unit === "minutes" ? `${step / 60} h` : step}
              </text>
            </g>
          ))}
          {days.map((one, index) =>
            index % every === 0 ? (
              <text
                key={one.day}
                x={x(index)}
                y={HEIGHT - 8}
                textAnchor={
                  index === 0 ? "start" : index > days.length - 1 - every / 2 ? "end" : "middle"
                }
                className="fill-muted text-[11px]"
              >
                {showDay(one.day).replace(/\s\d{4}$/, "")}
              </text>
            ) : null,
          )}
          {kind === "down" && pace ? (
            <path
              d={pathOf(pace)}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="6 4"
              className="stroke-muted"
            />
          ) : null}
          {scope.map((run, index) => (
            <path
              key={index}
              d={pathOf(run)}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              className="stroke-muted"
            />
          ))}
          {main.map((run, index) => (
            <g key={index}>
              {run.length > 1 ? (
                <path
                  d={`${pathOf(run)}L${run.at(-1)!.x},${y(0)}L${run[0]!.x},${y(0)}Z`}
                  className="fill-accent/10"
                />
              ) : null}
              <path
                d={pathOf(run)}
                fill="none"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                className="stroke-accent"
              />
              {/* A day alone between two gaps has no line to be seen by. */}
              {run.length === 1 ? (
                <circle cx={run[0]!.x} cy={run[0]!.y} r={4} className="fill-accent" />
              ) : null}
            </g>
          ))}
          <line
            x1={x(chosen)}
            x2={x(chosen)}
            y1={PAD.top}
            y2={HEIGHT - PAD.bottom}
            className="stroke-faint"
          />
          {value !== null ? (
            <circle
              cx={x(chosen)}
              cy={y(value)}
              r={5}
              strokeWidth={2}
              className="fill-accent stroke-surface"
            />
          ) : null}
        </svg>
      </div>
      <p data-part="day" className="text-sm">
        {sayDay(day, unit, kind)}
      </p>
      {days.some((one) => one.gap) ? (
        <p className="text-xs text-muted">
          {t("Los huecos son días en que el servidor no pudo anotar cómo iba: no se inventan.")}
        </p>
      ) : null}
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer content-center text-muted hover:text-fg">
          {t("Ver como tabla")}
        </summary>
        <div className="relative overflow-x-auto">
          <table className="w-full text-left tabular-nums">
            <thead className="text-xs text-muted">
              <tr>
                {[t("Día"), t("Queda"), t("Hecho"), t("En el sprint"), t("Ritmo parejo")].map(
                  (name) => (
                    <th key={name} scope="col" className="py-2 pr-4 font-normal">
                      {name}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {days.map((one) => (
                <tr key={one.day}>
                  <th scope="row" className="py-1.5 pr-4 font-normal whitespace-nowrap">
                    {showDay(one.day)}
                  </th>
                  {[one.left, one.done, one.scope, one.ideal].map((cell, index) => (
                    <td key={index} className="py-1.5 pr-4 whitespace-nowrap">
                      {cell === null
                        ? one.gap && index < 3
                          ? t("sin datos")
                          : "—"
                        : amount(cell, unit)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
