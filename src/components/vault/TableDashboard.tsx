import { Download, Pencil, Plus, Table2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { intl, t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import {
  AGGREGATES,
  axisTicks,
  DATE_UNITS,
  dateBucket,
  filledBuckets,
  usualWide,
  MAX_WIDGETS,
  OTHERS,
  pivot,
  resultOf,
  WIDGET_KINDS,
  type Aggregate,
  type DateUnit,
  type Group,
  type Pivot,
  type Widget,
  type WidgetKind,
} from "@/domain/vault/pivot";
import {
  cellRefs,
  chosenOptions,
  isRefType,
  isVaultRef,
  refKey,
  toCsv,
  type CellRef,
  type CellValue,
  type TableField,
  type TableRow,
  type VaultRef,
} from "@/domain/vault/table";
import { uuid } from "@/lib/uuid";
import { WidgetGrid } from "./WidgetGrid";

/**
 * The dashboard of a table: pivot tables, bars, lines and single numbers of its rows. It works
 * on the rows the table already has open, those its search and filters leave, so opening it asks
 * the server for nothing.
 */

/** How the table reads its cells: formulas, and what references say. */
export type Reader = {
  cellOf: (row: TableRow, field: TableField) => CellValue;
  refTextOf: (field: TableField) => (ref: CellRef) => string;
  labelOf: (ref: VaultRef) => string;
};

const KIND_LABEL: Record<WidgetKind, string> = {
  pivot: "Tabla dinámica",
  bars: "Barras",
  line: "Líneas",
  number: "Número",
};
const AGGREGATE_LABEL: Record<Aggregate, string> = {
  count: "Contar filas",
  sum: "Suma",
  avg: "Promedio",
  min: "Mínimo",
  max: "Máximo",
};
const UNIT_LABEL: Record<DateUnit, string> = {
  day: "Día",
  month: "Mes",
  quarter: "Trimestre",
  year: "Año",
};

/** Colors there are for series; what does not fit is joined. */
const SERIES = 8;
const MAX_COLUMNS = 40;
const MAX_LINES = 500;
const MAX_BARS = 100;

const isNumeric = (field: TableField) => field.type === "number" || field.type === "formula";
const isDay = (value: CellValue): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function bucketLabel(bucket: string, unit: DateUnit): string {
  if (unit === "year") return bucket;
  if (unit === "quarter") return `${t(`T${bucket.slice(6)}`)} ${bucket.slice(0, 4)}`;
  const date = new Date(`${unit === "month" ? `${bucket}-01` : bucket}T00:00:00`);
  return new Intl.DateTimeFormat(intl(), {
    ...(unit === "day" ? { day: "numeric" } : {}),
    month: "short",
    year: "numeric",
  }).format(date);
}

/** The groups a row falls in by a column; each group is made once, however many rows it has. */
function grouper(field: TableField, unit: DateUnit, read: Reader): (row: TableRow) => Group[] {
  const known = new Map<string, Group>();
  const group = (key: string, make: () => Omit<Group, "key">) => {
    let made = known.get(key);
    if (!made) known.set(key, (made = { key, ...make() }));
    return made;
  };
  const none = [{ key: "", label: t("(vacío)"), order: "" }];
  const choices = new Map((field.choices ?? []).map((choice, index) => [choice, index]));
  const text = read.refTextOf(field);
  const format = numbers();
  return (row) => {
    const value = read.cellOf(row, field);
    if (field.type === "checkbox" || typeof value === "boolean")
      return [
        value
          ? group("1", () => ({ label: t("Sí"), order: 0 }))
          : group("0", () => ({ label: t("No"), order: 1 })),
      ];
    if (value === null || value === undefined || value === "") return none;
    if (field.type === "select") {
      const chosen = chosenOptions(value);
      if (!chosen.length) return none;
      return chosen.map((choice) =>
        group(choice, () => ({ label: choice, order: choices.get(choice) ?? choices.size })),
      );
    }
    if (isRefType(field.type)) {
      const refs = cellRefs(value);
      if (!refs.length) return none;
      return refs.map((ref) =>
        group(refKey("", ref), () => ({ label: text(ref), order: text(ref) })),
      );
    }
    if (Array.isArray(value)) {
      const refs = (value as unknown[]).filter(isVaultRef);
      if (!refs.length) return none;
      return refs.map((ref) =>
        group(ref.id, () => ({ label: read.labelOf(ref), order: read.labelOf(ref) })),
      );
    }
    if (isDay(value) && (field.type === "date" || field.type === "formula")) {
      const bucket = dateBucket(value, unit);
      return [group(bucket, () => ({ label: bucketLabel(bucket, unit), order: bucket }))];
    }
    if (typeof value === "number")
      return [group(String(value), () => ({ label: format(value), order: value }))];
    const label = String(value).trim();
    return label ? [group(label.toLowerCase(), () => ({ label, order: label }))] : none;
  };
}

function numbers(): (value: number | null) => string {
  const format = new Intl.NumberFormat(intl(), { maximumFractionDigits: 2 });
  return (value) => (value === null ? "" : format.format(value));
}

/** The columns a widget uses, or null when one of them is no longer in the table. */
function columnsOf(widget: Widget, fields: TableField[]) {
  const find = (id: string | null) => (id ? fields.find((field) => field.id === id) : null);
  const row = widget.kind === "number" ? null : find(widget.rowFieldId);
  const column = widget.kind === "number" ? null : find(widget.columnFieldId);
  const value = widget.aggregate === "count" ? null : find(widget.valueFieldId);
  if (row === undefined || column === undefined || value === undefined) return null;
  if (widget.aggregate !== "count" && !value) return null;
  return { row, column, value };
}

const VALUE_NAME: Record<Aggregate, string> = {
  count: "Filas",
  sum: "Suma de {0}",
  avg: "Promedio de {0}",
  min: "Mínimo de {0}",
  max: "Máximo de {0}",
};

function valueName(widget: Widget, fields: TableField[]): string {
  return t(VALUE_NAME[widget.aggregate], {
    0: fields.find((field) => field.id === widget.valueFieldId)?.name ?? "",
  });
}

function titleOf(widget: Widget, fields: TableField[]): string {
  if (widget.title) return widget.title;
  const columns = columnsOf(widget, fields);
  const by = [columns?.row?.name, columns?.column?.name].filter(Boolean).join(" × ");
  return by ? `${valueName(widget, fields)} · ${by}` : valueName(widget, fields);
}

export function TableDashboard({
  widgets,
  fields,
  rows,
  filtered,
  read,
  editable,
  onChange,
}: {
  widgets: Widget[];
  fields: TableField[];
  rows: TableRow[];
  filtered: boolean;
  read: Reader;
  editable: boolean;
  onChange: (widgets: Widget[]) => void;
}) {
  const [editing, setEditing] = useState<Widget | null>(null);
  const isNew = editing ? !widgets.some((widget) => widget.id === editing.id) : false;
  const start = () => {
    const by =
      fields.find((field) => field.type === "select") ??
      fields.find((field) => !isNumeric(field)) ??
      null;
    const value = fields.find((field) => field.type === "number");
    setEditing({
      id: uuid(),
      title: "",
      kind: "pivot",
      rowFieldId: by?.id ?? null,
      columnFieldId: null,
      valueFieldId: value?.id ?? null,
      aggregate: value ? "sum" : "count",
      unit: "month",
      wide: null,
      tall: null,
    });
  };
  return (
    <div data-ui="table-dashboard" data-widget-scroll className="min-h-0 flex-1 overflow-auto p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
        {editable && widgets.length < MAX_WIDGETS && fields.length > 0 ? (
          <button
            type="button"
            onClick={start}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
          >
            <Plus className="size-4" />
            {t("Añadir resumen")}
          </button>
        ) : null}
        {filtered ? (
          <span>{t("Solo cuenta las filas que dejan la búsqueda y los filtros.")}</span>
        ) : null}
      </div>
      {widgets.length === 0 ? (
        <p className="mx-auto max-w-md py-16 text-center text-sm text-muted">
          {editable
            ? t(
                "Resume las filas de la tabla: agrúpalas por una columna y cuenta, suma o promedia, en tablas dinámicas, barras, líneas o números.",
              )
            : t("Esta tabla todavía no tiene resúmenes.")}
        </p>
      ) : null}
      <WidgetGrid
        items={widgets}
        editable={editable}
        nameOf={(widget) => titleOf(widget, fields)}
        wideOf={usualWide}
        onChange={onChange}
      >
        {(widget, { grip, fill }) => (
          <WidgetCard
            widget={widget}
            fields={fields}
            rows={rows}
            read={read}
            grip={grip}
            fill={fill}
            actions={
              editable ? (
                <IconButton label={t("Editar resumen")} onClick={() => setEditing(widget)}>
                  <Pencil className="size-3.5" />
                </IconButton>
              ) : null
            }
          />
        )}
      </WidgetGrid>
      {editing ? (
        <WidgetEditor
          start={editing}
          isNew={isNew}
          fields={fields}
          rows={rows}
          read={read}
          onClose={() => setEditing(null)}
          onRemove={() => {
            onChange(widgets.filter((widget) => widget.id !== editing.id));
            setEditing(null);
          }}
          onSave={(next) => {
            onChange(
              isNew
                ? [...widgets, next]
                : widgets.map((widget) => (widget.id === next.id ? next : widget)),
            );
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function IconButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={`grid size-7 shrink-0 place-items-center rounded hover:bg-elevated hover:text-fg ${pressed ? "text-accent" : "text-faint"}`}
    >
      {children}
    </button>
  );
}

function WidgetCard({
  widget,
  fields,
  rows,
  read,
  grip,
  fill = false,
  actions,
}: {
  widget: Widget;
  fields: TableField[];
  rows: TableRow[];
  read: Reader;
  /** What it is moved by. */
  grip?: ReactNode;
  /** It was given a height: what is inside takes it. */
  fill?: boolean;
  actions?: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const columns = useMemo(() => columnsOf(widget, fields), [widget, fields]);
  const chart = widget.kind === "bars" || widget.kind === "line";
  const kind = chart && (asTable || !columns?.row) ? "pivot" : widget.kind;
  const data = useMemo(() => {
    if (!columns) return null;
    const { row, column, value } = columns;
    const one = [{ key: "all", label: t("Total"), order: "" }];
    return pivot(
      rows,
      {
        row: row ? grouper(row, widget.unit, read) : () => one,
        ...(column ? { column: grouper(column, widget.unit, read) } : {}),
        value: value
          ? (item: TableRow) => {
              const cell = read.cellOf(item, value);
              return typeof cell === "number" ? cell : null;
            }
          : () => null,
      },
      kind === "pivot" ? MAX_COLUMNS : SERIES,
    );
  }, [columns, rows, read, widget.unit, kind]);
  const title = titleOf(widget, fields);
  const exportCsv = () => {
    if (!data) return;
    const { aggregate } = widget;
    const plain = (value: number | null) => (value === null ? "" : String(value));
    const lines = [
      [
        columns?.row?.name ?? "",
        ...data.columns.map(columnLabel),
        data.columns.length ? t("Total") : valueName(widget, fields),
      ],
      ...data.rows.map((row) => [
        row.label,
        ...data.columns.map((column) => plain(resultOf(data.cell(row.key, column.key), aggregate))),
        plain(resultOf(data.rowTotal(row.key), aggregate)),
      ]),
      [
        t("Total"),
        ...data.columns.map((column) => plain(resultOf(data.columnTotal(column.key), aggregate))),
        plain(resultOf(data.total, aggregate)),
      ],
    ];
    const url = URL.createObjectURL(new Blob([toCsv(lines)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section
      aria-label={title}
      className="flex h-full min-w-0 flex-col rounded-lg border border-line bg-surface"
    >
      <header className="flex shrink-0 items-center gap-0.5 px-3 pt-2">
        {grip}
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
          {title}
        </h3>
        {chart && data ? (
          <IconButton
            label={t("Ver como tabla")}
            pressed={asTable}
            onClick={() => setAsTable((shown) => !shown)}
          >
            <Table2 className="size-3.5" />
          </IconButton>
        ) : null}
        {data && widget.kind !== "number" ? (
          <IconButton label={t("Exportar CSV")} onClick={exportCsv}>
            <Download className="size-3.5" />
          </IconButton>
        ) : null}
        {actions}
      </header>
      <div className={`p-3 pt-2 ${fill ? "min-h-0 flex-1 overflow-auto" : ""}`}>
        {!data || !columns ? (
          <p className="py-6 text-center text-sm text-muted">
            {t("Una de sus columnas ya no está en la tabla.")}
          </p>
        ) : kind === "number" ? (
          <p className="text-3xl font-semibold tabular-nums">
            {numbers()(resultOf(data.total, widget.aggregate)) || "—"}
          </p>
        ) : data.rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">{t("No hay filas que resumir.")}</p>
        ) : kind === "pivot" ? (
          <PivotTable
            data={data}
            aggregate={widget.aggregate}
            fill={fill}
            rowName={columns.row?.name ?? ""}
            valueName={valueName(widget, fields)}
          />
        ) : (
          <Chart
            kind={kind}
            fill={fill}
            data={data}
            widget={widget}
            row={columns.row!}
            column={columns.column ?? null}
            valueName={valueName(widget, fields)}
          />
        )}
      </div>
    </section>
  );
}

const columnLabel = (column: Group) => (column.key === OTHERS ? t("Otros") : column.label);

function PivotTable({
  data,
  fill,
  aggregate,
  rowName,
  valueName,
}: {
  data: Pivot;
  fill: boolean;
  aggregate: Aggregate;
  rowName: string;
  valueName: string;
}) {
  /** By the results of a column ("" is the total), or by the names of the rows. */
  const [sort, setSort] = useState<{ column: string; dir: 1 | -1 } | null>(null);
  const format = numbers();
  const across = data.columns.length > 0;
  const lines = useMemo(() => {
    if (!sort) return data.rows;
    const of = (row: Group) =>
      resultOf(
        sort.column ? data.cell(row.key, sort.column.slice(1)) : data.rowTotal(row.key),
        aggregate,
      );
    return [...data.rows].sort((a, b) => {
      const [left, right] = [of(a), of(b)];
      if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
      return (left - right) * sort.dir;
    });
  }, [data, sort, aggregate]);
  const turn = (column: string) =>
    setSort((now) =>
      now?.column !== column ? { column, dir: -1 } : now.dir === -1 ? { column, dir: 1 } : null,
    );
  const heading = (column: string, label: string) => (
    <th
      key={column}
      aria-sort={
        sort?.column === column ? (sort.dir === 1 ? "ascending" : "descending") : undefined
      }
      className="sticky top-0 border-b border-line bg-surface p-0 text-right font-medium"
    >
      <button
        type="button"
        onClick={() => turn(column)}
        className="h-8 w-full max-w-40 truncate px-2 text-right hover:text-fg"
      >
        {label}
        {sort?.column === column ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
  const cell = "h-8 border-b border-line px-2 text-right tabular-nums";
  return (
    <div className={`overflow-auto ${fill ? "h-full" : "max-h-96"}`}>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th className="sticky top-0 left-0 z-10 border-b border-line bg-surface p-0 text-left font-medium">
              <button
                type="button"
                onClick={() => setSort(null)}
                className="h-8 max-w-48 truncate px-2 hover:text-fg"
              >
                {rowName}
              </button>
            </th>
            {/* Marked with a letter: the empty group's key is the empty text. */}
            {data.columns.map((column) => heading(`c${column.key}`, columnLabel(column)))}
            {heading("", across ? t("Total") : valueName)}
          </tr>
        </thead>
        <tbody>
          {lines.slice(0, MAX_LINES).map((row) => (
            <tr key={row.key}>
              <th
                title={row.label}
                className="sticky left-0 h-8 max-w-48 truncate border-b border-line bg-surface px-2 text-left font-normal"
              >
                {row.label}
              </th>
              {data.columns.map((column) => (
                <td key={column.key} className={cell}>
                  {format(resultOf(data.cell(row.key, column.key), aggregate))}
                </td>
              ))}
              <td className={`${cell} ${across ? "font-medium" : ""}`}>
                {format(resultOf(data.rowTotal(row.key), aggregate))}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <th className="sticky bottom-0 left-0 z-10 h-8 bg-surface px-2 text-left font-medium">
              {t("Total")}
            </th>
            {data.columns.map((column) => (
              <td key={column.key} className={`${cell} sticky bottom-0 border-b-0 bg-surface`}>
                {format(resultOf(data.columnTotal(column.key), aggregate))}
              </td>
            ))}
            <td className={`${cell} sticky bottom-0 border-b-0 bg-surface`}>
              {format(resultOf(data.total, aggregate))}
            </td>
          </tr>
        </tfoot>
      </table>
      {lines.length > MAX_LINES ? (
        <p className="pt-2 text-xs text-faint">
          {t("Se ven {0} de {1}; al exportar salen todos.", {
            0: String(MAX_LINES),
            1: String(lines.length),
          })}
        </p>
      ) : null}
    </div>
  );
}

type Series = { key: string | null; label: string; color: string };
type Tip = { x: number; y: number; title: string; lines: { series: Series; text: string }[] };

/** Bars or lines, with their legend and what each point says when it is pointed at. */
function Chart({
  kind,
  fill,
  data,
  widget,
  row,
  column,
  valueName,
}: {
  fill: boolean;
  kind: "bars" | "line";
  data: Pivot;
  widget: Widget;
  row: TableField;
  column: TableField | null;
  valueName: string;
}) {
  const [tip, setTip] = useState<Tip | null>(null);
  const format = numbers();
  const series = useMemo<Series[]>(() => {
    if (!column) return [{ key: null, label: valueName, color: "var(--chart-1)" }];
    // An option keeps its color when a filter leaves others out.
    const fixed =
      column.type === "select" && (column.choices?.length ?? 0) <= SERIES ? column.choices! : null;
    return data.columns.map((item, index) => {
      const place = fixed ? fixed.indexOf(item.key) : index;
      return {
        key: item.key,
        label: columnLabel(item),
        color:
          item.key === OTHERS || item.key === "" || place < 0
            ? "var(--color-faint)"
            : `var(--chart-${(place % SERIES) + 1})`,
      };
    });
  }, [column, data, valueName]);
  const valueOf = (key: string, item: Series) =>
    resultOf(item.key === null ? data.rowTotal(key) : data.cell(key, item.key), widget.aggregate);
  const point = (event: { clientX: number; clientY: number }, key: string, title: string) =>
    setTip({
      x: event.clientX,
      y: event.clientY,
      title,
      lines: series.flatMap((item) => {
        const value = valueOf(key, item);
        return value === null ? [] : [{ series: item, text: format(value) }];
      }),
    });
  return (
    <div onPointerLeave={() => setTip(null)} className={fill ? "flex h-full flex-col" : undefined}>
      {series.length > 1 ? (
        <ul className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {series.map((item) => (
            <li key={item.key} className="flex min-w-0 items-center gap-1.5">
              <span
                className={`shrink-0 rounded-sm ${kind === "line" ? "h-0.5 w-3" : "size-2.5"}`}
                style={{ background: item.color }}
              />
              <span className="max-w-40 truncate">{item.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {kind === "bars" ? (
        <Bars
          fill={fill}
          data={data}
          series={series}
          // Sizes keep their order when they are named so; the rest go from most to least.
          ordered={row.type !== "text" && row.type !== "identifier" && !isRefType(row.type)}
          stacked={widget.aggregate === "count" || widget.aggregate === "sum"}
          aggregate={widget.aggregate}
          valueOf={valueOf}
          onPoint={point}
          onLeave={() => setTip(null)}
        />
      ) : (
        <Lines
          fill={fill}
          data={data}
          series={series}
          unit={widget.unit}
          zero={widget.aggregate === "count" || widget.aggregate === "sum"}
          valueOf={valueOf}
          onPoint={point}
        />
      )}
      {tip ? <TipBox tip={tip} /> : null}
    </div>
  );
}

function TipBox({ tip }: { tip: Tip }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ opacity: 0 });
  useLayoutEffect(() => {
    const { offsetWidth: width, offsetHeight: height } = box.current!;
    const left = tip.x + 14 + width > window.innerWidth - 8 ? tip.x - width - 14 : tip.x + 14;
    const top = Math.min(tip.y + 14, window.innerHeight - height - 8);
    setPlace({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [tip]);
  // Outside a dialog, which it would make grow: fixed is inside whatever blurs its background.
  return createPortal(
    <div
      ref={box}
      role="status"
      className="pointer-events-none fixed z-50 max-w-72 rounded-md border border-line bg-elevated px-2.5 py-1.5 text-xs shadow-xl"
      style={place}
    >
      <p className="truncate text-muted">{tip.title}</p>
      {tip.lines.map(({ series, text }) => (
        <p key={series.key} className="flex items-center gap-1.5">
          <span className="h-0.5 w-3 shrink-0" style={{ background: series.color }} />
          <strong className="font-semibold tabular-nums">{text}</strong>
          <span className="truncate text-muted">{series.label}</span>
        </p>
      ))}
    </div>,
    document.body,
  );
}

type ValueOf = (key: string, series: Series) => number | null;
type OnPoint = (at: { clientX: number; clientY: number }, key: string, title: string) => void;

/** One line per group: bars from a common zero, or a single stacked one when they add up. */
function Bars({
  fill,
  data,
  series,
  ordered,
  stacked: adds,
  aggregate,
  valueOf,
  onPoint,
  onLeave,
}: {
  fill: boolean;
  data: Pivot;
  series: Series[];
  ordered: boolean;
  stacked: boolean;
  aggregate: Aggregate;
  valueOf: ValueOf;
  onPoint: OnPoint;
  onLeave: () => void;
}) {
  const format = numbers();
  const { lines, stacked, low, range } = useMemo(() => {
    const total = (row: Group) => resultOf(data.rowTotal(row.key), aggregate) ?? -Infinity;
    const all = ordered
      ? data.rows
      : [...data.rows].sort((a, b) => Number(!a.key) - Number(!b.key) || total(b) - total(a));
    const shown = all.slice(0, MAX_BARS).map((row) => ({
      row,
      total: resultOf(data.rowTotal(row.key), aggregate),
      values: series.map((item) => valueOf(row.key, item)),
    }));
    const cells = shown.flatMap((line) => line.values.map((value) => value ?? 0));
    // Parts under zero do not stack on the others.
    const together = adds && series.length > 1 && cells.every((value) => value >= 0);
    const sizes = together
      ? shown.map((line) => line.values.reduce<number>((sum, value) => sum + (value ?? 0), 0))
      : cells;
    const from = sizes.reduce((least, value) => Math.min(least, value), 0);
    const to = sizes.reduce((most, value) => Math.max(most, value), 0);
    return { lines: shown, stacked: together, low: from, range: to - from || 1 };
    // valueOf only reads data and the widget's aggregate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, series, ordered, adds, aggregate]);
  const zero = (-low / range) * 100;
  return (
    <>
      <ul className={`space-y-0.5 overflow-y-auto ${fill ? "min-h-0 flex-1" : "max-h-96"}`}>
        {lines.map(({ row, total, values }) => (
          <li
            key={row.key}
            tabIndex={0}
            aria-label={`${row.label}: ${format(total)}`}
            onPointerMove={(event) => onPoint(event, row.key, row.label)}
            onFocus={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onPoint(
                { clientX: box.left + box.width / 3, clientY: box.bottom },
                row.key,
                row.label,
              );
            }}
            onBlur={onLeave}
            className="flex min-h-7 items-center gap-2 rounded text-xs hover:bg-elevated/60"
          >
            <span className="w-[30%] shrink-0 truncate text-right text-muted">{row.label}</span>
            <span className="min-w-0 flex-1 py-1">
              {stacked ? (
                <span className="flex h-3.5 gap-0.5">
                  {values.map((value, index) =>
                    value ? (
                      <span
                        key={series[index]!.key}
                        className="min-w-0.5 last:rounded-r"
                        style={{
                          width: `${(value / range) * 100}%`,
                          background: series[index]!.color,
                        }}
                      />
                    ) : null,
                  )}
                </span>
              ) : (
                values.map((value, index) => (
                  <span
                    key={series[index]!.key}
                    className={`relative mb-0.5 block last:mb-0 ${series.length > 1 ? "h-2" : "h-3.5"}`}
                  >
                    {value === null ? null : (
                      <span
                        className={`absolute inset-y-0 min-w-px ${value < 0 ? "rounded-l" : "rounded-r"}`}
                        style={{
                          left: `${value < 0 ? zero + (value / range) * 100 : zero}%`,
                          width: `${(Math.abs(value) / range) * 100}%`,
                          background: series[index]!.color,
                        }}
                      />
                    )}
                  </span>
                ))
              )}
            </span>
            <span className="w-16 shrink-0 truncate tabular-nums">{format(total)}</span>
          </li>
        ))}
      </ul>
      {data.rows.length > MAX_BARS ? (
        <p className="pt-2 text-xs text-faint">
          {t("Se ven {0} de {1}; al exportar salen todos.", {
            0: String(MAX_BARS),
            1: String(data.rows.length),
          })}
        </p>
      ) : null}
    </>
  );
}

const HEIGHT = 220;
const PAD = { top: 8, right: 12, bottom: 22, left: 52 };

/** A value over time: one place for each day, month… between the first and the last. */
function Lines({
  fill,
  data,
  series,
  unit,
  zero,
  valueOf,
  onPoint,
}: {
  fill: boolean;
  data: Pivot;
  series: Series[];
  unit: DateUnit;
  /** A time without rows counts as zero (adding up, counting) or leaves a gap. */
  zero: boolean;
  valueOf: ValueOf;
  onPoint: OnPoint;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 360, height: HEIGHT });
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const room = entry!.contentRect;
      setSize({ width: room.width, height: fill ? Math.max(120, room.height) : HEIGHT });
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [fill]);
  const { buckets, lines, ticks } = useMemo(() => {
    const times = filledBuckets(data.rows.map((row) => row.key).filter(Boolean), unit);
    const drawn = series.map((item) =>
      times.map((bucket) => valueOf(bucket, item) ?? (zero ? 0 : null)),
    );
    const all = drawn.flat().filter((value) => value !== null);
    const least = all.reduce((a, b) => Math.min(a, b), 0);
    const most = all.reduce((a, b) => Math.max(a, b), 0);
    return { buckets: times, lines: drawn, ticks: axisTicks(least, most) };
    // valueOf only reads data and the widget's aggregate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, series, unit, zero]);
  const inner = Math.max(1, width - PAD.left - PAD.right);
  const x = (index: number) =>
    PAD.left + (buckets.length > 1 ? (index / (buckets.length - 1)) * inner : inner / 2);
  const low = ticks[0]!;
  const high = ticks.at(-1)!;
  const y = (value: number) =>
    PAD.top + (1 - (value - low) / (high - low)) * (height - PAD.top - PAD.bottom);
  const compact = new Intl.NumberFormat(intl(), {
    notation: high >= 10_000 || low <= -10_000 ? "compact" : "standard",
  });
  const every = Math.max(1, Math.ceil(buckets.length / Math.max(1, Math.floor(inner / 80))));
  const show = (index: number, event: { clientX: number; clientY: number }) => {
    const bucket = buckets[index];
    if (!bucket) return;
    setAt(index);
    onPoint(event, bucket, bucketLabel(bucket, unit));
  };
  const track = (event: ReactPointerEvent<SVGSVGElement>) => {
    const from = event.currentTarget.getBoundingClientRect().left + PAD.left;
    const index = Math.round(((event.clientX - from) / inner) * (buckets.length - 1));
    show(Math.max(0, Math.min(buckets.length - 1, index)), event);
  };
  if (buckets.length === 0)
    return <p className="py-6 text-center text-sm text-muted">{t("No hay filas que resumir.")}</p>;
  return (
    <div ref={box} className={`min-w-0 ${fill ? "min-h-0 flex-1" : ""}`}>
      <svg
        role="img"
        aria-label={`${series.map((item) => item.label).join(", ")}: ${bucketLabel(buckets[0]!, unit)} – ${bucketLabel(buckets.at(-1)!, unit)}`}
        tabIndex={0}
        width={width}
        height={height}
        className="block text-[11px]"
        onPointerMove={track}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(event) => {
          const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!by) return;
          event.preventDefault();
          const index = Math.max(0, Math.min(buckets.length - 1, at === null ? 0 : at + by));
          const from = event.currentTarget.getBoundingClientRect();
          show(index, { clientX: from.left + x(index), clientY: from.top + height / 3 });
        }}
      >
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
        {buckets.map((bucket, index) =>
          index % every === 0 ? (
            <text
              key={bucket}
              x={x(index)}
              y={height - 6}
              textAnchor={index === 0 && buckets.length > 1 ? "start" : "middle"}
              fill="var(--color-faint)"
            >
              {bucketLabel(bucket, unit)}
            </text>
          ) : null,
        )}
        {at !== null ? (
          <line
            x1={x(at)}
            x2={x(at)}
            y1={PAD.top}
            y2={height - PAD.bottom}
            stroke="var(--color-faint)"
          />
        ) : null}
        {lines.map((values, line) => (
          <path
            key={series[line]!.key}
            d={pathOf(values, x, y)}
            fill="none"
            stroke={series[line]!.color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {lines.map((values, line) =>
          values.map((value, index) =>
            value !== null &&
            (index === at ||
              // Alone between gaps there is no line to see it by.
              ((values[index - 1] ?? null) === null && (values[index + 1] ?? null) === null)) ? (
              <circle
                key={`${series[line]!.key}:${index}`}
                cx={x(index)}
                cy={y(value)}
                r={4}
                fill={series[line]!.color}
                stroke="var(--color-surface)"
                strokeWidth={2}
              />
            ) : null,
          ),
        )}
      </svg>
    </div>
  );
}

function pathOf(
  values: (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = "";
  values.forEach((value, index) => {
    if (value === null) return;
    const start = (values[index - 1] ?? null) === null;
    path += `${start ? "M" : "L"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
  });
  return path;
}

function WidgetEditor({
  start,
  isNew,
  fields,
  rows,
  read,
  onClose,
  onRemove,
  onSave,
}: {
  start: Widget;
  isNew: boolean;
  fields: TableField[];
  rows: TableRow[];
  read: Reader;
  onClose: () => void;
  onRemove: () => void;
  onSave: (widget: Widget) => void;
}) {
  const [draft, setDraft] = useState(start);
  const change = (patch: Partial<Widget>) => setDraft((now) => ({ ...now, ...patch }));
  const numeric = fields.filter(isNumeric);
  // A line goes over time.
  const groups = fields.filter(
    (field) =>
      draft.kind !== "line" ||
      field.type === "date" ||
      (field.type === "formula" && rows.some((row) => isDay(read.cellOf(row, field)))),
  );
  const byDate = [draft.rowFieldId, draft.columnFieldId].some((id) =>
    ["date", "formula"].includes(fields.find((field) => field.id === id)?.type ?? ""),
  );
  const problem =
    draft.kind === "line" && groups.length === 0
      ? t("Las líneas necesitan una columna de fecha.")
      : draft.kind !== "number" && !groups.some((field) => field.id === draft.rowFieldId)
        ? t("Elige por qué columna se agrupa.")
        : draft.aggregate !== "count" && !numeric.some((field) => field.id === draft.valueFieldId)
          ? t("Elige una columna de números, o cuenta las filas.")
          : "";
  const list = (options: TableField[], none?: string) => (
    <>
      {none !== undefined ? <option value="">{none}</option> : null}
      {options.map((field) => (
        <option key={field.id} value={field.id}>
          {field.name}
        </option>
      ))}
    </>
  );
  return (
    <Modal title={isNew ? t("Añadir resumen") : t("Editar resumen")} onClose={onClose}>
      <form
        className="space-y-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!problem) onSave({ ...draft, title: draft.title.trim() });
        }}
      >
        <div role="group" aria-label={t("Tipo")} className="flex flex-wrap gap-1">
          {WIDGET_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={draft.kind === kind}
              onClick={() => {
                const date = fields.find((field) => field.type === "date");
                const dated =
                  fields.find((field) => field.id === draft.rowFieldId)?.type === "date";
                change({
                  kind,
                  ...(kind === "line" && !dated && date ? { rowFieldId: date.id } : {}),
                });
              }}
              className={`h-9 rounded-md border px-3 ${draft.kind === kind ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:text-fg"}`}
            >
              {t(KIND_LABEL[kind])}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {draft.kind !== "number" ? (
            <>
              <Choice
                label={t("Agrupar por")}
                value={draft.rowFieldId ?? ""}
                onChange={(id) => change({ rowFieldId: id || null })}
              >
                {list(groups, "—")}
              </Choice>
              <Choice
                label={draft.kind === "pivot" ? t("Columnas") : t("Separar por")}
                value={draft.columnFieldId ?? ""}
                onChange={(id) => change({ columnFieldId: id || null })}
              >
                {list(
                  fields.filter((field) => field.id !== draft.rowFieldId),
                  t("Ninguna"),
                )}
              </Choice>
            </>
          ) : null}
          <Choice
            label={t("Calcular")}
            value={draft.aggregate}
            onChange={(aggregate) =>
              change({
                aggregate: aggregate as Aggregate,
                ...(draft.valueFieldId ? {} : { valueFieldId: numeric[0]?.id ?? null }),
              })
            }
          >
            {AGGREGATES.map((aggregate) => (
              <option key={aggregate} value={aggregate}>
                {t(AGGREGATE_LABEL[aggregate])}
              </option>
            ))}
          </Choice>
          {draft.aggregate !== "count" ? (
            <Choice
              label={t("De la columna")}
              value={draft.valueFieldId ?? ""}
              onChange={(id) => change({ valueFieldId: id || null })}
            >
              {list(numeric, "—")}
            </Choice>
          ) : null}
          {byDate && draft.kind !== "number" ? (
            <Choice
              label={t("Fechas por")}
              value={draft.unit}
              onChange={(unit) => change({ unit: unit as DateUnit })}
            >
              {DATE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {t(UNIT_LABEL[unit])}
                </option>
              ))}
            </Choice>
          ) : null}
          <label className="block">
            <span className="text-xs text-faint">{t("Título")}</span>
            <input
              value={draft.title}
              maxLength={120}
              placeholder={titleOf({ ...draft, title: "" }, fields)}
              onChange={(event) => change({ title: event.target.value })}
              className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none placeholder:text-faint"
            />
          </label>
        </div>
        {problem ? (
          <p className="text-sm text-muted">{problem}</p>
        ) : (
          <WidgetCard widget={draft} fields={fields} rows={rows} read={read} />
        )}
        <div className="flex justify-end gap-2">
          {isNew ? null : (
            <button
              type="button"
              onClick={onRemove}
              className="mr-auto h-11 rounded-md px-3 text-sm text-danger hover:bg-elevated"
            >
              {t("Quitar")}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={Boolean(problem)}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Choice({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-xs text-faint">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none"
      >
        {children}
      </select>
    </label>
  );
}
