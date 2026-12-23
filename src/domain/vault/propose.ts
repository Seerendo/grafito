import type { AppItem, AppPage } from "./app.ts";
import { PLAIN_CANVAS, type Spot } from "./app-canvas.ts";
import { cleanWidgets, type Widget } from "./pivot.ts";
import type { TableField } from "./table.ts";

/**
 * What a table usually wants to have shown: the charts of its dashboard, and the page of an
 * application, worked out from the types of its columns. It is where one starts, to be changed.
 * Relative imports permit direct Node tests.
 */

const MAX_COLUMNS = 6;

/** At most these: the totals, how it goes over time, and what it is made of. */
export function proposedCharts(fields: readonly TableField[], newId: () => string): Widget[] {
  const chart = (parts: Partial<Widget>): Partial<Widget> => ({ id: newId(), ...parts });
  const numbers = fields.filter((field) => field.type === "number");
  const date = fields.find((field) => field.type === "date");
  const groups = fields.filter((field) => field.type === "select" || field.type === "user");
  const [value] = numbers;
  const measure: Partial<Widget> = value
    ? { valueFieldId: value.id, aggregate: "sum" }
    : { aggregate: "count" };
  const [first, second, third] = groups;
  return cleanWidgets([
    chart({ kind: "number", aggregate: "count" }),
    ...numbers
      .slice(0, 2)
      .map((field) => chart({ kind: "number", valueFieldId: field.id, aggregate: "sum" })),
    ...(date ? [chart({ kind: "line", rowFieldId: date.id, wide: 2, ...measure })] : []),
    ...(first ? [chart({ kind: "columns", rowFieldId: first.id, wide: 2, ...measure })] : []),
    ...(first ? [chart({ kind: "donut", rowFieldId: (second ?? first).id })] : []),
    ...(first && second
      ? [chart({ kind: "pivot", rowFieldId: first.id, columnFieldId: second.id, ...measure })]
      : []),
    ...(third ? [chart({ kind: "bars", rowFieldId: third.id, ...measure })] : []),
  ]);
}

/** A page for a table: what finds and filters its rows, its charts, and the rows themselves. */
export function proposedPage(
  table: { id: string; title: string; fields: readonly TableField[] },
  newId: () => string,
): AppPage {
  const { id: tableId, fields } = table;
  const items: AppItem[] = [];
  let y = 0;
  /** A line of components: each with its width, and all of them as tall. */
  const line = (h: number, parts: [w: number, make: (base: Base) => AppItem][]) => {
    let x = 0;
    for (const [w, make] of parts) {
      items.push(make({ id: newId(), wide: null, tall: null, spot: { x, y, w, h } }));
      x += w;
    }
    if (parts.length) y += h;
  };
  line(5, [
    [36, (base) => ({ ...base, type: "search", title: "" })],
    [12, (base) => ({ ...base, type: "reset", title: "" })],
  ]);
  const slicer =
    (field: TableField, look: "one" | "period") =>
    (base: Base): AppItem => ({
      ...base,
      type: "slicer",
      tableId,
      fieldId: field.id,
      title: "",
      look,
    });
  const date = fields.find((field) => field.type === "date");
  const choices = fields.filter((field) => field.type === "select").slice(0, date ? 1 : 2);
  line(10, [
    ...(date ? [[24, slicer(date, "period")] as [number, (base: Base) => AppItem]] : []),
    ...choices.map((field): [number, (base: Base) => AppItem] => [24, slicer(field, "one")]),
  ]);
  const charts = proposedCharts(fields, newId);
  const chart =
    (widget: Widget) =>
    (base: Base): AppItem => ({
      ...base,
      id: widget.id,
      type: "chart",
      tableId,
      widget: { ...widget, wide: null, tall: null },
    });
  const figures = charts.filter((widget) => widget.kind === "number");
  line(
    8,
    figures.map((widget) => [Math.floor(48 / figures.length), chart(widget)]),
  );
  const drawn = charts.filter((widget) => widget.kind !== "number");
  for (let at = 0; at < drawn.length; at += 2) {
    const pair = drawn.slice(at, at + 2);
    line(
      20,
      pair.map((widget) => [48 / pair.length, chart(widget)]),
    );
  }
  line(24, [
    [
      48,
      (base) => ({
        ...base,
        type: "list",
        tableId,
        title: "",
        fieldIds: fields.slice(0, MAX_COLUMNS).map((field) => field.id),
      }),
    ],
  ]);
  return { id: newId(), name: table.title.slice(0, 80), filters: [], items, canvas: PLAIN_CANVAS };
}
type Base = { id: string; wide: null; tall: null; spot: Spot };
