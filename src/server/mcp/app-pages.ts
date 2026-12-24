import type { Sql } from "@/lib/db";
import {
  cleanDesign,
  MAX_FILTERS,
  MAX_ITEMS,
  MAX_PAGES,
  MAX_TABLES,
  SHAPES,
  LIST_LOOKS,
  SLICER_LOOKS,
  tablesOf,
  usualSize,
  usualWidth,
  webAddress,
  type AppDesign,
  type AppFilter,
  type AppItem,
  type AppPage,
} from "../../domain/vault/app.ts";
import {
  CANVAS_COLORS,
  CANVAS_PATTERNS,
  PLAIN_CANVAS,
  within,
  type Canvas,
  type CanvasColor,
  type CanvasPattern,
} from "../../domain/vault/app-canvas.ts";
import { blocksFromText, TEXT_COLORS, textFromBlocks } from "../../domain/vault/app-text.ts";
import type { TableField } from "../../domain/vault/table.ts";
import { readDesign, saveDesign } from "../app.ts";
import { readFields } from "../table-fields.ts";
import { chartFrom, present } from "./table-charts.ts";
import { findColumn } from "./table-columns.ts";

/** The pages of an application as agents read and write them: by names, not ids. */

/** A table by its id or title, if it can be shown in this application. */
export type FindTable = (ref: string) => Promise<{ id: string; title: string } | { error: string }>;

export type PageInput = {
  page: string;
  name: string;
  position: unknown;
  /** JSON text, or already a list. Undefined leaves what there is. */
  cards: unknown;
  filters: unknown;
  /** Colors of its canvas, or «none» to take it away. */
  canvas: unknown;
};
export type CardInput = { page: string; card: string; content: unknown; position: unknown };

const fold = (text: string) => text.trim().toLowerCase();
const said = (value: unknown): string =>
  value === undefined || value === null ? "" : String(value);

function findPage(pages: readonly AppPage[], ref: string): AppPage | undefined {
  const key = fold(ref);
  return (
    pages.find((page) => page.id === ref.trim() || fold(page.name) === key) ??
    (/^\d+$/.test(key) ? pages[Number(key) - 1] : undefined)
  );
}

/** The title of each table of the application, chosen or in use; null those it cannot open. */
async function openTables(sql: Sql, ownerId: string, design: AppDesign, find: FindTable) {
  const tables = new Map<string, { title: string; fields: TableField[] } | null>();
  for (const { tableId } of design.tables) {
    const found = await find(tableId);
    tables.set(
      tableId,
      "error" in found
        ? null
        : { title: found.title, fields: await readFields(sql, ownerId, tableId) },
    );
  }
  return tables;
}
type Tables = Awaited<ReturnType<typeof openTables>>;

function presentCard(item: AppItem, page: AppPage, pages: readonly AppPage[], tables: Tables) {
  const column = (tableId: string, fieldId: string) =>
    tables.get(tableId)?.fields.find((field) => field.id === fieldId)?.name ?? null;
  const { id } = item;
  const size =
    page.canvas && item.spot
      ? item.spot
      : { width: item.wide ?? usualWidth(item), height: item.tall ?? "auto" };
  if (item.type === "text") return { id, type: "text", text: textFromBlocks(item.blocks), ...size };
  if (item.type === "link")
    return {
      id,
      type: "button",
      title: item.title,
      page: pages.find((each) => each.id === item.pageId)?.name ?? null,
      ...size,
    };
  if (item.type === "image") return { id, type: "image", alt: item.alt, fit: item.fit, ...size };
  if (item.type === "shape")
    return {
      id,
      type: "shape",
      shape: item.shape,
      color: item.color,
      text: item.text,
      ...size,
    };
  if (item.type === "search" || item.type === "reset")
    return { id, type: item.type, title: item.title, ...size };
  if (item.type === "web") return { id, type: "web", title: item.title, url: item.url, ...size };
  const table = tables.get(item.tableId);
  if (!table) return { id, type: item.type, table: null, ...size };
  if (item.type === "slicer")
    return {
      id,
      type: "slicer",
      table: table.title,
      title: item.title,
      column: column(item.tableId, item.fieldId),
      look: item.look,
      ...size,
    };
  if (item.type === "list")
    return {
      id,
      type: "list",
      table: table.title,
      title: item.title,
      columns: item.fieldIds.map((one) => column(item.tableId, one)),
      look: item.look ?? "table",
      ...size,
    };
  const {
    position: _position,
    width: _width,
    height: _height,
    ...chart
  } = present(item.widget, table.fields, 0);
  return { ...chart, id, type: "chart", table: table.title, ...size };
}

export async function readPages(sql: Sql, ownerId: string, docId: string, find: FindTable) {
  const design = await readDesign(sql, ownerId, docId);
  const { pages } = design;
  const tables = await openTables(sql, ownerId, design, find);
  return {
    tables: [...tables].flatMap(([id, table]) => (table ? [{ id, title: table.title }] : [])),
    pages: pages.map((page, index) => ({
      id: page.id,
      position: index + 1,
      name: page.name,
      canvas: page.canvas ? { background: page.canvas.color, pattern: page.canvas.pattern } : null,
      filters: page.filters.map((filter) => ({
        table: tables.get(filter.tableId)?.title ?? null,
        column:
          tables.get(filter.tableId)?.fields.find((field) => field.id === filter.fieldId)?.name ??
          null,
      })),
      cards: page.items.map((item) => presentCard(item, page, pages, tables)),
    })),
  };
}

function listOf(value: unknown, what: string): Record<string, unknown>[] | null {
  if (value === undefined || value === null || value === "") return null;
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      throw new Error(`${what} no es JSON válido.`);
    }
  }
  if (!Array.isArray(list) || list.some((item) => !item || typeof item !== "object"))
    throw new Error(`${what} tiene que ser una lista de objetos.`);
  return list as Record<string, unknown>[];
}

/** One object, as JSON text or already read. */
function objectOf(value: unknown, what: string): Record<string, unknown> {
  let one = value;
  if (typeof value === "string") {
    try {
      one = JSON.parse(value);
    } catch {
      throw new Error(`${what} no es JSON válido.`);
    }
  }
  if (!one || typeof one !== "object" || Array.isArray(one))
    throw new Error(`${what} tiene que ser un objeto.`);
  return one as Record<string, unknown>;
}

function canvasFrom(value: unknown, before: Canvas | null | undefined): Canvas | null {
  if (typeof value === "string" && ["none", "false", "null"].includes(fold(value))) return null;
  if (value === false) return null;
  const raw = objectOf(value, "canvas");
  const color = fold(said(raw.background)) || before?.color || "none";
  const pattern = fold(said(raw.pattern)) || before?.pattern || "none";
  if (!CANVAS_COLORS.includes(color as CanvasColor))
    throw new Error(`background tiene que ser uno de: ${CANVAS_COLORS.join(", ")}.`);
  if (!CANVAS_PATTERNS.includes(pattern as CanvasPattern))
    throw new Error(`pattern tiene que ser uno de: ${CANVAS_PATTERNS.join(", ")}.`);
  return { color: color as CanvasColor, pattern: pattern as CanvasPattern };
}

function oneOf<T extends string>(value: unknown, list: readonly T[], what: string): T {
  const found = list.find((one) => one === fold(said(value)));
  if (!found) throw new Error(`${what} tiene que ser uno de: ${list.join(", ")}.`);
  return found;
}

const PLACE = ["x", "y", "w", "h"] as const;
const given = (value: unknown) => value !== undefined && value !== null && value !== "";
const placedIn = (card: Record<string, unknown>) => PLACE.some((key) => given(card[key]));

/** Reads what an agent writes of components, finding tables and columns by name. */
function cardReader(sql: Sql, ownerId: string, pages: readonly AppPage[], find: FindTable) {
  const known = new Map<string, { id: string; title: string; fields: TableField[] }>();
  const tableOf = async (ref: string) => {
    if (!ref.trim()) throw new Error("Falta table: la tabla de la que salen los datos.");
    const had = known.get(fold(ref));
    if (had) return had;
    const found = await find(ref);
    if ("error" in found) throw new Error(found.error);
    const table = { ...found, fields: await readFields(sql, ownerId, found.id) };
    known.set(fold(ref), table);
    return table;
  };
  const columnOf = (table: { title: string; fields: TableField[] }, ref: unknown) => {
    const field = findColumn(table.fields, said(ref));
    if (!field)
      throw new Error(
        `No existe la columna «${said(ref)}» en «${table.title}». Hay: ${table.fields.map((item) => item.name).join(", ")}.`,
      );
    return field.id;
  };

  /** A new component, or the one there was with what is said of it changed. */
  const read = async (card: Record<string, unknown>, before?: AppItem): Promise<AppItem> => {
    const was = before && (before.type === "link" ? "button" : before.type);
    const type = fold(said(card.type)) || was || "chart";
    if (was && type !== was)
      throw new Error(`Ese componente es de tipo ${was}: quítalo y añade otro.`);
    const base = {
      id: before?.id ?? crypto.randomUUID(),
      wide: given(card.width) ? Number(card.width) || null : (before?.wide ?? null),
      tall: given(card.height) ? Number(card.height) || null : (before?.tall ?? null),
    };
    let item: AppItem;
    if (type === "text") {
      const had = before?.type === "text" ? before.blocks : [];
      const same = !given(card.text) || said(card.text) === textFromBlocks(had);
      if (same && !had.length) throw new Error("A una tarjeta de texto le falta text.");
      // Written again as it was, it keeps what signs cannot say: colors and alignment.
      item = { ...base, type: "text", blocks: same ? had : blocksFromText(said(card.text)) };
    } else if (type === "button") {
      const had = before?.type === "link" ? before : null;
      const to = given(card.page)
        ? findPage(pages, said(card.page))
        : pages.find((page) => page.id === had?.pageId);
      if (!to)
        throw new Error(
          `No existe la página «${said(card.page)}» a la que lleva el botón: créala antes.`,
        );
      const title = card.title === undefined ? (had?.title ?? "") : said(card.title);
      item = { ...base, type: "link", title, pageId: to.id };
    } else if (type === "image") {
      if (before?.type !== "image")
        throw new Error("Una imagen se añade desde Grafito: aquí solo se cambia una que ya esté.");
      item = {
        ...before,
        ...base,
        alt: card.alt === undefined ? before.alt : said(card.alt),
        fit: given(card.fit) ? oneOf(card.fit, ["contain", "cover"], "fit") : before.fit,
      };
    } else if (type === "shape") {
      const had = before?.type === "shape" ? before : null;
      const color = given(card.color) ? Number(card.color) : (had?.color ?? 1);
      if (!Number.isInteger(color) || color < 0 || color > TEXT_COLORS)
        throw new Error(`color tiene que ser un número de 0 (gris) a ${TEXT_COLORS}.`);
      item = {
        ...base,
        type: "shape",
        shape: given(card.shape) ? oneOf(card.shape, SHAPES, "shape") : (had?.shape ?? "box"),
        color,
        text: card.text === undefined ? (had?.text ?? "") : said(card.text),
      };
    } else if (type === "search" || type === "reset") {
      const had = before?.type === type ? before.title : "";
      item = { ...base, type, title: card.title === undefined ? had : said(card.title) };
    } else if (type === "web") {
      const had = before?.type === "web" ? before : null;
      const url = webAddress(given(card.url) ? card.url : had?.url);
      if (!url) throw new Error("A un enlace le falta url: una dirección http, https o mailto.");
      const title = card.title === undefined ? (had?.title ?? "") : said(card.title);
      item = { ...base, type: "web", title, url };
    } else if (type === "list" || type === "chart" || type === "slicer") {
      const had = before && "tableId" in before ? before : null;
      const table = await tableOf(given(card.table) ? said(card.table) : (had?.tableId ?? ""));
      // The columns of another table are others.
      const kept = had?.tableId === table.id ? had : null;
      if (type === "slicer") {
        const old = kept?.type === "slicer" ? kept : null;
        const was = had?.type === "slicer" ? had : null;
        item = {
          ...base,
          type: "slicer",
          tableId: table.id,
          fieldId: given(card.column) || !old ? columnOf(table, card.column) : old.fieldId,
          title: card.title === undefined ? (was?.title ?? "") : said(card.title),
          look: given(card.look) ? oneOf(card.look, SLICER_LOOKS, "look") : (was?.look ?? "list"),
        };
      } else if (type === "list") {
        const columns = Array.isArray(card.columns)
          ? card.columns
          : said(card.columns)
              .split(",")
              .filter((part) => part.trim());
        const old = kept?.type === "list" ? kept.fieldIds : [];
        const look = given(card.look)
          ? oneOf(card.look, LIST_LOOKS, "look")
          : had?.type === "list"
            ? had.look
            : undefined;
        item = {
          ...base,
          type: "list",
          ...(look === "cards" ? { look } : {}),
          tableId: table.id,
          title: card.title === undefined && had?.type === "list" ? had.title : said(card.title),
          fieldIds: columns.length
            ? columns.map((column) => columnOf(table, column))
            : old.length
              ? old
              : table.fields.slice(0, 6).map((field) => field.id),
        };
      } else {
        const text = (value: unknown) => (value === undefined ? undefined : said(value));
        const chart = chartFrom(
          kept?.type === "chart" ? kept.widget : undefined,
          {
            title: before ? text(card.title) : said(card.title),
            kind: said(card.kind),
            groupBy: before ? text(card.group_by) : said(card.group_by),
            splitBy: before ? text(card.split_by) : said(card.split_by),
            value: before ? text(card.value) : said(card.value),
            calculate: said(card.calculate),
            dates: said(card.dates),
            goal: card.goal,
          },
          table.fields,
        );
        if ("error" in chart) throw new Error(chart.error);
        item = { ...base, type: "chart", tableId: table.id, widget: chart.widget };
      }
    } else
      throw new Error(
        "type tiene que ser uno de: chart, list, slicer, search, reset, text, button, web, image, shape.",
      );
    const spot = before?.spot ?? null;
    if (!placedIn(card)) return spot ? { ...item, spot } : item;
    const usual = usualSize(item);
    const at = (key: (typeof PLACE)[number], or: number) => {
      if (!given(card[key])) return or;
      const value = Number(card[key]);
      if (!Number.isFinite(value)) throw new Error("x, y, w y h tienen que ser números.");
      return value;
    };
    return {
      ...item,
      spot: within({
        x: at("x", spot?.x ?? 0),
        y: at("y", spot?.y ?? 0),
        w: at("w", spot?.w ?? usual.w),
        h: at("h", spot?.h ?? usual.h),
      }),
    };
  };
  return { read, tableOf, columnOf };
}

/** Add a page, or change what is given of the one named. */
export async function savePage(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: PageInput,
  find: FindTable,
) {
  const design = await readDesign(sql, ownerId, docId);
  const { pages } = design;
  const before = input.page.trim() ? findPage(pages, input.page) : undefined;
  const name = input.name.trim() || before?.name || input.page.trim();
  if (!name) return { ok: false as const, error: "Falta page: el nombre de la página." };
  if (!before && pages.length >= MAX_PAGES)
    return { ok: false as const, error: `Como mucho ${MAX_PAGES} páginas por aplicación.` };
  const next: AppPage = before
    ? { ...before, name }
    : { id: crypto.randomUUID(), name, filters: [], items: [] };
  const { read, tableOf, columnOf } = cardReader(sql, ownerId, pages, find);
  try {
    const cards = listOf(input.cards, "cards");
    if (cards && cards.length > MAX_ITEMS)
      throw new Error(`Como mucho ${MAX_ITEMS} tarjetas por página.`);
    if (cards) {
      next.items = [];
      for (const card of cards)
        next.items.push(
          await read(
            card,
            before?.items.find((item) => item.id === card.id),
          ),
        );
      // Places are of a canvas.
      if (!next.canvas && cards.some(placedIn)) next.canvas = PLAIN_CANVAS;
    }
    if (given(input.canvas)) next.canvas = canvasFrom(input.canvas, next.canvas);
    const filters = listOf(input.filters, "filters");
    if (filters && filters.length > MAX_FILTERS)
      throw new Error(`Como mucho ${MAX_FILTERS} filtros por página.`);
    if (filters) {
      next.filters = [];
      for (const filter of filters) {
        const table = await tableOf(said(filter.table));
        const made: AppFilter = {
          id: crypto.randomUUID(),
          tableId: table.id,
          fieldId: columnOf(table, filter.column),
        };
        next.filters.push(made);
      }
    }
  } catch (error) {
    return { ok: false as const, error: (error as Error).message };
  }
  const others = pages.filter((page) => page !== before);
  const asked = Math.round(Number(input.position));
  const at =
    asked >= 1
      ? Math.min(asked - 1, others.length)
      : before
        ? pages.indexOf(before)
        : others.length;
  const all = [...others.slice(0, at), next, ...others.slice(at)];
  if (tablesOf(all).length > MAX_TABLES)
    return { ok: false as const, error: `Como mucho ${MAX_TABLES} tablas por aplicación.` };
  return stored(sql, ownerId, docId, { ...design, pages: all }, next.id);
}

/** By its id, its title, or its place in the order of the page. */
function findCard(page: AppPage, ref: string): AppItem | undefined {
  const key = fold(ref);
  const title = (item: AppItem) =>
    item.type === "chart"
      ? item.widget.title
      : item.type === "image"
        ? item.alt
        : item.type === "text" || item.type === "shape"
          ? item.type === "shape"
            ? item.text
            : ""
          : item.title;
  return (
    page.items.find(
      (item) => item.id === ref.trim() || (title(item) && fold(title(item)) === key),
    ) ?? (/^\d+$/.test(key) ? page.items[Number(key) - 1] : undefined)
  );
}

type Refusal = { ok: false; error: string; [key: string]: unknown };
const noPage = (ref: string, pages: readonly AppPage[]): Refusal => ({
  ok: false,
  error: `No existe la página «${ref.trim()}».`,
  pages: pages.map((item) => item.name),
});
const noCard = (ref: string, page: AppPage): Refusal => ({
  ok: false,
  error: `No existe el componente «${ref.trim()}» en «${page.name}». Míralos con read_app.`,
});

/** Add one component to a page, or change what is given of the one named. */
export async function saveCard(
  sql: Sql,
  ownerId: string,
  docId: string,
  input: CardInput,
  find: FindTable,
) {
  const design = await readDesign(sql, ownerId, docId);
  const { pages } = design;
  const page = findPage(pages, input.page);
  if (!page) return noPage(input.page, pages);
  const before = input.card.trim() ? findCard(page, input.card) : undefined;
  if (input.card.trim() && !before) return noCard(input.card, page);
  if (!before && page.items.length >= MAX_ITEMS)
    return { ok: false as const, error: `Como mucho ${MAX_ITEMS} tarjetas por página.` };
  let item: AppItem;
  let placed: boolean;
  try {
    const card = given(input.content) ? objectOf(input.content, "content") : {};
    placed = placedIn(card);
    item = await cardReader(sql, ownerId, pages, find).read(card, before);
  } catch (error) {
    return { ok: false as const, error: (error as Error).message };
  }
  const others = page.items.filter((one) => one !== before);
  const asked = Math.round(Number(input.position));
  const at =
    asked >= 1
      ? Math.min(asked - 1, others.length)
      : before
        ? page.items.indexOf(before)
        : others.length;
  const next: AppPage = {
    ...page,
    canvas: page.canvas ?? (placed ? PLAIN_CANVAS : null),
    items: [...others.slice(0, at), item, ...others.slice(at)],
  };
  const all = pages.map((one) => (one === page ? next : one));
  if (tablesOf(all).length > MAX_TABLES)
    return { ok: false as const, error: `Como mucho ${MAX_TABLES} tablas por aplicación.` };
  const saved = await saveDesign(sql, ownerId, docId, cleanDesign({ ...design, pages: all }));
  if (!saved) return STALE;
  const kept = saved.pages.find((one) => one.id === page.id)!;
  return {
    ok: true as const,
    page: page.name,
    card: presentCard(
      kept.items.find((one) => one.id === item.id)!,
      kept,
      saved.pages,
      await openTables(sql, ownerId, saved, find),
    ),
  };
}

export async function removeCard(
  sql: Sql,
  ownerId: string,
  docId: string,
  ref: { page: string; card: string },
) {
  const design = await readDesign(sql, ownerId, docId);
  const page = findPage(design.pages, ref.page);
  if (!page) return noPage(ref.page, design.pages);
  const card = findCard(page, ref.card);
  if (!card) return noCard(ref.card, page);
  const items = page.items.filter((item) => item !== card);
  return stored(sql, ownerId, docId, {
    ...design,
    pages: design.pages.map((one) => (one === page ? { ...page, items } : one)),
  });
}

/** Choose the tables of the application. Those a page uses stay, said or not. */
export async function chooseTables(
  sql: Sql,
  ownerId: string,
  docId: string,
  refs: unknown,
  find: FindTable,
) {
  const design = await readDesign(sql, ownerId, docId);
  let list: unknown[];
  if (Array.isArray(refs)) list = refs;
  else {
    const text = said(refs).trim();
    try {
      const read: unknown = text.startsWith("[") ? JSON.parse(text) : text.split(",");
      list = Array.isArray(read) ? read : [];
    } catch {
      return { ok: false as const, error: "tables no es JSON válido." };
    }
  }
  const chosen: string[] = [];
  for (const ref of list) {
    if (!said(ref).trim()) continue;
    const found = await find(said(ref));
    if ("error" in found) return { ok: false as const, error: found.error };
    chosen.push(found.id);
  }
  const all = [...new Set([...tablesOf(design.pages), ...chosen])];
  if (all.length > MAX_TABLES)
    return { ok: false as const, error: `Como mucho ${MAX_TABLES} tablas por aplicación.` };
  const saved = await saveDesign(
    sql,
    ownerId,
    docId,
    cleanDesign({
      ...design,
      tables: all.map(
        (tableId) => design.tables.find((one) => one.tableId === tableId) ?? { tableId },
      ),
    }),
  );
  if (!saved) return STALE;
  const tables = await openTables(sql, ownerId, saved, find);
  return {
    ok: true as const,
    tables: [...tables].flatMap(([id, table]) => (table ? [{ id, title: table.title }] : [])),
  };
}

export async function removePage(sql: Sql, ownerId: string, docId: string, ref: string) {
  const design = await readDesign(sql, ownerId, docId);
  const page = findPage(design.pages, ref);
  if (!page) return noPage(ref, design.pages);
  return stored(sql, ownerId, docId, {
    ...design,
    pages: design.pages.filter((item) => item !== page),
  });
}

const STALE = {
  ok: false as const,
  error: "Alguien cambió la aplicación mientras tanto. Vuelve a leerla con read_app.",
};

async function stored(sql: Sql, ownerId: string, docId: string, design: AppDesign, page = "") {
  const saved = await saveDesign(sql, ownerId, docId, cleanDesign(design));
  return saved
    ? {
        ok: true as const,
        ...(page ? { page } : {}),
        pages: saved.pages.map((item) => item.name),
      }
    : STALE;
}
