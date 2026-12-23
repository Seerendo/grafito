/**
 * Dashboards of a table: each widget groups its rows by one column (and by a second one across,
 * as a pivot table does) and sums up a value. Relative imports permit direct Node tests.
 */

export const AGGREGATES = ["count", "sum", "avg", "min", "max"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

export const WIDGET_KINDS = [
  "pivot",
  "bars",
  "columns",
  "line",
  "area",
  "donut",
  "heat",
  "scatter",
  "number",
  "kpi",
  "gauge",
  "full",
  "treemap",
  "funnel",
  "waterfall",
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export const DATE_UNITS = ["day", "month", "quarter", "year"] as const;
export type DateUnit = (typeof DATE_UNITS)[number];

export type Widget = {
  id: string;
  title: string;
  kind: WidgetKind;
  /** The column that groups the rows; without it there is only the total. */
  rowFieldId: string | null;
  /** The second column, across. */
  columnFieldId: string | null;
  /** What is summed up; counting rows needs none. */
  valueFieldId: string | null;
  aggregate: Aggregate;
  /** How dates are grouped. */
  unit: DateUnit;
  /** Its size in the dashboard: columns of four, and steps of height. Null, the usual one. */
  wide: number | null;
  tall: number | null;
  /** What it should reach: a gauge needs it, an indicator may have it. */
  goal?: number | null;
};

export const MAX_WIDGETS = 24;
export const MAX_WIDE = 4;
export const MIN_TALL = 2;
export const MAX_TALL = 14;

/** The width of a widget that was given none: what goes across needs more. */
export const usualWide = (widget: Pick<Widget, "kind" | "columnFieldId">): number =>
  (widget.kind === "pivot" || widget.kind === "heat") && widget.columnFieldId ? 2 : 1;

/** Those that go over time: grouped by a date. */
export const overTime = (kind: WidgetKind) => kind === "line" || kind === "area" || kind === "kpi";
/** One figure of all the rows: they group nothing. */
export const isSingle = (kind: WidgetKind) => kind === "number" || kind === "gauge";
/** Those that have no second column. */
export const isPlain = (kind: WidgetKind) =>
  isSingle(kind) || ["donut", "kpi", "treemap", "funnel", "waterfall"].includes(kind);
/** Those made of parts of a whole: only what adds up can be one. */
export const isWhole = (kind: WidgetKind) =>
  ["donut", "full", "treemap", "waterfall"].includes(kind);
export const needsBoth = (kind: WidgetKind) => kind === "heat" || kind === "full";

/** The columns a widget reads: what was chosen for another kind of chart does not count. */
export function readsOf(widget: Widget) {
  return {
    row: isSingle(widget.kind) ? null : widget.rowFieldId,
    column: isPlain(widget.kind) ? null : widget.columnFieldId,
    value: widget.aggregate === "count" && widget.kind !== "scatter" ? null : widget.valueFieldId,
  };
}

const whole = (value: unknown, least: number, most: number): number | null =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(least, Math.min(most, Math.round(value)))
    : null;

const oneOf = <T extends string>(list: readonly T[], value: unknown, other: T): T =>
  (list as readonly unknown[]).includes(value) ? (value as T) : other;

export function cleanWidgets(value: unknown): Widget[] {
  if (!Array.isArray(value)) return [];
  const id = (item: unknown) =>
    typeof item === "string" && item.length > 0 && item.length <= 80 ? item : null;
  const seen = new Set<string>();
  return (value as (Partial<Widget> | null)[])
    .flatMap((raw) => {
      const own = id(raw?.id);
      if (!raw || !own || seen.has(own)) return [];
      seen.add(own);
      return [
        {
          id: own,
          title: typeof raw.title === "string" ? raw.title.trim().slice(0, 120) : "",
          kind: oneOf(WIDGET_KINDS, raw.kind, "pivot"),
          rowFieldId: id(raw.rowFieldId),
          columnFieldId: id(raw.columnFieldId),
          valueFieldId: id(raw.valueFieldId),
          aggregate: oneOf(AGGREGATES, raw.aggregate, "count"),
          unit: oneOf(DATE_UNITS, raw.unit, "month"),
          wide: whole(raw.wide, 1, MAX_WIDE),
          tall: whole(raw.tall, MIN_TALL, MAX_TALL),
          ...(typeof raw.goal === "number" && Number.isFinite(raw.goal) ? { goal: raw.goal } : {}),
        },
      ];
    })
    .slice(0, MAX_WIDGETS);
}

/** One of the values a cell is grouped under. The empty key is that of the empty cells. */
export type Group = { key: string; label: string; order: string | number };

/** Partial results that can be joined, so totals are of the rows and not of other averages. */
export type Tally = { rows: number; values: number; sum: number; min: number; max: number };

const empty = (): Tally => ({ rows: 0, values: 0, sum: 0, min: Infinity, max: -Infinity });

function count(tally: Tally, value: number | null): void {
  tally.rows += 1;
  if (value === null) return;
  tally.values += 1;
  tally.sum += value;
  if (value < tally.min) tally.min = value;
  if (value > tally.max) tally.max = value;
}

/** The number a tally gives; null when there is nothing to say (no values). */
export function resultOf(tally: Tally | undefined, aggregate: Aggregate): number | null {
  if (!tally) return null;
  if (aggregate === "count") return tally.rows;
  if (!tally.values) return null;
  // Tenths add up to 0.30000000000000004.
  const tidy = (value: number) => Number(value.toPrecision(12));
  if (aggregate === "sum") return tidy(tally.sum);
  if (aggregate === "avg") return tidy(tally.sum / tally.values);
  return aggregate === "min" ? tally.min : tally.max;
}

export type Pivot = {
  rows: Group[];
  columns: Group[];
  cell: (row: string, column: string) => Tally | undefined;
  rowTotal: (row: string) => Tally | undefined;
  columnTotal: (column: string) => Tally | undefined;
  total: Tally;
};

/** The key of the columns joined because they are too many. No cell can give it. */
export const OTHERS = "\u0000others";

/**
 * Group and sum up. A row with several values in the grouping column counts in each of them and
 * once in the totals. `most` keeps the columns with most rows and joins the rest in one.
 */
export function pivot<Row>(
  rows: readonly Row[],
  read: {
    row: (row: Row) => Group[];
    column?: (row: Row) => Group[];
    value: (row: Row) => number | null;
  },
  most = Infinity,
): Pivot {
  const total = empty();
  const down = new Map<string, Group>();
  const across = new Map<string, Group>();
  const cells = new Map<string, Map<string, Tally>>();
  const downTotals = new Map<string, Tally>();
  const acrossTotals = new Map<string, Tally>();
  const add = <Key>(map: Map<Key, Tally>, key: Key, value: number | null) => {
    let tally = map.get(key);
    if (!tally) map.set(key, (tally = empty()));
    count(tally, value);
  };

  const columnsOf = read.column ? rows.map(read.column) : null;
  if (columnsOf) {
    const size = new Map<string, number>();
    for (const groups of columnsOf)
      for (const group of groups) {
        if (!across.has(group.key)) across.set(group.key, group);
        size.set(group.key, (size.get(group.key) ?? 0) + 1);
      }
    if (across.size > most) {
      const kept = [...size].sort((a, b) => b[1] - a[1]).slice(0, most - 1);
      const names = new Set(kept.map(([key]) => key));
      for (const key of [...across.keys()]) if (!names.has(key)) across.delete(key);
      across.set(OTHERS, { key: OTHERS, label: "", order: "" });
    }
  }

  rows.forEach((row, index) => {
    const value = read.value(row);
    count(total, value);
    const mine = columnsOf
      ? [...new Set(columnsOf[index]!.map((group) => (across.has(group.key) ? group.key : OTHERS)))]
      : [];
    for (const key of mine) add(acrossTotals, key, value);
    for (const group of read.row(row)) {
      if (!down.has(group.key)) down.set(group.key, group);
      add(downTotals, group.key, value);
      if (!mine.length) continue;
      let line = cells.get(group.key);
      if (!line) cells.set(group.key, (line = new Map()));
      for (const key of mine) add(line, key, value);
    }
  });

  return {
    rows: [...down.values()].sort(inOrder),
    columns: [...across.values()].sort(inOrder),
    cell: (row, column) => cells.get(row)?.get(column),
    rowTotal: (row) => downTotals.get(row),
    columnTotal: (column) => acrossTotals.get(column),
    total,
  };
}

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

/** Numbers and texts in their order; what was joined and the empty ones, at the end. */
function inOrder(a: Group, b: Group): number {
  const rank = (group: Group) => (group.key === "" ? 2 : group.key === OTHERS ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a.order === "number" && typeof b.order === "number") return a.order - b.order;
  return collator.compare(String(a.order), String(b.order));
}

/** The part of a day (YYYY-MM-DD) it is grouped by: 2026, 2026-Q2, 2026-05 or the day itself. */
export function dateBucket(day: string, unit: DateUnit): string {
  if (unit === "year") return day.slice(0, 4);
  if (unit === "month") return day.slice(0, 7);
  if (unit === "quarter")
    return `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
  return day.slice(0, 10);
}

/** The bucket after this one. */
function nextBucket(bucket: string, unit: DateUnit): string {
  const year = Number(bucket.slice(0, 4));
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  if (unit === "year") return pad(year + 1, 4);
  if (unit === "quarter") {
    const quarter = Number(bucket.slice(6));
    return quarter === 4 ? `${pad(year + 1, 4)}-Q1` : `${pad(year, 4)}-Q${quarter + 1}`;
  }
  const month = Number(bucket.slice(5, 7));
  if (unit === "month")
    return month === 12 ? `${pad(year + 1, 4)}-01` : `${pad(year, 4)}-${pad(month + 1)}`;
  const date = new Date(`${bucket}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * Every bucket between the first and the last, for a line to be true to time. Past the limit
 * (a wrong year, days over decades) only those there are.
 */
export function filledBuckets(buckets: string[], unit: DateUnit, limit = 800): string[] {
  const known = [...new Set(buckets)].sort();
  const last = known.at(-1);
  if (!known[0] || !last) return known;
  const all = [known[0]];
  while (all.at(-1)! < last) {
    if (all.length >= limit) return known;
    all.push(nextBucket(all.at(-1)!, unit));
  }
  return all;
}

/** What each step of a waterfall goes from and to, one after another. */
export function steps(values: readonly number[]): { from: number; to: number }[] {
  let at = 0;
  return values.map((value) => {
    const from = at;
    at = Number((at + value).toPrecision(12));
    return { from, to: at };
  });
}

export type Box = { x: number; y: number; w: number; h: number };

/** A rectangle shared out by size, in pieces as square as they can be. From large to small. */
export function shareOut(sizes: readonly number[], area: Box): Box[] {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const made: Box[] = [];
  if (!total || area.w <= 0 || area.h <= 0) return sizes.map(() => ({ ...area, w: 0, h: 0 }));
  const scale = (area.w * area.h) / total;
  let left = { ...area };
  let at = 0;
  while (at < sizes.length) {
    const side = Math.min(left.w, left.h);
    // The worst shape of a line of pieces along the short side.
    const worst = (from: number, to: number) => {
      const line = sizes.slice(from, to).map((size) => size * scale);
      const sum = line.reduce((a, b) => a + b, 0);
      return Math.max(
        ...line.map((size) =>
          size
            ? Math.max((side * side * size) / (sum * sum), (sum * sum) / (side * side * size))
            : 0,
        ),
      );
    };
    let end = at + 1;
    while (end < sizes.length && worst(at, end + 1) <= worst(at, end)) end += 1;
    const sum = sizes.slice(at, end).reduce((a, b) => a + b, 0) * scale;
    const thick = side ? sum / side : 0;
    let along = 0;
    for (const size of sizes.slice(at, end)) {
      const long = thick ? (size * scale) / thick : 0;
      made.push(
        left.w >= left.h
          ? { x: left.x, y: left.y + along, w: thick, h: long }
          : { x: left.x + along, y: left.y, w: long, h: thick },
      );
      along += long;
    }
    left =
      left.w >= left.h
        ? { ...left, x: left.x + thick, w: left.w - thick }
        : { ...left, y: left.y + thick, h: left.h - thick };
    at = end;
  }
  return made;
}

/** Round numbers for an axis from low to high, with zero in it unless it is not wanted. */
export function axisTicks(low: number, high: number, wanted = 4, zero = true): number[] {
  const from = zero ? Math.min(0, low) : low;
  const to = zero ? Math.max(0, high) : high;
  if (from === to) return from ? axisTicks(from, from, wanted) : [0, 1];
  const rough = (to - from) / wanted;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((times) => times * power).find((size) => size >= rough)!;
  const ticks: number[] = [];
  for (let at = Math.floor(from / step); at <= Math.ceil(to / step); at += 1)
    ticks.push(Number((at * step).toPrecision(12)));
  return ticks;
}
