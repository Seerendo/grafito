import { useEffect, useRef, useState, type RefObject } from "react";
import { intl, t } from "@/app/i18n";
import { readsOf, type Aggregate, type Widget, type WidgetKind } from "@/domain/vault/pivot";
import type { TableField } from "@/domain/vault/table";

/** What the drawings of a dashboard share. */

export function numbers(): (value: number | null) => string {
  const format = new Intl.NumberFormat(intl(), { maximumFractionDigits: 2 });
  return (value) => (value === null ? "" : format.format(value));
}

const HEIGHT = 220;

/** The room there is, or the usual height when the card was given none. */
export function useRoom(fill: boolean): [RefObject<HTMLDivElement | null>, number, number] {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height: HEIGHT });
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const room = entry!.contentRect;
      setSize({ width: room.width, height: fill ? Math.max(120, room.height) : HEIGHT });
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [fill]);
  return [box, size.width, size.height];
}

export const compactFor = (low: number, high: number) =>
  new Intl.NumberFormat(intl(), {
    notation: high >= 10_000 || low <= -10_000 ? "compact" : "standard",
  });

export const isNumeric = (field: TableField) => field.type === "number" || field.type === "formula";

/** The columns a widget uses, or null when one of them is no longer in the table. */
export function columnsOf(widget: Widget, fields: TableField[]) {
  const find = (id: string | null) => (id ? fields.find((field) => field.id === id) : null);
  const reads = readsOf(widget);
  const [row, column, value] = [find(reads.row), find(reads.column), find(reads.value)];
  if (row === undefined || column === undefined || value === undefined) return null;
  if (widget.aggregate !== "count" && !value) return null;
  if (widget.kind === "scatter" && !(row && isNumeric(row) && value)) return null;
  return { row, column, value };
}

const VALUE_NAME: Record<Aggregate, string> = {
  count: "Filas",
  sum: "Suma de {0}",
  avg: "Promedio de {0}",
  min: "Mínimo de {0}",
  max: "Máximo de {0}",
};

export function valueName(widget: Widget, fields: TableField[]): string {
  return t(VALUE_NAME[widget.aggregate], {
    0: fields.find((field) => field.id === widget.valueFieldId)?.name ?? "",
  });
}

export function titleOf(widget: Widget, fields: TableField[]): string {
  if (widget.title) return widget.title;
  const columns = columnsOf(widget, fields);
  if (widget.kind === "scatter" && columns)
    return [columns.value?.name, columns.row?.name].filter(Boolean).join(" · ");
  const by = [columns?.row?.name, columns?.column?.name].filter(Boolean).join(" × ");
  return by ? `${valueName(widget, fields)} · ${by}` : valueName(widget, fields);
}

/** The name of each chart. */
export const KIND_LABEL: Record<WidgetKind, string> = {
  pivot: "Tabla dinámica",
  bars: "Barras",
  columns: "Columnas",
  line: "Líneas",
  area: "Área",
  donut: "Anillo",
  heat: "Mapa de calor",
  scatter: "Dispersión",
  number: "Número",
  kpi: "Indicador",
  gauge: "Medidor",
  full: "Columnas al 100 %",
  treemap: "Mapa de áreas",
  funnel: "Embudo",
  waterfall: "Cascada",
};

/** A name in the room it has, some six pixels a letter. */
export const short = (text: string, room: number) => {
  const letters = Math.max(1, Math.floor(room / 6.2));
  return text.length > letters ? `${text.slice(0, letters - 1)}…` : text;
};
