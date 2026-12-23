import type { Sql } from "@/lib/db";
import { placed } from "../../domain/vault/order.ts";
import {
  AGGREGATES,
  cleanWidgets,
  DATE_UNITS,
  isSingle,
  isWhole,
  MAX_WIDGETS,
  needsBoth,
  overTime,
  usualWide,
  WIDGET_KINDS,
  type Widget,
} from "../../domain/vault/pivot.ts";
import { proposedCharts } from "../../domain/vault/propose.ts";
import type { TableField } from "../../domain/vault/table.ts";
import { moveField, readFields, readLayout, saveLayout } from "../table.ts";
import { findColumn } from "./table-columns.ts";

/** The order of the columns and the charts of the dashboard of a table, as agents write them. */

type Refused = { ok: false; error: string; [key: string]: unknown };

const fold = (text: string) => text.trim().toLowerCase();

export type ChartInput = {
  chart?: string;
  title?: string;
  kind?: string;
  groupBy?: string;
  splitBy?: string;
  value?: string;
  calculate?: string;
  dates?: string;
  /** What a gauge or an indicator should reach. */
  goal?: unknown;
  width?: unknown;
  height?: unknown;
};

export const present = (widget: Widget, fields: TableField[], position: number) => {
  const name = (id: string | null) =>
    id ? (fields.find((field) => field.id === id)?.name ?? null) : null;
  return {
    id: widget.id,
    position,
    title: widget.title,
    kind: widget.kind,
    group_by: name(widget.rowFieldId),
    split_by: name(widget.columnFieldId),
    value: name(widget.valueFieldId),
    calculate: widget.aggregate,
    dates: widget.unit,
    ...(widget.goal ? { goal: widget.goal } : {}),
    width: widget.wide ?? usualWide(widget),
    height: widget.tall ?? "auto",
  };
};

/** By its id, its title or its place. */
function findChart(widgets: Widget[], ref: string): Widget | undefined {
  const key = fold(ref);
  return (
    widgets.find(
      (widget) => widget.id === ref.trim() || (widget.title && fold(widget.title) === key),
    ) ?? (/^\d+$/.test(key) ? widgets[Number(key) - 1] : undefined)
  );
}

const unknownChart = (ref: string, widgets: Widget[], fields: TableField[]): Refused => ({
  ok: false,
  error: `No existe el gráfico «${ref.trim()}».`,
  charts: widgets.map((widget, index) => present(widget, fields, index + 1)),
});

async function read(sql: Sql, ownerId: string, docId: string) {
  const layout = await readLayout(sql, ownerId, docId);
  const fields = await readFields(sql, ownerId, docId);
  return { layout, fields };
}

export async function listCharts(sql: Sql, ownerId: string, docId: string) {
  const { layout, fields } = await read(sql, ownerId, docId);
  return layout.widgets.map((widget, index) => present(widget, fields, index + 1));
}

/** Add a chart, or change what is given of the one named. */
export async function saveChart(sql: Sql, ownerId: string, docId: string, input: ChartInput) {
  const { layout, fields } = await read(sql, ownerId, docId);
  const { widgets } = layout;
  const before = input.chart?.trim() ? findChart(widgets, input.chart) : undefined;
  if (input.chart?.trim() && !before) return unknownChart(input.chart, widgets, fields);
  if (!before && widgets.length >= MAX_WIDGETS)
    return { ok: false as const, error: `Como mucho ${MAX_WIDGETS} gráficos por tabla.` };
  const made = chartFrom(before, input, fields);
  if ("error" in made) return { ok: false as const, error: made.error };
  const next = made.widget;
  const saved = await saveLayout(sql, ownerId, docId, {
    ...layout,
    widgets: cleanWidgets(
      before ? widgets.map((widget) => (widget === before ? next : widget)) : [...widgets, next],
    ),
  });
  const at = saved.layout.widgets.findIndex((widget) => widget.id === next.id);
  return { ok: true as const, chart: present(saved.layout.widgets[at]!, fields, at + 1) };
}

/**
 * The whole dashboard at once: the charts said or, without them, those its columns ask for.
 * They go after the ones there are, or instead of them.
 */
export async function saveDashboard(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { charts: unknown; replace: boolean },
) {
  const { layout, fields } = await read(sql, ownerId, docId);
  let given: unknown = input.charts;
  if (typeof given === "string" && given.trim())
    try {
      given = JSON.parse(given);
    } catch {
      return { ok: false as const, error: "charts no es JSON válido." };
    }
  let made: Widget[];
  if (given === undefined || given === null || given === "") {
    if (!fields.length) return { ok: false as const, error: "La tabla todavía no tiene columnas." };
    made = proposedCharts(fields, () => crypto.randomUUID());
  } else {
    if (!Array.isArray(given) || given.some((item) => !item || typeof item !== "object"))
      return { ok: false as const, error: "charts tiene que ser una lista de objetos." };
    made = [];
    for (const [index, raw] of (given as Record<string, unknown>[]).entries()) {
      const said = (key: string) =>
        raw[key] === undefined || raw[key] === null ? undefined : String(raw[key]);
      const chart = chartFrom(
        undefined,
        {
          title: said("title"),
          kind: said("kind"),
          groupBy: said("group_by"),
          splitBy: said("split_by"),
          value: said("value"),
          calculate: said("calculate"),
          dates: said("dates"),
          goal: raw.goal,
          width: raw.width,
          height: raw.height,
        },
        fields,
      );
      if ("error" in chart) return { ok: false as const, error: chart.error, chart: index + 1 };
      made.push(chart.widget);
    }
  }
  const widgets = input.replace ? made : [...layout.widgets, ...made];
  if (widgets.length > MAX_WIDGETS)
    return { ok: false as const, error: `Como mucho ${MAX_WIDGETS} gráficos por tabla.` };
  const saved = await saveLayout(sql, ownerId, docId, {
    ...layout,
    widgets: cleanWidgets(widgets),
  });
  return {
    ok: true as const,
    charts: saved.layout.widgets.map((widget, index) => present(widget, fields, index + 1)),
  };
}

/** A chart as it is written: what is not said stays as it was, or as it usually is. */
export function chartFrom(
  before: Widget | undefined,
  input: ChartInput,
  fields: TableField[],
): { widget: Widget } | { error: string } {
  const next: Widget = before
    ? { ...before }
    : {
        id: crypto.randomUUID(),
        title: "",
        kind: "bars",
        rowFieldId: null,
        columnFieldId: null,
        valueFieldId: null,
        aggregate: "count",
        unit: "month",
        wide: null,
        tall: null,
      };
  const choice = <T extends string>(
    value: string | undefined,
    list: readonly T[],
    what: string,
  ) => {
    if (!value?.trim()) return undefined;
    const found = list.find((item) => item === fold(value));
    if (!found) throw new Error(`${what}: ${list.join(", ")}.`);
    return found;
  };
  const column = (ref: string | undefined, now: string | null) => {
    if (!ref?.trim()) return now;
    if (["-", "ninguna", "none"].includes(fold(ref))) return null;
    const field = findColumn(fields, ref);
    if (!field)
      throw new Error(
        `No existe la columna «${ref.trim()}». Hay: ${fields.map((item) => item.name).join(", ")}.`,
      );
    return field.id;
  };
  try {
    next.kind = choice(input.kind, WIDGET_KINDS, "kind tiene que ser uno de") ?? next.kind;
    next.rowFieldId = column(input.groupBy, next.rowFieldId);
    next.columnFieldId = column(input.splitBy, next.columnFieldId);
    next.valueFieldId = column(input.value, next.valueFieldId);
    next.aggregate =
      choice(input.calculate, AGGREGATES, "calculate tiene que ser uno de") ??
      (!before && next.valueFieldId ? "sum" : next.aggregate);
    next.unit = choice(input.dates, DATE_UNITS, "dates tiene que ser uno de") ?? next.unit;
  } catch (error) {
    return { error: (error as Error).message };
  }
  if (input.title?.trim()) next.title = input.title.trim();
  const size = (value: unknown, now: number | null) =>
    value === undefined || value === null || value === "" ? now : Number(value) || null;
  next.wide = size(input.width, next.wide);
  next.tall = size(input.height, next.tall);
  if (input.goal !== undefined && input.goal !== null && input.goal !== "")
    next.goal = Number(input.goal) || null;
  const problem = chartProblem(next, fields);
  if (problem) return { error: problem };
  return { widget: next };
}

/** What a chart is missing to be drawn, in words. */
function chartProblem(widget: Widget, fields: TableField[]): string | null {
  const of = (id: string | null) => fields.find((field) => field.id === id);
  const row = of(widget.rowFieldId);
  if (!isSingle(widget.kind) && !row)
    return "Falta group_by: la columna por la que se agrupan las filas.";
  const numeric = (field: TableField | undefined) =>
    field?.type === "number" || field?.type === "formula";
  if (overTime(widget.kind) && row?.type !== "date" && row?.type !== "formula")
    return "Una línea, un área o un indicador se agrupan por una columna de fecha.";
  if (widget.kind === "scatter" && !(numeric(row) && widget.valueFieldId))
    return "Una dispersión necesita dos columnas de números: group_by (horizontal) y value (vertical).";
  if (needsBoth(widget.kind) && !of(widget.columnFieldId))
    return "Falta split_by: la segunda columna, que separa cada grupo en partes.";
  if (widget.kind === "gauge" && !((widget.goal ?? 0) > 0))
    return "Falta goal: la meta del medidor, un número mayor que cero.";
  if (isWhole(widget.kind) && widget.aggregate !== "count" && widget.aggregate !== "sum")
    return "Las partes de un total solo cuentan o suman: usa calculate = count o sum.";
  const value = of(widget.valueFieldId);
  if (widget.aggregate !== "count" && !numeric(value))
    return "Falta value: una columna de números. Para contar filas, usa calculate = count.";
  return null;
}

export async function moveChart(
  sql: Sql,
  ownerId: string,
  docId: string,
  chart: string,
  position: number,
) {
  const { layout, fields } = await read(sql, ownerId, docId);
  const { widgets } = layout;
  const found = findChart(widgets, chart);
  if (!found) return unknownChart(chart, widgets, fields);
  const from = widgets.indexOf(found);
  const to = Math.max(0, Math.min(widgets.length - 1, Math.round(position) - 1));
  const next = placed(widgets, found.id, { id: widgets[to]!.id, after: to > from });
  await saveLayout(sql, ownerId, docId, { ...layout, widgets: next });
  return {
    ok: true as const,
    charts: next.map((widget, index) => present(widget, fields, index + 1)),
  };
}

export async function removeChart(sql: Sql, ownerId: string, docId: string, chart: string) {
  const { layout, fields } = await read(sql, ownerId, docId);
  const { widgets } = layout;
  const found = findChart(widgets, chart);
  if (!found) return unknownChart(chart, widgets, fields);
  await saveLayout(sql, ownerId, docId, {
    ...layout,
    widgets: widgets.filter((widget) => widget !== found),
  });
  return { ok: true as const, chart: present(found, fields, widgets.indexOf(found) + 1) };
}

/** Move a column before or after another, or to a place counted from 1. */
export async function moveColumn(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: { column: string; before: string; after: string; position: unknown },
) {
  const fields = await readFields(sql, ownerId, docId);
  const names = () => ({ columns: fields.map((field) => field.name) });
  const field = findColumn(fields, input.column);
  if (!field)
    return {
      ok: false as const,
      error: `No existe la columna «${input.column.trim()}».`,
      ...names(),
    };
  const beside = input.before.trim() || input.after.trim();
  let place: { id: string; after: boolean };
  if (beside) {
    const other = findColumn(fields, beside);
    if (!other)
      return { ok: false as const, error: `No existe la columna «${beside}».`, ...names() };
    place = { id: other.id, after: !input.before.trim() };
  } else {
    const position = Math.round(Number(input.position));
    if (!Number.isFinite(position) || position < 1)
      return {
        ok: false as const,
        error: "Indica before, after o position (desde 1).",
        ...names(),
      };
    const to = Math.min(fields.length, position) - 1;
    place = { id: fields[to]!.id, after: to > fields.indexOf(field) };
  }
  const next = await moveField(sql, ownerId, docId, field.id, place);
  return { ok: true as const, columns: next.map((item) => item.name) };
}
