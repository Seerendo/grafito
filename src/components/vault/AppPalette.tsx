import { Table2, Wand2, X } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { MAX_TABLES } from "@/domain/vault/app";
import {
  CANVAS_COLORS,
  CANVAS_PATTERNS,
  type Canvas,
  type CanvasColor,
  type CanvasPattern,
} from "@/domain/vault/app-canvas";
import { followPointer } from "@/lib/follow-pointer";
import { CardForm } from "./AppEditors";
import { PARTS, type Part } from "./app-parts";
import { canvasLook } from "./canvas-look";
import { ChartSample } from "./ChartGallery";
import type { Target } from "./table-targets";

/** What a page can be made of, each thing drawn as it looks, and the tables it takes data from. */

const INK = "var(--color-muted)";
const LINE = "var(--color-line)";
const ACCENT = "var(--chart-1)";

const DRAWN: Record<Exclude<Part, "chart">, ReactNode> = {
  canvas: (
    <>
      <rect x={6} y={6} width={108} height={60} rx={4} fill={ACCENT} opacity={0.14} />
      <rect
        x={6}
        y={6}
        width={108}
        height={60}
        rx={4}
        fill="none"
        stroke={ACCENT}
        strokeDasharray="4 3"
      />
      <rect x={16} y={16} width={36} height={20} rx={3} fill={INK} opacity={0.5} />
      <rect x={60} y={24} width={42} height={32} rx={3} fill={INK} opacity={0.5} />
      <rect x={24} y={44} width={24} height={12} rx={3} fill={INK} opacity={0.5} />
    </>
  ),
  list: (
    <>
      <rect x={10} y={10} width={100} height={10} rx={2} fill={INK} opacity={0.5} />
      {[26, 38, 50].map((y) => (
        <g key={y}>
          <rect x={10} y={y} width={30} height={5} rx={2} fill={INK} opacity={0.35} />
          <rect x={48} y={y} width={26} height={5} rx={2} fill={INK} opacity={0.35} />
          <rect x={92} y={y} width={18} height={5} rx={2} fill={ACCENT} opacity={0.7} />
          <path d={`M10 ${y + 8.5}H110`} stroke={LINE} />
        </g>
      ))}
    </>
  ),
  filter: (
    <>
      <rect x={12} y={12} width={44} height={14} rx={7} fill={ACCENT} />
      <rect x={62} y={12} width={44} height={14} rx={7} fill="none" stroke={INK} />
      {[36, 50].map((y, index) => (
        <g key={y}>
          <rect
            x={14}
            y={y}
            width={8}
            height={8}
            rx={2}
            fill={index ? "none" : ACCENT}
            stroke={index ? INK : ACCENT}
          />
          <rect
            x={28}
            y={y + 2}
            width={index ? 34 : 46}
            height={4}
            rx={2}
            fill={INK}
            opacity={0.5}
          />
        </g>
      ))}
    </>
  ),
  slicer: (
    <>
      <rect x={10} y={10} width={44} height={4} rx={2} fill={INK} opacity={0.6} />
      {[
        [10, 22, 1],
        [44, 22, 0],
        [78, 22, 0],
        [10, 44, 0],
        [44, 44, 1],
      ].map(([x, y, on]) => (
        <rect
          key={`${x} ${y}`}
          x={x}
          y={y}
          width={30}
          height={16}
          rx={4}
          fill={on ? ACCENT : "none"}
          stroke={on ? ACCENT : INK}
        />
      ))}
    </>
  ),
  image: (
    <>
      <rect x={16} y={8} width={88} height={56} rx={4} fill="none" stroke={INK} />
      <circle cx={36} cy={24} r={6} fill={ACCENT} opacity={0.7} />
      <path d="M18 62L46 36L62 50L78 32L102 56V62Z" fill={INK} opacity={0.5} />
    </>
  ),
  shape: (
    <>
      <rect x={10} y={12} width={48} height={34} rx={4} fill={ACCENT} opacity={0.25} />
      <circle cx={86} cy={29} r={18} fill="var(--chart-2)" opacity={0.3} />
      <path d="M10 58H110" stroke={INK} strokeWidth={2} />
    </>
  ),
  text: (
    <>
      <text x={12} y={30} fontSize={22} fontWeight={600} fill="var(--color-fg)">
        Aa
      </text>
      {[40, 49, 58].map((y, index) => (
        <rect
          key={y}
          x={12}
          y={y}
          width={[96, 88, 56][index]}
          height={4}
          rx={2}
          fill={INK}
          opacity={0.45}
        />
      ))}
    </>
  ),
  cards: (
    <>
      {[10, 62].flatMap((x) =>
        [8, 40].map((y) => (
          <g key={`${x} ${y}`}>
            <rect x={x} y={y} width={46} height={26} rx={4} fill="none" stroke={INK} />
            <rect x={x + 6} y={y + 6} width={26} height={4} rx={2} fill={ACCENT} opacity={0.8} />
            <rect x={x + 6} y={y + 15} width={34} height={3} rx={1.5} fill={INK} opacity={0.5} />
          </g>
        )),
      )}
    </>
  ),
  search: (
    <>
      <rect x={8} y={24} width={104} height={24} rx={12} fill="none" stroke={ACCENT} />
      <circle cx={24} cy={35} r={5} fill="none" stroke={INK} strokeWidth={2} />
      <path d="M28 39L32 43" stroke={INK} strokeWidth={2} />
      <rect x={42} y={34} width={42} height={4} rx={2} fill={INK} opacity={0.5} />
    </>
  ),
  selector: (
    <>
      <rect x={14} y={10} width={92} height={20} rx={5} fill="none" stroke={ACCENT} />
      <rect x={22} y={18} width={40} height={4} rx={2} fill={INK} opacity={0.8} />
      <path d="M90 18L94 22L98 18" fill="none" stroke={ACCENT} strokeWidth={2} />
      <rect x={14} y={34} width={92} height={30} rx={4} fill={INK} opacity={0.12} />
      <rect x={18} y={37} width={84} height={10} rx={2} fill={ACCENT} opacity={0.35} />
      <rect x={22} y={54} width={34} height={4} rx={2} fill={INK} opacity={0.5} />
    </>
  ),
  period: (
    <>
      <rect x={30} y={8} width={60} height={34} rx={4} fill="none" stroke={INK} />
      <path d="M30 18H90" stroke={INK} />
      <rect x={52} y={24} width={16} height={10} rx={2} fill={ACCENT} />
      {[8, 44, 80].map((x) => (
        <rect
          key={x}
          x={x}
          y={50}
          width={32}
          height={14}
          rx={7}
          fill={x === 44 ? ACCENT : "none"}
          stroke={x === 44 ? ACCENT : INK}
        />
      ))}
    </>
  ),
  web: (
    <>
      <circle cx={60} cy={36} r={24} fill="none" stroke={ACCENT} strokeWidth={2} />
      <ellipse cx={60} cy={36} rx={10} ry={24} fill="none" stroke={INK} />
      <path d="M36 36H84M40 24H80M40 48H80" stroke={INK} />
    </>
  ),
  reset: (
    <>
      <path d="M36 14H84L66 36V56L54 62V36Z" fill={INK} opacity={0.35} />
      <path d="M76 44L92 60M92 44L76 60" stroke={ACCENT} strokeWidth={3} />
    </>
  ),
  link: (
    <>
      <rect x={16} y={24} width={88} height={24} rx={6} fill={ACCENT} opacity={0.2} />
      <rect x={16} y={24} width={88} height={24} rx={6} fill="none" stroke={ACCENT} />
      <rect x={28} y={34} width={42} height={4} rx={2} fill="var(--color-fg)" opacity={0.8} />
      <path d="M86 31L92 36L86 41" fill="none" stroke={ACCENT} strokeWidth={2} />
    </>
  ),
};

function Drawn({ part, className }: { part: Part; className?: string }) {
  return part === "chart" ? (
    <ChartSample kind="columns" className={className} />
  ) : (
    <svg viewBox="0 0 120 72" aria-hidden className={className}>
      {DRAWN[part]}
    </svg>
  );
}

export function AppPalette({
  blocked,
  hasCanvas,
  onAdd,
  onDrop,
}: {
  /** Why one cannot be added now, if so. */
  blocked: (part: Part) => string;
  hasCanvas: boolean;
  onAdd: (part: Part) => void;
  /** Let go somewhere; it says whether that was a place for it. */
  onDrop: (part: Part, at: { clientX: number; clientY: number }) => void;
}) {
  const [ghost, setGhost] = useState<{ part: Part; x: number; y: number } | null>(null);
  /** The click that comes after a drag is not another one. */
  const dragged = useRef(false);
  const grab = (event: ReactPointerEvent, part: Part) => {
    dragged.current = false;
    if (event.button !== 0 || event.pointerType === "touch" || part === "canvas" || !hasCanvas)
      return;
    const from = { x: event.clientX, y: event.clientY };
    let at = { clientX: from.x, clientY: from.y };
    followPointer(
      (now) => {
        at = { clientX: now.clientX, clientY: now.clientY };
        if (!dragged.current && Math.hypot(at.clientX - from.x, at.clientY - from.y) < 6) return;
        dragged.current = true;
        setGhost({ part, x: at.clientX, y: at.clientY });
      },
      (kept) => {
        setGhost(null);
        if (kept && dragged.current) onDrop(part, at);
      },
    );
  };
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
      {PARTS.map(({ part, name, use }) => {
        const why = blocked(part);
        return (
          <button
            key={part}
            type="button"
            aria-label={t(name)}
            title={why || t(use)}
            disabled={Boolean(why)}
            aria-pressed={part === "canvas" ? hasCanvas : undefined}
            onPointerDown={(event) => grab(event, part)}
            onClick={() => {
              if (!dragged.current) onAdd(part);
              dragged.current = false;
            }}
            className="flex min-w-0 items-center gap-2 rounded-lg border border-line p-1.5 text-left select-none enabled:hover:border-accent enabled:hover:bg-elevated disabled:opacity-50 aria-pressed:border-accent"
          >
            <Drawn part={part} className="h-10 w-16 shrink-0 rounded bg-inset" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-fg">{t(name)}</span>
              <span className="line-clamp-2 text-[11px] leading-tight text-faint">
                {why || t(use)}
              </span>
            </span>
          </button>
        );
      })}
      {ghost
        ? createPortal(
            <div
              aria-hidden
              style={{ left: ghost.x + 8, top: ghost.y + 8 }}
              className="pointer-events-none fixed z-50 w-32 rounded-lg border border-accent bg-surface p-1 opacity-90 shadow-xl"
            >
              <Drawn part={ghost.part} className="w-full rounded bg-inset" />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** The tables of the application, and the button to choose them. */
export function AppTables({
  chosen,
  titleOf,
  onChoose,
  onPropose,
}: {
  chosen: string[];
  titleOf: (id: string) => string;
  onChoose: () => void;
  /** Make a page for each table. */
  onPropose: () => void;
}) {
  return (
    <div role="group" aria-label={t("Tablas de la aplicación")} className="flex flex-wrap gap-1.5">
      <button
        type="button"
        onClick={onChoose}
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
      >
        <Table2 className="size-4" />
        {t("Elegir tablas")}
      </button>
      <button
        type="button"
        onClick={onPropose}
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
      >
        <Wand2 className="size-4" />
        {t("Crear páginas de tablas")}
      </button>
      {chosen.map((id) => (
        <span
          key={id}
          className="inline-flex h-9 max-w-56 items-center rounded-md bg-elevated px-2.5 text-sm text-muted"
        >
          <span className="truncate">{titleOf(id)}</span>
        </span>
      ))}
      {chosen.length ? null : (
        <span className="self-center text-sm text-muted">
          {t("Elige de qué tablas saldrán los datos: pueden ser varias.")}
        </span>
      )}
    </div>
  );
}

export function TablesEditor({
  start,
  used,
  known,
  titleOf,
  proposing = false,
  onClose,
  onSave,
}: {
  /** They are to make pages from, not to have at hand. */
  proposing?: boolean;
  start: string[];
  /** Those some page shows: they cannot be left out. */
  used: string[];
  known: Target[];
  titleOf: (id: string) => string;
  onClose: () => void;
  onSave: (tables: string[]) => void;
}) {
  const [chosen, setChosen] = useState(start);
  const [search, setSearch] = useState("");
  const full = chosen.length >= MAX_TABLES;
  const sought = search.trim().toLowerCase();
  const shown = known.filter((target) =>
    `${target.title} ${target.place}`.toLowerCase().includes(sought),
  );
  return (
    <CardForm
      title={proposing ? t("Crear páginas de tablas") : t("Tablas de la aplicación")}
      ready={!proposing || chosen.length > 0}
      onClose={onClose}
      onSave={() => onSave(chosen)}
    >
      <p className="text-muted">
        {proposing
          ? t(
              "Cada tabla que elijas tendrá su página, ya hecha con un buscador, selectores, gráficos y sus filas. Después la cambias como quieras.",
            )
          : t("Los gráficos, las listas y los filtros sacan sus datos de estas tablas.")}
      </p>
      {chosen.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {chosen.map((id) => (
            <li
              key={id}
              className="inline-flex h-8 max-w-full items-center gap-1 rounded-md bg-accent/15 pr-1 pl-2.5"
            >
              <span className="truncate">{titleOf(id)}</span>
              {used.includes(id) ? null : (
                <button
                  type="button"
                  aria-label={t("Quitar «{0}»", { 0: titleOf(id) })}
                  onClick={() => setChosen(chosen.filter((one) => one !== id))}
                  className="grid size-6 place-items-center rounded text-muted hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {known.length > 8 ? (
        <input
          type="search"
          aria-label={t("Buscar una tabla")}
          placeholder={t("Buscar una tabla")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-10 w-full rounded-md border border-line bg-inset px-2 outline-none placeholder:text-faint"
        />
      ) : null}
      <div className="max-h-72 overflow-y-auto rounded-md border border-line p-1">
        {shown.map((target) => {
          const on = chosen.includes(target.id);
          return (
            <label
              key={target.id}
              className="flex min-h-10 min-w-0 items-center gap-2.5 rounded px-2 hover:bg-elevated"
            >
              <input
                type="checkbox"
                checked={on}
                disabled={on ? used.includes(target.id) : full}
                onChange={() =>
                  setChosen(on ? chosen.filter((one) => one !== target.id) : [...chosen, target.id])
                }
                className="size-4 shrink-0 accent-[var(--color-accent)]"
              />
              <span className="min-w-0 flex-1 truncate">{target.title}</span>
              <span className="max-w-32 truncate text-xs text-faint">
                {used.includes(target.id) ? t("En uso") : target.place}
              </span>
            </label>
          );
        })}
        {shown.length ? null : (
          <p className="p-3 text-center text-muted">
            {known.length
              ? t("Ninguna tabla se llama así.")
              : t("No hay ninguna tabla de la que sacar datos: crea una primero.")}
          </p>
        )}
      </div>
      {full ? (
        <p className="text-xs text-faint">{t("Como mucho {0} tablas.", { 0: MAX_TABLES })}</p>
      ) : null}
    </CardForm>
  );
}

const COLOR_NAME: Record<CanvasColor, string> = {
  none: "Sin color",
  surface: "Gris",
  blue: "Azul",
  orange: "Naranja",
  green: "Verde azulado",
  yellow: "Amarillo",
  pink: "Rosa",
  violet: "Violeta",
  red: "Rojo",
};
const PATTERN_NAME: Record<CanvasPattern, string> = {
  none: "Liso",
  dots: "Puntos",
  squares: "Cuadrícula",
  lines: "Renglones",
  fade: "Degradado",
};

export function CanvasEditor({
  start,
  isNew,
  onClose,
  onSave,
  onRemove,
}: {
  start: Canvas;
  isNew: boolean;
  onClose: () => void;
  onSave: (canvas: Canvas) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(start);
  const swatch = (label: string, look: Canvas, on: boolean, press: () => void) => (
    <button
      key={label}
      type="button"
      aria-label={t(label)}
      aria-pressed={on}
      onClick={press}
      className={`rounded-md border p-1 text-xs ${on ? "border-accent text-fg" : "border-line text-muted hover:text-fg"}`}
    >
      <span
        aria-hidden
        className="block h-10 rounded border border-line bg-bg"
        style={canvasLook(look)}
      />
      <span className="mt-1 block truncate">{t(label)}</span>
    </button>
  );
  return (
    <CardForm
      title={t("Lienzo")}
      ready
      onClose={onClose}
      onSave={() => onSave(draft)}
      onRemove={isNew ? undefined : onRemove}
    >
      <p className="text-muted">
        {t(
          "Es el fondo de la página: sobre él los componentes se arrastran a donde quieras y se hacen del tamaño que quieras.",
        )}
      </p>
      <fieldset>
        <legend className="mb-1 text-xs text-faint">{t("Color del fondo")}</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {CANVAS_COLORS.map((color) =>
            swatch(COLOR_NAME[color], { ...draft, color }, draft.color === color, () =>
              setDraft({ ...draft, color }),
            ),
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-xs text-faint">{t("Dibujo del fondo")}</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {CANVAS_PATTERNS.map((pattern) =>
            swatch(PATTERN_NAME[pattern], { ...draft, pattern }, draft.pattern === pattern, () =>
              setDraft({ ...draft, pattern }),
            ),
          )}
        </div>
      </fieldset>
    </CardForm>
  );
}
