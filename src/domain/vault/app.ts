/**
 * Applications are .aplicacion vault files: pages of charts, lists, text and buttons on the rows
 * of tables, to be gone through and filtered rather than edited. They hold no data of their own,
 * only which tables and columns they show. The design is stored with the layouts of tables
 * (data_meta), so copying, moving and deleting take it along. Relative imports permit direct
 * Node tests.
 */

import { cleanCanvas, cleanSpot, freeSpot, inLines, type Canvas, type Spot } from "./app-canvas.ts";
import { blocksFromText, cleanBlocks, plainText, TEXT_COLORS, type TextBlock } from "./app-text.ts";
import {
  cleanWidgets,
  MAX_TALL,
  MAX_WIDE,
  MIN_TALL,
  readsOf,
  usualWide,
  type Group,
  type Widget,
} from "./pivot.ts";
import type { CellValue, TableField, TableRow } from "./table.ts";

export const APP_MIME = "application/vnd.grafito.app+json";
export const APP_EXTENSION = ".aplicacion";

export function isAppName(name: string): boolean {
  return /\.aplicacion$/i.test(name);
}

/** File content only identifies an application; its design is stored separately. */
export function emptyAppFile(): string {
  return JSON.stringify({ type: "grafito-app", version: 1 });
}

export const MAX_PAGES = 20;
export const MAX_ITEMS = 24;
export const MAX_FILTERS = 8;
export const MAX_LIST_COLUMNS = 20;
/** Different tables of one application: each one is read whole. */
export const MAX_TABLES = 12;

/** `spot` is its place on the canvas of the page; without one, the cards follow each other. */
type Sized = { id: string; wide: number | null; tall: number | null; spot?: Spot | null };
export type AppItem = Sized &
  (
    | { type: "chart"; tableId: string; widget: Widget }
    | { type: "list"; tableId: string; title: string; fieldIds: string[]; look?: ListLook }
    | { type: "text"; blocks: TextBlock[] }
    | { type: "link"; title: string; pageId: string }
    /** A filter of the page put among its components, with its values in sight. */
    | { type: "slicer"; tableId: string; fieldId: string; title: string; look: SlicerLook }
    /** `src` is the picture itself, so whoever sees the application needs no other file. */
    | { type: "image"; src: string; alt: string; fit: "contain" | "cover" }
    | { type: "shape"; shape: Shape; color: number; text: string }
    /** Leaves the rows that say something, in any of the columns its page shows. */
    | { type: "search"; title: string }
    /** Opens an address outside the application. */
    | { type: "web"; title: string; url: string }
    /** Takes away everything the page is filtered by. */
    | { type: "reset"; title: string }
  );
/** «one» and «tabs» take one value at a time; «period» is for dates. */
export const SLICER_LOOKS = ["list", "buttons", "menu", "one", "tabs", "period"] as const;
export type SlicerLook = (typeof SLICER_LOOKS)[number];
/** Without one it is a table. */
export const LIST_LOOKS = ["table", "cards"] as const;
export type ListLook = (typeof LIST_LOOKS)[number];
export const SHAPES = ["box", "circle", "line"] as const;
export type Shape = (typeof SHAPES)[number];
/** Letters of a picture, as it is kept (three for each two bytes and a half). */
export const MAX_IMAGE = 260_000;
export const MAX_IMAGES = 8;
const PICTURE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
export const isPicture = (src: string) => src.length <= MAX_IMAGE && PICTURE.test(src);
export type AppFilter = { id: string; tableId: string; fieldId: string };
export type AppPage = {
  id: string;
  name: string;
  filters: AppFilter[];
  items: AppItem[];
  /** What its components are put on; null while they go one after another. */
  canvas?: Canvas | null;
};
/**
 * `rev` goes up with each change, so nobody saves over what they have not seen. `tables` are
 * those chosen for it, used yet or not; as objects, so that a copy renames them like the rest.
 */
export type AppDesign = { rev: number; pages: AppPage[]; tables: AppSource[] };

/** `ownerId` says whose the table is when it is not of the vault the application is in. */
export type AppSource = { tableId: string; ownerId?: string };

/** An address that can be opened from a button: of the web, or of a mail. */
export function webAddress(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim().slice(0, 2000) : "";
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const idOf = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= 80 ? value : null;
const textOf = (value: unknown, most: number): string =>
  typeof value === "string" ? value.replaceAll("\u0000", "").slice(0, most) : "";
const step = (value: unknown, least: number, most: number): number | null =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(least, Math.min(most, Math.round(value)))
    : null;
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];

/** What has an id nobody before it has. */
function own<T extends { id: string }>(items: (T | null)[], most: number): T[] {
  const seen = new Set<string>();
  return items
    .filter((item): item is T => {
      if (!item || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .slice(0, most);
}

function cleanItem(raw: Record<string, unknown>): AppItem | null {
  const id = idOf(raw.id);
  if (!id) return null;
  const spot = cleanSpot(raw.spot);
  const size = {
    id,
    wide: step(raw.wide, 1, MAX_WIDE),
    tall: step(raw.tall, MIN_TALL, MAX_TALL),
    ...(spot ? { spot } : {}),
  };
  if (raw.type === "text")
    return {
      ...size,
      type: "text",
      // Before there was an editor it was kept with signs.
      blocks: Array.isArray(raw.blocks)
        ? cleanBlocks(raw.blocks)
        : blocksFromText(typeof raw.text === "string" ? raw.text : ""),
    };
  if (raw.type === "link") {
    const pageId = idOf(raw.pageId);
    return pageId ? { ...size, type: "link", title: textOf(raw.title, 120).trim(), pageId } : null;
  }
  if (raw.type === "image") {
    const src = typeof raw.src === "string" ? raw.src : "";
    return isPicture(src)
      ? {
          ...size,
          type: "image",
          src,
          alt: textOf(raw.alt, 200).trim(),
          fit: raw.fit === "cover" ? "cover" : "contain",
        }
      : null;
  }
  if (raw.type === "shape")
    return {
      ...size,
      type: "shape",
      shape: SHAPES.includes(raw.shape as Shape) ? (raw.shape as Shape) : "box",
      color: step(raw.color, 0, TEXT_COLORS) ?? 0,
      text: textOf(raw.text, 200).trim(),
    };
  if (raw.type === "search" || raw.type === "reset")
    return { ...size, type: raw.type, title: textOf(raw.title, 120).trim() };
  if (raw.type === "web") {
    const url = webAddress(raw.url);
    return url ? { ...size, type: "web", title: textOf(raw.title, 120).trim(), url } : null;
  }
  const tableId = idOf(raw.tableId);
  if (!tableId) return null;
  if (raw.type === "slicer") {
    const fieldId = idOf(raw.fieldId);
    return fieldId
      ? {
          ...size,
          type: "slicer",
          tableId,
          fieldId,
          title: textOf(raw.title, 120).trim(),
          look: SLICER_LOOKS.includes(raw.look as SlicerLook) ? (raw.look as SlicerLook) : "list",
        }
      : null;
  }
  if (raw.type === "list")
    return {
      ...size,
      type: "list",
      tableId,
      title: textOf(raw.title, 120).trim(),
      ...(raw.look === "cards" ? { look: "cards" as const } : {}),
      fieldIds: [
        ...new Set(
          (Array.isArray(raw.fieldIds) ? raw.fieldIds : []).flatMap((it) => idOf(it) ?? []),
        ),
      ].slice(0, MAX_LIST_COLUMNS),
    };
  if (raw.type !== "chart") return null;
  const [widget] = cleanWidgets([{ ...(raw.widget as object | null), id }]);
  // The size is of the card, not of what is drawn in it.
  return widget
    ? { ...size, type: "chart", tableId, widget: { ...widget, wide: null, tall: null } }
    : null;
}

export function cleanDesign(value: unknown): AppDesign {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const pages = own(
    listOf(raw.pages).map((page): AppPage | null => {
      const id = idOf(page.id);
      return id
        ? {
            id,
            name: textOf(page.name, 80).trim(),
            filters: own(
              listOf(page.filters).map((filter): AppFilter | null => {
                const [own, tableId, fieldId] = [filter.id, filter.tableId, filter.fieldId].map(
                  idOf,
                );
                return own && tableId && fieldId ? { id: own, tableId, fieldId } : null;
              }),
              MAX_FILTERS,
            ),
            items: own(listOf(page.items).map(cleanItem), MAX_ITEMS),
            canvas: cleanCanvas(page.canvas),
          }
        : null;
    }),
    MAX_PAGES,
  );
  let pictures = 0;
  for (const page of pages)
    page.items = page.items.filter((item) => item.type !== "image" || ++pictures <= MAX_IMAGES);
  const known = new Set(pages.map((page) => page.id));
  const given = listOf(raw.tables);
  const owners = new Map(given.map((table) => [idOf(table.tableId), idOf(table.ownerId)]));
  const tables = new Set([
    ...tablesOf(pages),
    ...given.flatMap((table) => idOf(table.tableId) ?? []),
  ]);
  return {
    rev: typeof raw.rev === "number" && raw.rev > 0 ? Math.floor(raw.rev) : 0,
    // A button to a page that is gone goes with it.
    pages: pages.map((page) => {
      const items = page.items.filter((item) => item.type !== "link" || known.has(item.pageId));
      return { ...page, items: page.canvas ? onCanvas(items) : items };
    }),
    tables: [...tables].slice(0, MAX_TABLES).map((tableId) => {
      const ownerId = owners.get(tableId);
      return ownerId ? { tableId, ownerId } : { tableId };
    }),
  };
}

/** What a component takes of a canvas when nobody said. */
export function usualSize(item: AppItem): { w: number; h: number } {
  const across = item.wide ?? usualWidth(item);
  const down =
    item.type === "chart"
      ? item.widget.kind === "number"
        ? 8
        : item.widget.kind === "kpi"
          ? 11
          : 20
      : item.type === "list"
        ? 22
        : ["link", "search", "web", "reset"].includes(item.type)
          ? 5
          : item.type === "slicer"
            ? item.look === "list"
              ? 16
              : 7
            : item.type === "image" || item.type === "shape"
              ? 12
              : item.type === "text"
                ? 2 + item.blocks.reduce((sum, { style }) => sum + (style === "h1" ? 3 : 2), 0)
                : 5;
  return { w: across * 12, h: item.tall ? item.tall * 4 : down };
}

/** Every component with a place: in the order they had if none has one, or where there is room. */
export function onCanvas(items: readonly AppItem[]): AppItem[] {
  if (items.every((item) => !item.spot)) {
    const spots = inLines(items.map(usualSize));
    return items.map((item, index) => ({ ...item, spot: spots[index]! }));
  }
  const taken = items.flatMap((item) => item.spot ?? []);
  return items.map((item) => {
    if (item.spot) return item;
    const spot = freeSpot(taken, usualSize(item));
    taken.push(spot);
    return { ...item, spot };
  });
}

/** As they are read: from top to bottom and from left to right. */
export const asRead = (items: readonly AppItem[]): AppItem[] =>
  [...items].sort((a, b) => (a.spot && b.spot ? a.spot.y - b.spot.y || a.spot.x - b.spot.x : 0));

/** The tables of a page, or of all of them, in the order they appear. */
export function tablesOf(pages: readonly AppPage[]): string[] {
  return [
    ...new Set(
      pages.flatMap((page) => [
        ...page.items.flatMap((item) => ("tableId" in item ? [item.tableId] : [])),
        ...page.filters.map((filter) => filter.tableId),
      ]),
    ),
  ];
}

/** What is said in it, for the search. */
export function appText(design: AppDesign): string {
  return design.pages
    .flatMap((page) => [
      page.name,
      ...page.items.map((item) => {
        if (item.type === "text") return plainText(item.blocks);
        if (item.type === "chart") return item.widget.title;
        if (item.type === "image") return item.alt;
        return item.type === "shape" ? item.text : item.title;
      }),
    ])
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);
}

const fold = (text: string) => text.trim().toLowerCase();

/** Everything a page is filtered by: what is above it, and the slicers among its components. */
export const filtersOf = (page: AppPage): AppFilter[] => [
  ...page.filters,
  ...page.items.flatMap((item) =>
    item.type === "slicer" ? [{ id: item.id, tableId: item.tableId, fieldId: item.fieldId }] : [],
  ),
];

/** The column a filter looks at in a table: its own or, in another, the one called the same. */
export function filteredField(
  filter: AppFilter,
  tableId: string,
  fieldsOf: (tableId: string) => TableField[] | undefined,
): TableField | null {
  const from = fieldsOf(filter.tableId)?.find((field) => field.id === filter.fieldId);
  if (!from) return null;
  if (tableId === filter.tableId) return from;
  return (
    fieldsOf(tableId)?.find(
      (field) => field.type === from.type && fold(field.name) === fold(from.name),
    ) ?? null
  );
}

/** The columns of a table a page shows or filters by. */
export function columnsShown(
  page: AppPage,
  tableId: string,
  fieldsOf: (tableId: string) => TableField[] | undefined,
): string[] {
  const ids = new Set<string>();
  for (const item of page.items) {
    if (!("tableId" in item) || item.tableId !== tableId) continue;
    // Those of the slicers are with the filters.
    if (item.type === "slicer") continue;
    const used = item.type === "list" ? item.fieldIds : Object.values(readsOf(item.widget));
    for (const id of used) if (id) ids.add(id);
    // What a point is called is the first column it does not use for something else.
    if (item.type === "chart" && item.widget.kind === "scatter") {
      const first = fieldsOf(tableId)?.find((field) => !used.includes(field.id));
      if (first) ids.add(first.id);
    }
  }
  for (const filter of filtersOf(page)) {
    const field = filteredField(filter, tableId, fieldsOf);
    if (field) ids.add(field.id);
  }
  return [...ids];
}

/**
 * The columns a page needs of a table, so no more than those travel. Null when it needs all of
 * them: a formula may read any.
 */
export function columnsNeeded(
  page: AppPage,
  tableId: string,
  fieldsOf: (tableId: string) => TableField[] | undefined,
): string[] | null {
  const ids = columnsShown(page, tableId, fieldsOf);
  const fields = fieldsOf(tableId) ?? [];
  return fields.some((field) => field.type === "formula" && ids.includes(field.id)) ? null : ids;
}

/** What is chosen in a filter: some of its values, or from one to another (both included). */
export type Chosen = { values: string[] } | { from: string; to: string } | { text: string };

export const filterKind = (field: TableField): "range" | "values" =>
  field.type === "number" || field.type === "date" ? "range" : "values";

export const isBlank = (chosen: Chosen | undefined): boolean =>
  !chosen ||
  ("values" in chosen
    ? chosen.values.length === 0
    : "text" in chosen
      ? !chosen.text.trim()
      : !chosen.from && !chosen.to);

const bare = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether a row says every word of what is searched for, in one column or in several. */
export function searcher(text: string): (cells: readonly string[]) => boolean {
  const words = bare(text).split(/\s+/).filter(Boolean);
  return (cells) => {
    const all = bare(cells.join("\n"));
    return words.every((word) => all.includes(word));
  };
}

export const PERIODS = ["today", "week", "month", "year"] as const;
export type Period = (typeof PERIODS)[number];

/** From which day to which one goes a period that has today in it. Weeks start on Monday. */
export function periodOf(period: Period, today: Date): { from: string; to: string } {
  const [year, month, day] = [today.getFullYear(), today.getMonth(), today.getDate()];
  const text = (date: Date) =>
    [
      String(date.getFullYear()).padStart(4, "0"),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
  const monday = day - ((today.getDay() + 6) % 7);
  const [from, to] =
    period === "today"
      ? [new Date(year, month, day), new Date(year, month, day)]
      : period === "week"
        ? [new Date(year, month, monday), new Date(year, month, monday + 6)]
        : period === "month"
          ? [new Date(year, month, 1), new Date(year, month + 1, 0)]
          : [new Date(year, 0, 1), new Date(year, 11, 31)];
  return { from: text(from), to: text(to) };
}

/** Values are told by what they say, which is what two tables have in common. */
export const valueKey = (group: Group): string => fold(group.label);

export function passes(
  chosen: Chosen,
  cell: { raw: unknown; groups: () => readonly Group[] },
): boolean {
  // What is searched for is asked of the whole row (searcher).
  if (isBlank(chosen) || "text" in chosen) return true;
  if ("values" in chosen)
    return cell
      .groups()
      .some((group) => chosen.values.some((value) => fold(value) === valueKey(group)));
  const { raw } = cell;
  if (typeof raw === "number")
    return (!chosen.from || raw >= Number(chosen.from)) && (!chosen.to || raw <= Number(chosen.to));
  if (typeof raw !== "string" || !raw) return false;
  return (!chosen.from || raw >= chosen.from) && (!chosen.to || raw.slice(0, 10) <= chosen.to);
}

/** The width of an item that was given none. */
export const usualWidth = (item: AppItem): number =>
  item.type === "chart"
    ? usualWide(item.widget)
    : ["link", "slicer", "image", "shape", "search", "web", "reset"].includes(item.type)
      ? 1
      : item.type === "list"
        ? 2
        : 4;

/** Rows as they travel: one text with the values in the order of `columns`, without their names. */
export type PackedRows = { columns: string[]; values: string };

export const packRows = (rows: readonly TableRow[], columns: string[]): PackedRows => ({
  columns,
  values: JSON.stringify(rows.map((row) => columns.map((id) => row.cells[id] ?? null))),
});

/** An application changes no rows: where each one is is enough to tell it apart. */
export const unpackRows = ({ columns, values }: PackedRows): TableRow[] =>
  (JSON.parse(values) as CellValue[][]).map((row, index) => ({
    id: String(index),
    position: index,
    cells: Object.fromEntries(columns.map((id, at) => [id, row[at] ?? null])),
    updatedAt: 0,
    updatedBy: "",
  }));
