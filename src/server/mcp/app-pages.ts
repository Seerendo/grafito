import type { Sql } from "@/lib/db";
import {
  cleanDesign,
  MAX_FILTERS,
  MAX_ITEMS,
  MAX_PAGES,
  MAX_TABLES,
  tablesOf,
  usualWidth,
  type AppDesign,
  type AppFilter,
  type AppItem,
  type AppPage,
} from "../../domain/vault/app.ts";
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
};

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

export async function readPages(sql: Sql, ownerId: string, docId: string, find: FindTable) {
  const { pages } = await readDesign(sql, ownerId, docId);
  const tables = new Map<string, { title: string; fields: TableField[] } | null>();
  for (const id of tablesOf(pages)) {
    const found = await find(id);
    tables.set(
      id,
      "error" in found ? null : { title: found.title, fields: await readFields(sql, ownerId, id) },
    );
  }
  const column = (tableId: string, fieldId: string) =>
    tables.get(tableId)?.fields.find((field) => field.id === fieldId)?.name ?? null;
  return pages.map((page, index) => ({
    id: page.id,
    position: index + 1,
    name: page.name,
    filters: page.filters.map((filter) => ({
      table: tables.get(filter.tableId)?.title ?? null,
      column: column(filter.tableId, filter.fieldId),
    })),
    cards: page.items.map((item) => {
      const size = { width: item.wide ?? usualWidth(item), height: item.tall ?? "auto" };
      if (item.type === "text") return { type: "text", text: item.text, ...size };
      if (item.type === "link")
        return {
          type: "button",
          title: item.title,
          page: pages.find((each) => each.id === item.pageId)?.name ?? null,
          ...size,
        };
      const table = tables.get(item.tableId);
      if (!table) return { type: item.type, table: null, ...size };
      if (item.type === "list")
        return {
          type: "list",
          table: table.title,
          title: item.title,
          columns: item.fieldIds.map((id) => column(item.tableId, id)),
          ...size,
        };
      const { id: _id, position: _position, ...chart } = present(item.widget, table.fields, 0);
      return { type: "chart", table: table.title, ...chart, ...size };
    }),
  }));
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
  try {
    const cards = listOf(input.cards, "cards");
    if (cards && cards.length > MAX_ITEMS)
      throw new Error(`Como mucho ${MAX_ITEMS} tarjetas por página.`);
    if (cards) {
      next.items = [];
      for (const card of cards) {
        const base = {
          id: crypto.randomUUID(),
          wide: Number(card.width) || null,
          tall: Number(card.height) || null,
        };
        const type = fold(said(card.type) || "chart");
        let item: AppItem;
        if (type === "text") {
          if (!said(card.text).trim()) throw new Error("A una tarjeta de texto le falta text.");
          item = { ...base, type: "text", text: said(card.text) };
        } else if (type === "button") {
          const to = findPage(pages, said(card.page));
          if (!to)
            throw new Error(
              `No existe la página «${said(card.page)}» a la que lleva el botón: créala antes.`,
            );
          item = { ...base, type: "link", title: said(card.title), pageId: to.id };
        } else if (type === "list") {
          const table = await tableOf(said(card.table));
          const columns = Array.isArray(card.columns)
            ? card.columns
            : said(card.columns)
                .split(",")
                .filter((part) => part.trim());
          item = {
            ...base,
            type: "list",
            tableId: table.id,
            title: said(card.title),
            fieldIds: columns.length
              ? columns.map((column) => columnOf(table, column))
              : table.fields.slice(0, 6).map((field) => field.id),
          };
        } else if (type === "chart") {
          const table = await tableOf(said(card.table));
          const chart = chartFrom(
            undefined,
            {
              title: said(card.title),
              kind: said(card.kind),
              groupBy: said(card.group_by),
              splitBy: said(card.split_by),
              value: said(card.value),
              calculate: said(card.calculate),
              dates: said(card.dates),
            },
            table.fields,
          );
          if ("error" in chart) throw new Error(chart.error);
          item = { ...base, type: "chart", tableId: table.id, widget: chart.widget };
        } else throw new Error("type tiene que ser uno de: chart, list, text, button.");
        next.items.push(item);
      }
    }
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

export async function removePage(sql: Sql, ownerId: string, docId: string, ref: string) {
  const design = await readDesign(sql, ownerId, docId);
  const page = findPage(design.pages, ref);
  if (!page)
    return {
      ok: false as const,
      error: `No existe la página «${ref.trim()}».`,
      pages: design.pages.map((item) => item.name),
    };
  return stored(sql, ownerId, docId, {
    ...design,
    pages: design.pages.filter((item) => item !== page),
  });
}

async function stored(sql: Sql, ownerId: string, docId: string, design: AppDesign, page = "") {
  const saved = await saveDesign(sql, ownerId, docId, cleanDesign(design));
  return saved
    ? {
        ok: true as const,
        ...(page ? { page } : {}),
        pages: saved.pages.map((item) => item.name),
      }
    : {
        ok: false as const,
        error: "Alguien cambió la aplicación mientras tanto. Vuelve a leerla con read_app.",
      };
}
