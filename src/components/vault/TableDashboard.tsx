import { Download, FileDown, Pencil, Plus, Table2, Wand2 } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import {
  AGGREGATES,
  axisTicks,
  DATE_UNITS,
  filledBuckets,
  isPlain,
  isSingle,
  isWhole,
  needsBoth,
  overTime,
  usualWide,
  MAX_WIDGETS,
  OTHERS,
  pivot,
  resultOf,
  type Aggregate,
  type DateUnit,
  type Group,
  type Pivot,
  type Widget,
  type WidgetKind,
} from "@/domain/vault/pivot";
import {
  isRefType,
  toCsv,
  type CellRef,
  type CellValue,
  type TableField,
  type TableRow,
  type VaultRef,
} from "@/domain/vault/table";
import { proposedCharts } from "@/domain/vault/propose";
import { uuid } from "@/lib/uuid";
import {
  Columns,
  Dots,
  Heat,
  Ring,
  type Dot,
  type OnTip,
  type Series,
  type TipLine,
} from "./WidgetCharts";
import {
  columnsOf,
  compactFor,
  isNumeric,
  KIND_LABEL,
  numbers,
  titleOf,
  useRoom,
  valueName,
} from "./widget-format";
import { bucketLabel, grouper, isDay } from "./row-groups";
import { Areas, Funnel, Gauge, Indicator, Waterfall } from "./WidgetFigures";
import { WidgetGrid } from "./WidgetGrid";
import { ChartGallery, ChartSample } from "./ChartGallery";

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
/** Points past these say no more, and each one is drawn. */
const MAX_DOTS = 2000;
/** Groups that are told apart wherever they fall. */
const DOT_SERIES = 3;

/** What makes a whole of its parts. */
const ADDS: readonly Aggregate[] = ["count", "sum"];

export function TableDashboard({
  widgets,
  fields,
  rows,
  filtered,
  read,
  editable,
  onPdf,
  onChange,
}: {
  widgets: Widget[];
  fields: TableField[];
  rows: TableRow[];
  filtered: boolean;
  read: Reader;
  editable: boolean;
  onPdf: () => void;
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
        {editable && widgets.length === 0 && fields.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange(proposedCharts(fields, uuid))}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
          >
            <Wand2 className="size-4" />
            {t("Proponer el panel")}
          </button>
        ) : null}
        {widgets.length ? (
          <button
            type="button"
            onClick={onPdf}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated"
          >
            <FileDown className="size-4" />
            {t("Exportar PDF")}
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
                "Resume las filas de la tabla: agrúpalas por una columna y cuenta, suma o promedia, en tablas dinámicas, gráficos o números.",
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

export function IconButton({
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

export function WidgetCard({
  widget,
  fields,
  rows,
  read,
  grip,
  fill = false,
  whole = false,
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
  /** On paper: nothing scrolls. */
  whole?: boolean;
  actions?: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const columns = useMemo(() => columnsOf(widget, fields), [widget, fields]);
  const dotted = widget.kind === "scatter";
  const single = isSingle(widget.kind);
  const chart = widget.kind !== "pivot" && !single && !dotted;
  const bare = !columns?.row || (needsBoth(widget.kind) && !columns.column);
  const kind = chart && (asTable || bare) ? "pivot" : widget.kind;
  const data = useMemo(() => {
    if (!columns) return null;
    const { row, column, value } = columns;
    const one = [{ key: "all", label: t("Total"), order: "" }];
    return pivot(
      rows,
      {
        row: row && !dotted ? grouper(row, widget.unit, read) : () => one,
        ...(column ? { column: grouper(column, widget.unit, read) } : {}),
        value: value
          ? (item: TableRow) => {
              const cell = read.cellOf(item, value);
              return typeof cell === "number" ? cell : null;
            }
          : () => null,
      },
      kind === "pivot" || kind === "heat" ? MAX_COLUMNS : dotted ? DOT_SERIES + 1 : SERIES,
    );
  }, [columns, rows, read, widget.unit, kind, dotted]);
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
        {chart && data && !whole ? (
          <IconButton
            label={t("Ver como tabla")}
            pressed={asTable}
            onClick={() => setAsTable((shown) => !shown)}
          >
            <Table2 className="size-3.5" />
          </IconButton>
        ) : null}
        {data && !single && !dotted && !whole ? (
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
        ) : kind === "gauge" ? (
          widget.goal && widget.goal > 0 ? (
            <Gauge
              value={resultOf(data.total, widget.aggregate)}
              goal={widget.goal}
              name={title}
              fill={fill}
            />
          ) : (
            <p className="py-6 text-center text-sm text-muted">{t("Falta la meta del medidor.")}</p>
          )
        ) : data.rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">{t("No hay filas que resumir.")}</p>
        ) : kind === "scatter" ? (
          <Scatter
            fill={fill}
            data={data}
            rows={rows}
            fields={fields}
            read={read}
            x={columns.row!}
            y={columns.value!}
            column={columns.column ?? null}
          />
        ) : kind === "kpi" ? (
          <Indicator data={data} widget={widget} />
        ) : kind === "heat" ? (
          <Heat
            fill={fill}
            whole={whole}
            data={data}
            aggregate={widget.aggregate}
            rowName={columns.row!.name}
            columnLabel={columnLabel}
            most={MAX_LINES}
          />
        ) : kind === "pivot" ? (
          <PivotTable
            whole={whole}
            data={data}
            aggregate={widget.aggregate}
            fill={fill}
            rowName={columns.row?.name ?? ""}
            valueName={valueName(widget, fields)}
          />
        ) : (
          <Chart
            kind={kind}
            whole={whole}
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
  whole,
  aggregate,
  rowName,
  valueName,
}: {
  data: Pivot;
  fill: boolean;
  whole: boolean;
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
    <div className={`overflow-auto ${fill ? "h-full" : whole ? "" : "max-h-96"}`}>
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

type Tip = { x: number; y: number; title: string; lines: TipLine[] };

const GREY = "var(--color-faint)";

/** A color for each group. An option keeps its own when a filter leaves others out. */
function colorsOf(field: TableField, groups: Group[]): (group: Group) => string {
  const fixed =
    field.type === "select" && (field.choices?.length ?? 0) <= SERIES ? field.choices! : null;
  const places = new Map(groups.map((group, index) => [group.key, index]));
  return ({ key }) => {
    const place = fixed ? fixed.indexOf(key) : (places.get(key) ?? -1);
    return key === OTHERS || key === "" || place < 0
      ? GREY
      : `var(--chart-${(place % SERIES) + 1})`;
  };
}

function seriesOf(data: Pivot, column: TableField | null, valueName: string): Series[] {
  if (!column) return [{ key: null, label: valueName, color: "var(--chart-1)" }];
  const color = colorsOf(column, data.columns);
  return data.columns.map((item) => ({
    key: item.key,
    label: columnLabel(item),
    color: color(item),
  }));
}

/** The parts of a ring: the largest, and the rest in one. */
function partsOf(data: Pivot, field: TableField, aggregate: Aggregate) {
  const all = data.rows
    .map((row) => ({ row, value: resultOf(data.rowTotal(row.key), aggregate) ?? 0 }))
    .sort((a, b) => b.value - a.value);
  const kept = all.length > SERIES ? all.slice(0, SERIES - 1) : all;
  const names = new Set(kept.map(({ row }) => row.key));
  const color = colorsOf(
    field,
    data.rows.filter((row) => names.has(row.key)),
  );
  const parts = kept.map(({ row, value }) => ({
    series: { key: row.key, label: row.label, color: color(row) },
    value,
  }));
  if (all.length > kept.length)
    parts.push({
      series: { key: OTHERS, label: t("Otros"), color: "var(--color-muted)" },
      value: all.slice(kept.length).reduce((sum, { value }) => sum + value, 0),
    });
  return parts;
}

function Legend({ series, flat }: { series: Series[]; flat: boolean }) {
  if (series.length < 2) return null;
  return (
    <ul className="mb-2 flex shrink-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
      {series.map((item) => (
        <li key={item.key} className="flex min-w-0 items-center gap-1.5">
          <span
            className={`shrink-0 rounded-sm ${flat ? "h-0.5 w-3" : "size-2.5"}`}
            style={{ background: item.color }}
          />
          <span className="max-w-40 truncate">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Each row as a point, by two of its numbers. */
function Scatter({
  fill,
  data,
  rows,
  fields,
  read,
  x,
  y,
  column,
}: {
  fill: boolean;
  data: Pivot;
  rows: TableRow[];
  fields: TableField[];
  read: Reader;
  x: TableField;
  y: TableField;
  column: TableField | null;
}) {
  const [tip, setTip] = useState<Tip | null>(null);
  const series = useMemo(() => seriesOf(data, column, y.name), [data, column, y.name]);
  const { dots, all } = useMemo(() => {
    const titled = fields.find((field) => field !== x && field !== y && field !== column);
    const nameOf = titled ? grouper(titled, "day", read) : null;
    const groupOf = column ? grouper(column, "month", read) : null;
    const known = new Map(series.map((item) => [item.key, item]));
    const found: { row: TableRow; x: number; y: number }[] = [];
    for (const row of rows) {
      const [across, up] = [read.cellOf(row, x), read.cellOf(row, y)];
      if (typeof across === "number" && typeof up === "number")
        found.push({ row, x: across, y: up });
    }
    const step = Math.max(1, found.length / MAX_DOTS);
    const drawn: Dot[] = [];
    for (let at = 0; at < found.length; at += step) {
      const one = found[Math.floor(at)]!;
      const group = groupOf?.(one.row)[0];
      const mine = group ? (known.get(group.key) ?? known.get(OTHERS)!) : series[0]!;
      const name = nameOf?.(one.row)[0]?.label ?? "";
      drawn.push({
        x: one.x,
        y: one.y,
        series: mine,
        name: group ? [name, group.label].filter(Boolean).join(" · ") : name,
      });
    }
    return { dots: drawn, all: found.length };
  }, [rows, fields, read, x, y, column, series]);
  if (!dots.length)
    return <p className="py-6 text-center text-sm text-muted">{t("No hay filas que resumir.")}</p>;
  return (
    <div className={fill ? "flex h-full flex-col" : undefined}>
      <Legend series={series} flat={false} />
      <Dots
        fill={fill}
        dots={dots}
        xName={x.name}
        yName={y.name}
        onTip={(at, title, lines) => setTip({ x: at.clientX, y: at.clientY, title, lines })}
        onLeave={() => setTip(null)}
      />
      {all > dots.length ? (
        <p className="pt-1 text-xs text-faint">
          {t("Se ven {0} de {1} puntos, repartidos por igual.", {
            0: String(dots.length),
            1: String(all),
          })}
        </p>
      ) : null}
      {tip ? <TipBox tip={tip} /> : null}
    </div>
  );
}

/** Bars or lines, with their legend and what each point says when it is pointed at. */
function Chart({
  kind,
  fill,
  whole,
  data,
  widget,
  row,
  column,
  valueName,
}: {
  fill: boolean;
  whole: boolean;
  kind: Exclude<WidgetKind, "pivot" | "number" | "gauge" | "kpi" | "heat" | "scatter">;
  data: Pivot;
  widget: Widget;
  row: TableField;
  column: TableField | null;
  valueName: string;
}) {
  const [tip, setTip] = useState<Tip | null>(null);
  const format = numbers();
  const series = useMemo(() => seriesOf(data, column, valueName), [column, data, valueName]);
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
  const onTip: OnTip = (at, title, lines) => setTip({ x: at.clientX, y: at.clientY, title, lines });
  const bars = useMemo(
    () => barsOf(data, series, row, widget.aggregate),
    [data, series, row, widget.aggregate],
  );
  const parts = useMemo(
    () => (isPlain(kind) ? partsInOrder(data, row, widget.aggregate) : []),
    [data, row, widget.aggregate, kind],
  );
  const figure = { parts, fill, whole, onTip, onLeave: () => setTip(null) };
  return (
    <div onPointerLeave={() => setTip(null)} className={fill ? "flex h-full flex-col" : undefined}>
      {isPlain(kind) ? null : <Legend series={series} flat={kind === "line"} />}
      {kind === "donut" ? (
        <Ring
          fill={fill}
          parts={partsOf(data, row, widget.aggregate)}
          name={titleOf(widget, [row])}
          onTip={onTip}
          onLeave={() => setTip(null)}
        />
      ) : kind === "funnel" ? (
        <Funnel {...figure} />
      ) : kind === "waterfall" ? (
        <Waterfall {...figure} />
      ) : kind === "treemap" ? (
        <Areas {...figure} />
      ) : kind === "full" && !bars.stacked && series.length > 1 ? (
        <p className="py-6 text-center text-sm text-muted">
          {t("Con números negativos no hay partes de un total: usa barras o columnas.")}
        </p>
      ) : kind === "columns" || kind === "full" ? (
        <Columns
          fill={fill}
          whole={whole}
          lines={kind === "full" ? sharesOf(bars.lines) : bars.lines}
          series={series}
          percent={kind === "full"}
          stacked={kind === "full" || bars.stacked}
          onTip={onTip}
          onLeave={() => setTip(null)}
        />
      ) : kind === "bars" ? (
        <Bars
          fill={fill}
          whole={whole}
          {...bars}
          series={series}
          onPoint={point}
          onLeave={() => setTip(null)}
        />
      ) : (
        <Lines
          fill={fill}
          area={kind === "area"}
          data={data}
          series={series}
          unit={widget.unit}
          zero={widget.aggregate === "count" || widget.aggregate === "sum"}
          valueOf={valueOf}
          onPoint={point}
        />
      )}
      {(kind === "bars" || kind === "columns" || kind === "full") && data.rows.length > MAX_BARS ? (
        <p className="pt-2 text-xs text-faint">
          {t("Se ven {0} de {1}; al exportar salen todos.", {
            0: String(MAX_BARS),
            1: String(data.rows.length),
          })}
        </p>
      ) : null}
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

const inOrder = (field: TableField) =>
  field.type !== "text" && field.type !== "identifier" && !isRefType(field.type);

/** Each group with its total: sizes and dates in their order, the rest from most to least. */
function partsInOrder(data: Pivot, field: TableField, aggregate: Aggregate) {
  const parts = data.rows.map((row) => ({
    row,
    total: resultOf(data.rowTotal(row.key), aggregate),
  }));
  return inOrder(field) ? parts : parts.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
}

/** Each value as its part of the hundred of its group, said with the value. */
function sharesOf(lines: ReturnType<typeof barsOf>["lines"]) {
  const format = numbers();
  return lines.map((line) => {
    const all = line.values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    const values = line.values.map((value) =>
      value === null || !all ? null : (value / all) * 100,
    );
    return {
      ...line,
      values,
      texts: values.map((value, at) =>
        value === null ? "" : `${Math.round(value)} % · ${format(line.values[at]!)}`,
      ),
    };
  });
}

/** What bars and columns draw: each group with its values, from most to least unless it has order. */
function barsOf(data: Pivot, series: Series[], row: TableField, aggregate: Aggregate) {
  // Sizes keep their order when they are named so; the rest go from most to least.
  const ordered = inOrder(row);
  const total = (group: Group) => resultOf(data.rowTotal(group.key), aggregate) ?? -Infinity;
  const all = ordered
    ? data.rows
    : [...data.rows].sort((a, b) => Number(!a.key) - Number(!b.key) || total(b) - total(a));
  const lines = all.slice(0, MAX_BARS).map((group) => ({
    row: group,
    total: resultOf(data.rowTotal(group.key), aggregate),
    values: series.map((item) =>
      resultOf(
        item.key === null ? data.rowTotal(group.key) : data.cell(group.key, item.key),
        aggregate,
      ),
    ),
  }));
  // Only what adds up is stacked, and parts under zero do not stack on the others.
  const stacked =
    (aggregate === "count" || aggregate === "sum") &&
    series.length > 1 &&
    lines.every((line) => line.values.every((value) => (value ?? 0) >= 0));
  return { lines, stacked };
}

/** One line per group: bars from a common zero, or a single stacked one when they add up. */
function Bars({
  fill,
  whole,
  lines,
  stacked,
  series,
  onPoint,
  onLeave,
}: ReturnType<typeof barsOf> & {
  fill: boolean;
  whole: boolean;
  series: Series[];
  onPoint: OnPoint;
  onLeave: () => void;
}) {
  const format = numbers();
  const { low, range } = useMemo(() => {
    const sizes = lines.flatMap((line) =>
      stacked
        ? [line.values.reduce<number>((sum, value) => sum + (value ?? 0), 0)]
        : line.values.map((value) => value ?? 0),
    );
    const from = sizes.reduce((least, value) => Math.min(least, value), 0);
    const to = sizes.reduce((most, value) => Math.max(most, value), 0);
    return { low: from, range: to - from || 1 };
  }, [lines, stacked]);
  const zero = (-low / range) * 100;
  return (
    <ul
      className={`space-y-0.5 overflow-y-auto ${fill ? "min-h-0 flex-1" : whole ? "" : "max-h-96"}`}
    >
      {lines.map(({ row, total, values }) => (
        <li
          key={row.key}
          tabIndex={0}
          aria-label={`${row.label}: ${format(total)}`}
          onPointerMove={(event) => onPoint(event, row.key, row.label)}
          onFocus={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onPoint({ clientX: box.left + box.width / 3, clientY: box.bottom }, row.key, row.label);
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
  );
}

const PAD = { top: 8, right: 12, bottom: 22, left: 52 };

/** A value over time: one place for each day, month… between the first and the last. */
function Lines({
  fill,
  area,
  data,
  series,
  unit,
  zero,
  valueOf,
  onPoint,
}: {
  fill: boolean;
  /** With a wash down to zero. */
  area: boolean;
  data: Pivot;
  series: Series[];
  unit: DateUnit;
  /** A time without rows counts as zero (adding up, counting) or leaves a gap. */
  zero: boolean;
  valueOf: ValueOf;
  onPoint: OnPoint;
}) {
  const [box, width, height] = useRoom(fill);
  const [at, setAt] = useState<number | null>(null);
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
  const compact = compactFor(low, high);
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
        {area
          ? lines.map((values, line) => (
              <path
                key={`wash:${series[line]!.key}`}
                d={washOf(values, x, y)}
                fill={series[line]!.color}
                fillOpacity={0.14}
              />
            ))
          : null}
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

/** What is under each stretch of a line, down to zero. */
function washOf(
  values: (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
): string {
  let path = "";
  values.forEach((value, index) => {
    if (value === null) return;
    if ((values[index - 1] ?? null) === null) path += `M${x(index).toFixed(1)} ${y(0).toFixed(1)}`;
    path += `L${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    if ((values[index + 1] ?? null) === null) path += `L${x(index).toFixed(1)} ${y(0).toFixed(1)}Z`;
  });
  return path;
}

export function WidgetEditor({
  start,
  isNew,
  picked = !isNew,
  table,
  fields,
  rows,
  read,
  onClose,
  onRemove,
  onSave,
}: {
  start: Widget;
  isNew: boolean;
  /** Which chart is already known: it starts with its columns. */
  picked?: boolean;
  /** Where to change the table, when there are several, given what is chosen until now. */
  table?: (draft: Widget, picked: boolean) => ReactNode;
  fields: TableField[];
  rows: TableRow[];
  read: Reader;
  onClose: () => void;
  onRemove: () => void;
  onSave: (widget: Widget) => void;
}) {
  const [draft, setDraft] = useState(start);
  /** Choosing which chart: first of all in a new one. */
  const [choosing, setChoosing] = useState(!picked);
  const [chosenOnce, setChosenOnce] = useState(picked);
  const change = (patch: Partial<Widget>) => setDraft((now) => ({ ...now, ...patch }));
  const numeric = fields.filter(isNumeric);
  const dotted = draft.kind === "scatter";
  const groups = dotted
    ? numeric
    : fields.filter(
        (field) =>
          !overTime(draft.kind) ||
          field.type === "date" ||
          (field.type === "formula" && rows.some((row) => isDay(read.cellOf(row, field)))),
      );
  const byDate =
    !dotted &&
    !isSingle(draft.kind) &&
    [draft.rowFieldId, draft.columnFieldId].some((id) =>
      ["date", "formula"].includes(fields.find((field) => field.id === id)?.type ?? ""),
    );
  const problem =
    overTime(draft.kind) && groups.length === 0
      ? draft.kind === "kpi"
        ? t("El indicador necesita una columna de fecha.")
        : t("Las líneas y las áreas necesitan una columna de fecha.")
      : dotted && numeric.length < 2
        ? t("La dispersión necesita dos columnas de números.")
        : !isSingle(draft.kind) && !groups.some((field) => field.id === draft.rowFieldId)
          ? dotted
            ? t("Elige la columna de números del eje horizontal.")
            : t("Elige por qué columna se agrupa.")
          : needsBoth(draft.kind) && !draft.columnFieldId
            ? draft.kind === "heat"
              ? t("Elige qué va en las columnas del mapa.")
              : t("Elige por qué se separa cada columna.")
            : draft.aggregate !== "count" &&
                !numeric.some((field) => field.id === draft.valueFieldId)
              ? t("Elige una columna de números, o cuenta las filas.")
              : draft.kind === "gauge" && !(draft.goal && draft.goal > 0)
                ? t("Escribe la meta: el medidor dice cuánto se lleva de ella.")
                : "";
  const dated = fields.some(
    (field) =>
      field.type === "date" ||
      (field.type === "formula" && rows.some((row) => isDay(read.cellOf(row, field)))),
  );
  const missing = (kind: WidgetKind) =>
    overTime(kind) && !dated
      ? t("Necesita una columna de fecha")
      : kind === "scatter" && numeric.length < 2
        ? t("Necesita dos columnas de números")
        : "";
  const choose = (kind: WidgetKind) => {
    const row = fields.find((field) => field.id === draft.rowFieldId);
    const date = fields.find((field) => field.type === "date");
    const patch: Partial<Widget> = { kind };
    if (overTime(kind) && row?.type !== "date" && date) patch.rowFieldId = date.id;
    if (isWhole(kind) && !ADDS.includes(draft.aggregate)) patch.aggregate = "sum";
    if (kind === "scatter") {
      const x = row && isNumeric(row) ? row : numeric[0];
      const y = numeric.find((field) => field.id === draft.valueFieldId && field !== x);
      patch.rowFieldId = x?.id ?? null;
      patch.valueFieldId = (y ?? numeric.find((field) => field !== x))?.id ?? null;
      patch.aggregate = "sum";
    }
    // A map crosses two columns: a second one is offered, to be changed.
    if (needsBoth(kind) && !draft.columnFieldId)
      patch.columnFieldId =
        fields.find((field) => field.type === "select" && field.id !== draft.rowFieldId)?.id ??
        fields.find((field) => !isNumeric(field) && field.id !== draft.rowFieldId)?.id ??
        null;
    change(patch);
    setChosenOnce(true);
    setChoosing(false);
  };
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
  if (choosing)
    return (
      <Modal title={t("Elige un gráfico")} wide onClose={onClose}>
        <p className="mb-3 text-sm text-muted">
          {t("Los dibujos son ejemplos: después eliges qué columnas de la tabla usa.")}
        </p>
        {table ? <div className="mb-3 max-w-sm text-sm">{table(draft, false)}</div> : null}
        <ChartGallery
          current={chosenOnce ? draft.kind : undefined}
          missing={missing}
          onPick={choose}
        />
      </Modal>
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
        {table?.(draft, true)}
        <div className="flex items-center gap-3 rounded-lg border border-line p-2">
          <ChartSample kind={draft.kind} className="h-12 shrink-0 rounded bg-inset" />
          <span className="min-w-0 flex-1 font-medium">{t(KIND_LABEL[draft.kind])}</span>
          <button
            type="button"
            onClick={() => setChoosing(true)}
            className="h-9 shrink-0 rounded-md px-3 text-accent hover:bg-elevated"
          >
            {t("Cambiar de gráfico")}
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {!isSingle(draft.kind) ? (
            <>
              <Choice
                label={dotted ? t("Eje horizontal") : t("Agrupar por")}
                value={draft.rowFieldId ?? ""}
                onChange={(id) => change({ rowFieldId: id || null })}
              >
                {list(groups, "—")}
              </Choice>
              {isPlain(draft.kind) ? null : (
                <Choice
                  label={
                    draft.kind === "pivot" || draft.kind === "heat"
                      ? t("Columnas")
                      : t("Separar por")
                  }
                  value={draft.columnFieldId ?? ""}
                  onChange={(id) => change({ columnFieldId: id || null })}
                >
                  {list(
                    fields.filter((field) => field.id !== draft.rowFieldId),
                    t("Ninguna"),
                  )}
                </Choice>
              )}
            </>
          ) : null}
          {dotted ? null : (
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
              {(isWhole(draft.kind) ? ADDS : AGGREGATES).map((aggregate) => (
                <option key={aggregate} value={aggregate}>
                  {t(AGGREGATE_LABEL[aggregate])}
                </option>
              ))}
            </Choice>
          )}
          {draft.aggregate !== "count" ? (
            <Choice
              label={dotted ? t("Eje vertical") : t("De la columna")}
              value={draft.valueFieldId ?? ""}
              onChange={(id) => change({ valueFieldId: id || null })}
            >
              {list(numeric, "—")}
            </Choice>
          ) : null}
          {byDate ? (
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
          {draft.kind === "gauge" || draft.kind === "kpi" ? (
            <label className="block">
              <span className="text-xs text-faint">
                {draft.kind === "kpi" ? t("Meta (opcional)") : t("Meta")}
              </span>
              <input
                type="number"
                step="any"
                defaultValue={draft.goal ?? ""}
                onChange={(event) => {
                  const goal = event.target.valueAsNumber;
                  change({ goal: Number.isFinite(goal) ? goal : null });
                }}
                className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none"
              />
            </label>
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

export function Choice({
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
