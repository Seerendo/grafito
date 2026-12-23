import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { WIDGET_KINDS, type WidgetKind } from "@/domain/vault/pivot";
import { KIND_LABEL } from "./widget-format";

/**
 * The charts there are, each one drawn with made-up values, to choose by what they look like
 * before giving them the columns of a table.
 */

/** What each one is good for. */
const KIND_USE: Record<WidgetKind, string> = {
  pivot: "Cruzar dos columnas, con sus totales",
  bars: "Comparar grupos con nombres largos",
  columns: "Comparar grupos o periodos",
  line: "Ver cómo cambia algo con el tiempo",
  area: "Ver cuánto suma cada parte con el tiempo",
  donut: "Ver qué parte del total es cada grupo",
  heat: "Encontrar dónde se junta más",
  scatter: "Ver si dos números van juntos",
  number: "Un solo dato, en grande",
  kpi: "El último periodo frente al anterior",
  gauge: "Cuánto se lleva de una meta",
  full: "Comparar cómo se reparte cada grupo",
  treemap: "Ver qué ocupa más, con muchos grupos",
  funnel: "Ver cuánto queda en cada paso",
  waterfall: "Ver qué suma y qué resta hasta el total",
};

const color = (n: number) => `var(--chart-${n})`;
const INK = "var(--color-muted)";
const LINE = "var(--color-line)";

const SAMPLE: Record<WidgetKind, ReactNode> = {
  pivot: (
    <>
      {[0, 1, 2, 3].map((row) =>
        [0, 1, 2, 3].map((column) => {
          const edge = row === 0 || column === 0;
          return (
            <rect
              key={`${row}-${column}`}
              x={8 + column * 27}
              y={9 + row * 14}
              width={24}
              height={11}
              rx={2}
              fill={edge ? INK : color(1)}
              opacity={edge ? 0.45 : row === 3 || column === 3 ? 0.55 : 0.22}
            />
          );
        }),
      )}
    </>
  ),
  bars: (
    <>
      {[92, 70, 54, 30].map((width, index) => (
        <rect
          key={width}
          x={14}
          y={10 + index * 14}
          width={width}
          height={9}
          rx={2}
          fill={color(1)}
        />
      ))}
      <path d="M14 6V66" stroke={LINE} />
    </>
  ),
  columns: (
    <>
      {[26, 44, 34, 52, 40].map((height, index) => (
        <g key={index}>
          <rect
            x={12 + index * 21}
            y={64 - height}
            width={7}
            height={height}
            rx={2}
            fill={color(1)}
          />
          <rect
            x={20 + index * 21}
            y={64 - height * 0.6}
            width={7}
            height={height * 0.6}
            rx={2}
            fill={color(2)}
          />
        </g>
      ))}
      <path d="M8 64.5H112" stroke={LINE} />
    </>
  ),
  line: (
    <g fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 64.5H112" stroke={LINE} strokeWidth={1} />
      <path d="M10 48L30 36L50 42L70 22L90 28L110 10" stroke={color(1)} />
      <path d="M10 58L30 54L50 56L70 44L90 46L110 34" stroke={color(2)} />
    </g>
  ),
  area: (
    <>
      <path d="M10 50L35 34L60 40L85 18L110 24V64H10Z" fill={color(1)} opacity={0.3} />
      <path d="M10 50L35 34L60 40L85 18L110 24" fill="none" stroke={color(1)} strokeWidth={2} />
      <path d="M10 60L35 52L60 54L85 42L110 46V64H10Z" fill={color(2)} opacity={0.45} />
      <path d="M10 60L35 52L60 54L85 42L110 46" fill="none" stroke={color(2)} strokeWidth={2} />
      <path d="M8 64.5H112" stroke={LINE} />
    </>
  ),
  donut: (
    <g fill="none" strokeWidth={12} transform="rotate(-90 60 36)">
      {/* 138.2 around: each part, less the gap to the next one. */}
      <circle cx={60} cy={36} r={22} stroke={color(1)} strokeDasharray="60 78.2" />
      <circle
        cx={60}
        cy={36}
        r={22}
        stroke={color(2)}
        strokeDasharray="39 99.2"
        strokeDashoffset={-62}
      />
      <circle
        cx={60}
        cy={36}
        r={22}
        stroke={color(3)}
        strokeDasharray="33.2 105"
        strokeDashoffset={-103}
      />
    </g>
  ),
  heat: (
    <>
      {[
        [0.15, 0.3, 0.55, 0.3, 0.15],
        [0.3, 0.6, 1, 0.7, 0.3],
        [0.2, 0.45, 0.8, 0.5, 0.2],
        [0.1, 0.2, 0.4, 0.25, 0.15],
      ].map((line, row) =>
        line.map((opacity, column) => (
          <rect
            key={`${row}-${column}`}
            x={9 + column * 21}
            y={8 + row * 14.5}
            width={19}
            height={12.5}
            rx={2}
            fill={color(1)}
            opacity={opacity}
          />
        )),
      )}
    </>
  ),
  scatter: (
    <>
      <path d="M12.5 6V64.5H112" fill="none" stroke={LINE} />
      {[
        [22, 56],
        [30, 48],
        [38, 52],
        [46, 40],
        [54, 44],
        [62, 32],
        [72, 36],
        [80, 24],
        [90, 26],
        [100, 14],
      ].map(([x, y], index) => (
        <circle key={x} cx={x} cy={y} r={3.5} fill={color(index % 3 === 0 ? 2 : 1)} />
      ))}
    </>
  ),
  number: (
    <>
      <text x={60} y={42} textAnchor="middle" fontSize={28} fontWeight={600} fill="var(--color-fg)">
        128
      </text>
      <rect x={36} y={52} width={48} height={4} rx={2} fill={INK} opacity={0.45} />
    </>
  ),
  kpi: (
    <>
      <text x={12} y={30} fontSize={22} fontWeight={600} fill="var(--color-fg)">
        128
      </text>
      <text x={62} y={29} fontSize={11} fill={INK}>
        ▲ 12 %
      </text>
      <path
        d="M12 58L30 50L48 54L66 44L84 46L108 36"
        fill="none"
        stroke={color(1)}
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </>
  ),
  gauge: (
    <>
      <g fill="none" strokeWidth={11} strokeLinecap="round">
        <path d="M26 58A34 34 0 0 1 94 58" stroke={LINE} />
        <path d="M26 58A34 34 0 0 1 77 28.6" stroke={color(1)} />
      </g>
      <text x={60} y={58} textAnchor="middle" fontSize={14} fontWeight={600} fill="var(--color-fg)">
        66 %
      </text>
    </>
  ),
  full: (
    <>
      {[30, 22, 38, 16].map((height, index) => (
        <g key={index}>
          <rect x={14 + index * 25} y={8} width={16} height={54 - height} rx={2} fill={color(2)} />
          <rect x={14 + index * 25} y={64 - height} width={16} height={height} fill={color(1)} />
        </g>
      ))}
      <path d="M8 64.5H112" stroke={LINE} />
    </>
  ),
  treemap: (
    <>
      {[
        [8, 8, 50, 56, 0.9],
        [60, 8, 30, 32, 0.65],
        [92, 8, 20, 32, 0.5],
        [60, 42, 24, 22, 0.4],
        [86, 42, 26, 22, 0.28],
      ].map(([x, y, w, h, opacity]) => (
        <rect
          key={`${x} ${y}`}
          x={x}
          y={y}
          width={w}
          height={h}
          rx={2}
          fill={color(1)}
          opacity={opacity}
        />
      ))}
    </>
  ),
  funnel: (
    <>
      {[100, 72, 46, 26].map((width, index) => (
        <rect
          key={width}
          x={60 - width / 2}
          y={8 + index * 15}
          width={width}
          height={12}
          rx={2}
          fill={color(1)}
        />
      ))}
    </>
  ),
  waterfall: (
    <>
      {[
        [40, 24, 1],
        [22, 18, 1],
        [22, 12, 2],
        [16, 18, 1],
      ].map(([y, height, tone], index) => (
        <rect
          key={index}
          x={10 + index * 21}
          y={y}
          width={15}
          height={height}
          rx={2}
          fill={color(tone!)}
        />
      ))}
      <rect x={94} y={16} width={15} height={48} rx={2} fill={INK} />
      <path d="M8 64.5H112" stroke={LINE} />
    </>
  ),
};

/** A chart as it looks, with no data of anybody. */
export function ChartSample({ kind, className = "" }: { kind: WidgetKind; className?: string }) {
  return (
    <svg viewBox="0 0 120 72" aria-hidden className={className}>
      {SAMPLE[kind]}
    </svg>
  );
}

export function ChartGallery({
  current,
  missing,
  onPick,
}: {
  current?: WidgetKind;
  /** What the table lacks for one of them, if anything. */
  missing: (kind: WidgetKind) => string;
  onPick: (kind: WidgetKind) => void;
}) {
  return (
    <div
      role="group"
      aria-label={t("Tipo")}
      data-ui="chart-gallery"
      className="grid grid-cols-2 gap-2 sm:grid-cols-3"
    >
      {WIDGET_KINDS.map((kind) => {
        const lacks = missing(kind);
        return (
          <button
            key={kind}
            type="button"
            aria-label={t(KIND_LABEL[kind])}
            aria-pressed={current === undefined ? undefined : current === kind}
            disabled={Boolean(lacks)}
            onClick={() => onPick(kind)}
            className={`flex flex-col rounded-lg border p-2 text-left enabled:hover:border-accent enabled:hover:bg-elevated ${current === kind ? "border-accent bg-accent/10" : "border-line"}`}
          >
            <ChartSample
              kind={kind}
              className={`w-full rounded-md bg-inset ${lacks ? "opacity-30" : ""}`}
            />
            <span className={`mt-2 text-sm font-medium ${lacks ? "text-faint" : "text-fg"}`}>
              {t(KIND_LABEL[kind])}
            </span>
            <span className="text-xs text-faint">{lacks || t(KIND_USE[kind])}</span>
          </button>
        );
      })}
    </div>
  );
}
