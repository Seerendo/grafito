import { useMemo } from "react";
import { intl, t } from "@/app/i18n";
import {
  axisTicks,
  filledBuckets,
  resultOf,
  shareOut,
  steps,
  type Group,
  type Pivot,
  type Widget,
} from "@/domain/vault/pivot";
import { bucketLabel } from "./row-groups";
import type { OnTip, Series } from "./WidgetCharts";
import { compactFor, numbers, short, useRoom } from "./widget-format";

/**
 * Figures that answer one question: how it goes (indicator, gauge), what is left at each step
 * (funnel), what adds up to a total (waterfall) and what takes most room of it (areas).
 */

const percent = (digits = 0) =>
  new Intl.NumberFormat(intl(), { style: "percent", maximumFractionDigits: digits });

const Sentence = ({ children }: { children: string }) => (
  <p className="py-6 text-center text-sm text-muted">{children}</p>
);
const negative = () => t("Con números negativos no hay partes de un total: usa barras o columnas.");

function Goal({ value, goal }: { value: number | null; goal: number }) {
  const part = goal && value !== null ? value / goal : null;
  return (
    <div className="mt-2 text-xs text-muted">
      <div className="h-2 overflow-hidden rounded-full bg-elevated">
        <div
          className="h-full rounded-full bg-(--chart-1)"
          style={{ width: `${Math.max(0, Math.min(1, part ?? 0)) * 100}%` }}
        />
      </div>
      <p className="mt-1 tabular-nums">
        {t("Meta: {0}", { 0: numbers()(goal) })}
        {part === null ? "" : ` · ${percent().format(part)}`}
      </p>
    </div>
  );
}

/** The last period, against the one before it, and how it got there. */
export function Indicator({ data, widget }: { data: Pivot; widget: Widget }) {
  const { aggregate, unit } = widget;
  const adds = aggregate === "count" || aggregate === "sum";
  const times = filledBuckets(data.rows.map((row) => row.key).filter(Boolean), unit);
  const values = times.map(
    (bucket) => resultOf(data.rowTotal(bucket), aggregate) ?? (adds ? 0 : null),
  );
  const last = times.at(-1);
  if (!last) return <Sentence>{t("No hay filas que resumir.")}</Sentence>;
  const [value, before] = [values.at(-1) ?? null, values.at(-2) ?? null];
  const change = value !== null && before ? (value - before) / Math.abs(before) : null;
  const known = values.filter((one) => one !== null);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const drawn = values
    .map((one, index) =>
      one === null
        ? ""
        : `${(index / Math.max(1, values.length - 1)) * 100},${28 - ((one - low) / (high - low || 1)) * 24}`,
    )
    .filter(Boolean)
    .join(" ");
  return (
    <div>
      <p className="text-xs text-muted">{bucketLabel(last, unit)}</p>
      <p className="text-3xl font-semibold tabular-nums">{numbers()(value) || "—"}</p>
      {times.length > 1 ? (
        <>
          <p className="text-xs text-muted tabular-nums">
            {change === null
              ? "—"
              : `${change > 0 ? "▲" : change < 0 ? "▼" : "="} ${percent(1).format(Math.abs(change))}`}{" "}
            {t("frente a {0}", { 0: bucketLabel(times.at(-2)!, unit) })}
          </p>
          <svg
            viewBox="0 0 100 32"
            preserveAspectRatio="none"
            aria-hidden
            className="mt-2 h-8 w-full"
          >
            <polyline
              points={drawn}
              fill="none"
              stroke="var(--chart-1)"
              strokeWidth={2}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </>
      ) : null}
      {widget.goal ? <Goal value={value} goal={widget.goal} /> : null}
    </div>
  );
}

/** How much of what is wanted there is: half a turn is all of it. */
export function Gauge({
  value,
  goal,
  name,
  fill,
}: {
  value: number | null;
  goal: number;
  name: string;
  fill: boolean;
}) {
  const part = value === null ? 0 : value / goal;
  const turn = Math.max(0, Math.min(1, part)) * Math.PI;
  const at = (angle: number) =>
    `${(100 - 80 * Math.cos(angle)).toFixed(2)} ${(92 - 80 * Math.sin(angle)).toFixed(2)}`;
  const format = numbers();
  const said = `${format(value) || "—"} · ${percent().format(part)}`;
  return (
    <svg
      viewBox="0 0 200 124"
      role="img"
      aria-label={`${name}: ${said}`}
      className={`mx-auto block w-full max-w-80 ${fill ? "h-full" : ""}`}
    >
      <g fill="none" strokeWidth={18} strokeLinecap="round">
        <path d={`M${at(0)}A80 80 0 0 1 ${at(Math.PI)}`} stroke="var(--color-elevated)" />
        {turn > 0.01 ? (
          <path d={`M${at(0)}A80 80 0 0 1 ${at(turn)}`} stroke="var(--chart-1)" />
        ) : null}
      </g>
      <text
        x={100}
        y={84}
        textAnchor="middle"
        fontSize={28}
        fontWeight={600}
        fill="var(--color-fg)"
      >
        {percent().format(part)}
      </text>
      <text x={100} y={118} textAnchor="middle" fontSize={12} fill="var(--color-muted)">
        {t("{0} de {1}", { 0: format(value) || "—", 1: format(goal) })}
      </text>
    </svg>
  );
}

type Part = { row: Group; total: number | null };

/** Each step as wide as what is left of the first one. */
export function Funnel({
  parts,
  fill,
  whole,
  onTip,
  onLeave,
}: {
  parts: Part[];
  fill: boolean;
  whole: boolean;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const format = numbers();
  const most = parts.reduce((top, { total }) => Math.max(top, total ?? 0), 0);
  const first = parts[0]?.total ?? 0;
  if (parts.some(({ total }) => (total ?? 0) < 0)) return <Sentence>{negative()}</Sentence>;
  return (
    <ul
      className={`space-y-1 overflow-y-auto ${fill ? "min-h-0 flex-1" : whole ? "" : "max-h-96"}`}
    >
      {parts.map(({ row, total }, index) => {
        const share = first ? percent().format((total ?? 0) / first) : "";
        const before = parts[index - 1]?.total;
        const lines = [
          { series: { key: "n", label: share, color: "var(--chart-1)" }, text: format(total) },
          ...(before
            ? [
                {
                  series: {
                    key: "b",
                    label: t("del paso anterior"),
                    color: "var(--color-faint)",
                  },
                  text: percent().format((total ?? 0) / before),
                },
              ]
            : []),
        ];
        return (
          <li
            key={row.key}
            tabIndex={0}
            aria-label={`${row.label}: ${format(total)} (${share})`}
            onPointerMove={(event) => onTip(event, row.label, lines)}
            onFocus={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onTip({ clientX: box.left + box.width / 2, clientY: box.bottom }, row.label, lines);
            }}
            onBlur={onLeave}
            className="flex min-h-9 items-center gap-2 rounded text-xs hover:bg-elevated/60"
          >
            <span className="w-[26%] shrink-0 truncate text-right text-muted" title={row.label}>
              {row.label}
            </span>
            <span className="flex min-w-0 flex-1 justify-center">
              <span
                className="h-7 min-w-0.5 rounded-sm bg-(--chart-1)"
                style={{ width: `${most ? ((total ?? 0) / most) * 100 : 0}%` }}
              />
            </span>
            <span className="w-24 shrink-0 tabular-nums">
              {format(total)} <span className="text-faint">{share}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Few enough to have their name under them. */
const MOST_STEPS = 30;
const PAD = { top: 18, right: 8, bottom: 66, left: 52 };

/** The ups and downs one after another, and what they come to. */
export function Waterfall({
  parts,
  fill,
  whole,
  onTip,
  onLeave,
}: {
  parts: Part[];
  fill: boolean;
  whole: boolean;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const [box, room, height] = useRoom(fill);
  const format = numbers();
  const { bars, ticks } = useMemo(() => {
    const kept = parts.length > MOST_STEPS ? parts.slice(0, MOST_STEPS - 1) : parts;
    const rest = parts.slice(kept.length).reduce((sum, { total }) => sum + (total ?? 0), 0);
    const all = [
      ...kept.map(({ row, total }) => ({ key: row.key, label: row.label, value: total ?? 0 })),
      ...(parts.length > kept.length
        ? [{ key: "\u0000rest", label: t("Otros"), value: rest }]
        : []),
    ];
    const moved = steps(all.map(({ value }) => value));
    const end = moved.at(-1)?.to ?? 0;
    const bars = [
      ...all.map((one, index) => ({ ...one, ...moved[index]!, last: false })),
      { key: "\u0000total", label: t("Total"), value: end, from: 0, to: end, last: true },
    ];
    const ends = bars.flatMap(({ from, to }) => [from, to]);
    return { bars, ticks: axisTicks(Math.min(...ends), Math.max(...ends)) };
  }, [parts]);
  const width = whole ? room : Math.max(room, PAD.left + PAD.right + bars.length * 36);
  const band = (width - PAD.left - PAD.right) / bars.length;
  const thick = Math.min(36, band * 0.7);
  const [low, high] = [ticks[0]!, ticks.at(-1)!];
  const y = (value: number) =>
    PAD.top + (1 - (value - low) / (high - low)) * (height - PAD.top - PAD.bottom);
  const compact = compactFor(low, high);
  const colorOf = (bar: { last: boolean; value: number }) =>
    bar.last ? "var(--color-muted)" : bar.value < 0 ? "var(--chart-2)" : "var(--chart-1)";
  return (
    <>
      <ul className="mb-1 flex shrink-0 flex-wrap gap-x-3 text-xs text-muted">
        {[
          { last: false, value: 1, label: t("Suma") },
          { last: false, value: -1, label: t("Resta") },
          { last: true, value: 0, label: t("Total") },
        ].map((one) => (
          <li key={one.label} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: colorOf(one) }} />
            {one.label}
          </li>
        ))}
      </ul>
      <div
        ref={box}
        className={`min-w-0 overflow-x-auto overflow-y-hidden ${fill ? "min-h-0 flex-1" : ""}`}
      >
        <svg role="group" width={width} height={height} className="block text-[11px]">
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--color-line)"
              />
              <text
                x={PAD.left - 6}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
                fill="var(--color-faint)"
              >
                {compact.format(tick)}
              </text>
            </g>
          ))}
          {bars.map((bar, index) => {
            const left = PAD.left + band * index;
            const top = y(Math.max(bar.from, bar.to));
            const series: Series = { key: bar.key, label: "", color: colorOf(bar) };
            const lines = [
              { series, text: format(bar.value) },
              ...(bar.last
                ? []
                : [
                    {
                      series: {
                        key: "sum",
                        label: t("acumulado"),
                        color: "var(--color-faint)",
                      },
                      text: format(bar.to),
                    },
                  ]),
            ];
            return (
              <g
                key={bar.key}
                tabIndex={0}
                role="img"
                aria-label={`${bar.label}: ${format(bar.value)}`}
                className="group outline-none"
                onPointerMove={(event) => onTip(event, bar.label, lines)}
                onFocus={(event) => {
                  const at = event.currentTarget.getBoundingClientRect();
                  onTip({ clientX: at.left + at.width / 2, clientY: at.top }, bar.label, lines);
                }}
                onBlur={onLeave}
              >
                <rect
                  x={left}
                  y={PAD.top}
                  width={band}
                  height={Math.max(0, height - PAD.top - PAD.bottom)}
                  fill="var(--color-elevated)"
                  className="opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60"
                />
                <rect
                  x={left + (band - thick) / 2}
                  y={top}
                  width={thick}
                  height={Math.max(1, Math.abs(y(bar.from) - y(bar.to)))}
                  rx={2}
                  fill={colorOf(bar)}
                />
                {bar.last ? null : (
                  <line
                    x1={left + (band + thick) / 2}
                    x2={left + band + (band - thick) / 2}
                    y1={y(bar.to)}
                    y2={y(bar.to)}
                    stroke="var(--color-faint)"
                  />
                )}
                <text x={left + band / 2} y={top - 5} textAnchor="middle" fill="var(--color-muted)">
                  {compact.format(bar.value)}
                </text>
                <text
                  transform={`translate(${left + band / 2 + 3} ${height - PAD.bottom + 14}) rotate(-40)`}
                  textAnchor="end"
                  fill="var(--color-faint)"
                >
                  <title>{bar.label}</title>
                  {short(bar.label, 76)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </>
  );
}

/** Smaller than these there is nothing to read in a piece. */
const MOST_AREAS = 40;

/** Each group with the room its part of the total gives it; darker, the larger. */
export function Areas({
  parts,
  fill,
  onTip,
  onLeave,
}: {
  parts: Part[];
  fill: boolean;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const [box, width, height] = useRoom(fill);
  const format = numbers();
  const { pieces, total } = useMemo(() => {
    const all = parts
      .map(({ row, total }) => ({ key: row.key, label: row.label, value: total ?? 0 }))
      .sort((a, b) => b.value - a.value);
    const kept = all.length > MOST_AREAS ? all.slice(0, MOST_AREAS - 1) : all;
    const rest = all.slice(kept.length).reduce((sum, { value }) => sum + value, 0);
    const pieces =
      all.length > kept.length
        ? [...kept, { key: "\u0000rest", label: t("Otros"), value: rest }]
        : kept;
    return { pieces, total: pieces.reduce((sum, { value }) => sum + value, 0) };
  }, [parts]);
  if (pieces.some(({ value }) => value < 0)) return <Sentence>{negative()}</Sentence>;
  const boxes = shareOut(
    pieces.map(({ value }) => value),
    { x: 0, y: 0, w: width, h: height },
  );
  const top = pieces.reduce((most, { value }) => Math.max(most, value), 0);
  return (
    <div ref={box} className={`min-w-0 overflow-hidden ${fill ? "min-h-0 flex-1" : ""}`}>
      <svg role="group" width={width} height={height} className="block text-xs">
        {pieces.map(({ key, label, value }, index) => {
          const { x, y, w, h } = boxes[index]!;
          if (w < 2 || h < 2) return null;
          const share = percent(1).format(value / total);
          const color = `color-mix(in oklab, var(--chart-1) ${Math.round(16 + (top ? value / top : 0) * 32)}%, var(--color-surface))`;
          const lines = [
            { series: { key, label: share, color: "var(--chart-1)" }, text: format(value) },
          ];
          return (
            <g
              key={key}
              tabIndex={0}
              role="img"
              aria-label={`${label}: ${format(value)} (${share})`}
              className="group outline-none"
              onPointerMove={(event) => onTip(event, label, lines)}
              onFocus={(event) => {
                const at = event.currentTarget.getBoundingClientRect();
                onTip({ clientX: at.left + at.width / 2, clientY: at.top + 20 }, label, lines);
              }}
              onBlur={onLeave}
            >
              <rect
                x={x + 1}
                y={y + 1}
                width={w - 2}
                height={h - 2}
                rx={3}
                fill={color}
                strokeWidth={2}
                className="group-hover:stroke-(--chart-1) group-focus-visible:stroke-(--chart-1)"
              />
              {w > 44 && h > 22 ? (
                <text x={x + 8} y={y + 18} fill="var(--color-fg)">
                  {short(label, w - 14)}
                </text>
              ) : null}
              {w > 44 && h > 40 ? (
                <text x={x + 8} y={y + 34} fill="var(--color-muted)">
                  {short(`${format(value)} · ${share}`, w - 14)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
