import { useMemo, useState } from "react";
import { intl, t } from "@/app/i18n";
import { axisTicks, resultOf, type Aggregate, type Group, type Pivot } from "@/domain/vault/pivot";
import { compactFor, numbers, short, useRoom } from "./widget-format";

/**
 * More ways to draw what a widget sums up: columns, rings, heat maps and points. Each says what it
 * is pointed at, and its card can show it as a table.
 */

export type Series = { key: string | null; label: string; color: string };
export type TipLine = { series: Series; text: string };
export type OnTip = (
  at: { clientX: number; clientY: number },
  title: string,
  lines: TipLine[],
) => void;

const PAD = { top: 16, right: 8, bottom: 22, left: 52 };
/** The least room of a group of columns: past it, the chart scrolls. */
const BAND = 44;

type Line = {
  row: Group;
  total: number | null;
  values: (number | null)[];
  /** What each value is said as, when it is not the value itself. */
  texts?: string[];
};

/** A bar with its far end rounded, from the line of zero. */
function barPath(x: number, zero: number, end: number, width: number, round: boolean): string {
  const height = Math.abs(end - zero);
  const r = round ? Math.min(4, width / 2, height) : 0;
  const s = end < zero ? 1 : -1;
  return `M${x} ${zero}V${end + s * r}Q${x} ${end} ${x + r} ${end}H${x + width - r}Q${x + width} ${end} ${x + width} ${end + s * r}V${zero}Z`;
}

export function Columns({
  fill,
  whole,
  lines,
  series,
  stacked,
  percent = false,
  onTip,
  onLeave,
}: {
  fill: boolean;
  /** The values are parts of a hundred. */
  percent?: boolean;
  /** On paper nothing scrolls. */
  whole: boolean;
  lines: Line[];
  series: Series[];
  stacked: boolean;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const [box, room, height] = useRoom(fill);
  const format = numbers();
  const width = whole ? room : Math.max(room, PAD.left + PAD.right + lines.length * BAND);
  const inner = Math.max(1, width - PAD.left - PAD.right);
  const band = inner / Math.max(1, lines.length);
  // Names that do not fit lie on their side, where they have more room.
  const slanted = lines.some(({ row }) => row.label.length * 6.2 > band - 4);
  const bottom = slanted ? 66 : PAD.bottom;
  const ticks = useMemo(() => {
    if (percent) return [0, 25, 50, 75, 100];
    const sizes = lines.flatMap((line) =>
      stacked
        ? [line.values.reduce<number>((sum, value) => sum + (value ?? 0), 0)]
        : line.values.map((value) => value ?? 0),
    );
    return axisTicks(
      sizes.reduce((a, b) => Math.min(a, b), 0),
      sizes.reduce((a, b) => Math.max(a, b), 0),
    );
  }, [lines, stacked, percent]);
  const [low, high] = [ticks[0]!, ticks.at(-1)!];
  const y = (value: number) =>
    PAD.top + (1 - (value - low) / (high - low)) * (height - PAD.top - bottom);
  const compact = compactFor(low, high);
  const across = stacked ? 1 : series.length;
  const thick = Math.max(1, Math.min(24, (band * 0.75 - 2 * (across - 1)) / across));
  // Beside a few columns, their number; with more, the axis and the tip say it.
  const named =
    !percent && series.length === 1 && band >= BAND && !lines.some(({ total }) => (total ?? 0) < 0);
  return (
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
              {percent ? " %" : ""}
            </text>
          </g>
        ))}
        {lines.map(({ row, total, values, texts }, index) => {
          const left = PAD.left + band * index;
          const start = left + (band - (thick * across + 2 * (across - 1))) / 2;
          const last = values.reduce<number>((at, value, place) => (value ? place : at), -1);
          let sum = 0;
          const tip = values.flatMap((value, place) =>
            value === null
              ? []
              : [{ series: series[place]!, text: texts?.[place] ?? format(value) }],
          );
          return (
            <g
              key={row.key}
              tabIndex={0}
              role="img"
              aria-label={`${row.label}: ${format(total)}`}
              className="group outline-none"
              onPointerMove={(event) => onTip(event, row.label, tip)}
              onFocus={(event) => {
                const at = event.currentTarget.getBoundingClientRect();
                onTip({ clientX: at.left + at.width / 2, clientY: at.top }, row.label, tip);
              }}
              onBlur={onLeave}
            >
              <rect
                x={left}
                y={PAD.top}
                width={band}
                height={Math.max(0, height - PAD.top - bottom)}
                fill="var(--color-elevated)"
                className="opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60"
              />
              {values.map((value, place) => {
                if (!value) return null;
                const from = stacked ? sum : 0;
                if (stacked) sum += value;
                // The gap between what is stacked.
                const gap = from > 0 ? 2 : 0;
                const [base, end] = [y(from) - gap, y(from + value)];
                if (stacked && base <= end) return null;
                return (
                  <path
                    key={series[place]!.key}
                    d={barPath(
                      stacked ? start : start + place * (thick + 2),
                      base,
                      end,
                      thick,
                      !stacked || place === last,
                    )}
                    fill={series[place]!.color}
                  />
                );
              })}
              {named && total !== null ? (
                <text
                  x={left + band / 2}
                  y={y(total) - 5}
                  textAnchor="middle"
                  fill="var(--color-muted)"
                >
                  {compact.format(total)}
                </text>
              ) : null}
              {slanted ? (
                <text
                  transform={`translate(${left + band / 2 + 3} ${height - bottom + 12}) rotate(-40)`}
                  textAnchor="end"
                  fill="var(--color-faint)"
                >
                  <title>{row.label}</title>
                  {short(row.label, 80)}
                </text>
              ) : (
                <text
                  x={left + band / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fill="var(--color-faint)"
                >
                  {row.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The parts of a whole, with their number and their share beside their name. */
export function Ring({
  fill,
  parts,
  name,
  onTip,
  onLeave,
}: {
  fill: boolean;
  parts: { series: Series; value: number }[];
  name: string;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const format = numbers();
  const share = new Intl.NumberFormat(intl(), { style: "percent", maximumFractionDigits: 1 });
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (parts.some((part) => part.value < 0))
    return (
      <p className="py-6 text-center text-sm text-muted">
        {t("Con números negativos no hay partes de un total: usa barras o columnas.")}
      </p>
    );
  const [middle, outer, inner] = [80, 78, 52];
  const at = (turn: number, radius: number) =>
    `${(middle + radius * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(middle - radius * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;
  let from = 0;
  const compact = compactFor(0, total);
  return (
    <div
      className={`flex flex-wrap items-center justify-center gap-4 ${fill ? "min-h-0 flex-1 overflow-auto" : ""}`}
    >
      <svg viewBox="0 0 160 160" width={160} height={160} role="img" aria-label={name}>
        {parts.map(({ series, value }) => {
          if (!value) return null;
          const start = from;
          // A whole turn has no arc: it stops just before.
          const end = start + Math.min(value / total, 0.99999);
          from += value / total;
          const large = end - start > 0.5 ? 1 : 0;
          return (
            <path
              key={series.key}
              d={`M${at(start, outer)}A${outer} ${outer} 0 ${large} 1 ${at(end, outer)}L${at(end, inner)}A${inner} ${inner} 0 ${large} 0 ${at(start, inner)}Z`}
              fill={series.color}
              stroke="var(--color-surface)"
              strokeWidth={2}
              onPointerMove={(event) =>
                onTip(event, series.label, [
                  {
                    series: { ...series, label: share.format(value / total) },
                    text: format(value),
                  },
                ])
              }
              onPointerLeave={onLeave}
            />
          );
        })}
        <text
          x={middle}
          y={middle}
          dy="0.35em"
          textAnchor="middle"
          fill="var(--color-fg)"
          fontSize={20}
          fontWeight={600}
        >
          {compact.format(total)}
        </text>
      </svg>
      <ul className="min-w-40 flex-1 space-y-1 text-xs">
        {parts.map(({ series, value }) => (
          <li key={series.key} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: series.color }} />
            <span className="min-w-0 flex-1 truncate text-muted" title={series.label}>
              {series.label}
            </span>
            <span className="tabular-nums">{format(value)}</span>
            <span className="w-12 text-right text-faint tabular-nums">
              {total ? share.format(value / total) : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** From almost the card to the whole color. */
const tone = (part: number) =>
  `color-mix(in oklab, var(--chart-1) ${Math.round(8 + part * 92)}%, var(--color-surface))`;

/** Two groups crossed, darker where there is more. The numbers are in the cells. */
export function Heat({
  fill,
  whole,
  data,
  aggregate,
  rowName,
  columnLabel,
  most,
}: {
  fill: boolean;
  whole: boolean;
  data: Pivot;
  aggregate: Aggregate;
  rowName: string;
  columnLabel: (column: Group) => string;
  most: number;
}) {
  const format = numbers();
  const rows = data.rows.slice(0, most);
  const { low, high } = useMemo(() => {
    let [least, top] = [Infinity, -Infinity];
    for (const row of data.rows)
      for (const column of data.columns) {
        const value = resultOf(data.cell(row.key, column.key), aggregate);
        if (value === null) continue;
        least = Math.min(least, value);
        top = Math.max(top, value);
      }
    // From the least to the most, which the scale under it says.
    return { low: least, high: top };
  }, [data, aggregate]);
  return (
    <div className={`overflow-auto ${fill ? "h-full" : whole ? "" : "max-h-96"}`}>
      <table className="w-full border-separate border-spacing-0.5 text-xs">
        <thead className="text-muted">
          <tr>
            <th className="sticky top-0 left-0 z-10 bg-surface px-1 text-left font-medium">
              {rowName}
            </th>
            {data.columns.map((column) => (
              <th
                key={column.key}
                title={columnLabel(column)}
                className="sticky top-0 max-w-24 truncate bg-surface px-1 text-center font-medium"
              >
                {columnLabel(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th
                title={row.label}
                className="sticky left-0 h-8 max-w-40 truncate bg-surface px-1 text-left font-normal"
              >
                {row.label}
              </th>
              {data.columns.map((column) => {
                const value = resultOf(data.cell(row.key, column.key), aggregate);
                const part = value === null ? 0 : (value - low) / (high - low || 1);
                return (
                  <td
                    key={column.key}
                    title={`${row.label} · ${columnLabel(column)}: ${format(value) || "—"}`}
                    className="h-8 min-w-10 rounded-sm px-1 text-center tabular-nums"
                    style={
                      value === null
                        ? { background: "var(--color-inset)" }
                        : {
                            background: tone(part),
                            color: part > 0.6 ? "#fff" : "var(--color-fg)",
                          }
                    }
                  >
                    {format(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {high > low ? (
        <p className="sticky left-0 flex items-center gap-2 px-1 pt-2 text-xs text-muted tabular-nums">
          {format(low)}
          <span
            aria-hidden
            className="h-2 w-24 rounded-sm"
            style={{
              background: `linear-gradient(to right, ${tone(0)}, ${tone(1)})`,
            }}
          />
          {format(high)}
        </p>
      ) : null}
    </div>
  );
}

export type Dot = { x: number; y: number; name: string; series: Series };

/** Each row by two of its numbers. */
export function Dots({
  fill,
  dots,
  xName,
  yName,
  onTip,
  onLeave,
}: {
  fill: boolean;
  dots: Dot[];
  xName: string;
  yName: string;
  onTip: OnTip;
  onLeave: () => void;
}) {
  const [box, width, height] = useRoom(fill);
  const [near, setNear] = useState<Dot | null>(null);
  const format = numbers();
  const { across, up } = useMemo(() => {
    const span = (of: (dot: Dot) => number) => {
      let [low, high] = [Infinity, -Infinity];
      for (const dot of dots) {
        low = Math.min(low, of(dot));
        high = Math.max(high, of(dot));
      }
      return axisTicks(low, high, 4, false);
    };
    return { across: span((dot) => dot.x), up: span((dot) => dot.y) };
  }, [dots]);
  const bottom = 38;
  const top = 26;
  const inner = Math.max(1, width - PAD.left - PAD.right);
  const x = (value: number) =>
    PAD.left + ((value - across[0]!) / (across.at(-1)! - across[0]!)) * inner;
  const y = (value: number) =>
    top + (1 - (value - up[0]!) / (up.at(-1)! - up[0]!)) * (height - top - bottom);
  const compactX = compactFor(across[0]!, across.at(-1)!);
  const compactY = compactFor(up[0]!, up.at(-1)!);
  return (
    <div ref={box} className={`min-w-0 ${fill ? "min-h-0 flex-1" : ""}`}>
      <svg
        role="img"
        aria-label={`${yName} · ${xName}`}
        width={width}
        height={height}
        className="block text-[11px]"
        onPointerLeave={() => {
          setNear(null);
          onLeave();
        }}
        onPointerMove={(event) => {
          const at = event.currentTarget.getBoundingClientRect();
          const [px, py] = [event.clientX - at.left, event.clientY - at.top];
          let best: Dot | null = null;
          let least = 24 ** 2;
          for (const dot of dots) {
            const far = (x(dot.x) - px) ** 2 + (y(dot.y) - py) ** 2;
            if (far < least) [best, least] = [dot, far];
          }
          setNear(best);
          if (!best) return onLeave();
          onTip(event, best.name, [
            { series: { ...best.series, key: "x", label: xName }, text: format(best.x) },
            { series: { ...best.series, key: "y", label: yName }, text: format(best.y) },
          ]);
        }}
      >
        {up.map((tick) => (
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
              {compactY.format(tick)}
            </text>
          </g>
        ))}
        {across.map((tick, index) => (
          <text
            key={tick}
            x={x(tick)}
            y={height - bottom + 14}
            textAnchor={index === across.length - 1 ? "end" : "middle"}
            fill="var(--color-faint)"
          >
            {compactX.format(tick)}
          </text>
        ))}
        <text x={4} y={10} fill="var(--color-muted)">
          {short(yName, width - 8)}
        </text>
        <text x={PAD.left + inner / 2} y={height - 6} textAnchor="middle" fill="var(--color-muted)">
          {short(xName, inner)}
        </text>
        {dots.map((dot, index) => (
          <circle
            key={index}
            cx={x(dot.x)}
            cy={y(dot.y)}
            r={dot === near ? 6 : 4}
            fill={dot.series.color}
            fillOpacity={dots.length > 200 ? 0.6 : 0.9}
            stroke="var(--color-surface)"
            strokeWidth={dots.length > 200 ? 0.5 : 1.5}
          />
        ))}
      </svg>
    </div>
  );
}
