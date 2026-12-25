import type { Sql } from "@/lib/db";
import { foldText } from "@/domain/search-text";
import {
  cellRefs,
  isEventRef,
  isMultiple,
  isRefType,
  isRowRef,
  isUserRef,
  refKey,
  type CellRef,
  type CellValue,
  type EventRef,
  type TableField,
  type TableRow,
} from "@/domain/vault/table";
import { computeFormulas } from "@/domain/vault/formula";
import { CalendarError, calendarFor, listCalendars } from "./calendar";
import { readEvents, referencedEvents, searchEvents, type CalendarEvent } from "./calendar-events";
import { readFields, safeJson } from "./table-fields";
import { sightOf } from "./guests.ts";

/**
 * What the cells that hold only ids point to: rows of another table, people and calendar events.
 * Of a person, their name and nothing else. Of a table or an event, only what whoever asks can
 * open by themselves: sharing a table shares neither.
 */

export type Viewer = {
  userId: string;
  /** Whether they can open another table; without it, any of this vault. */
  reads?: (tableId: string) => Promise<boolean>;
  /** Whether their role has the calendar. */
  calendar: boolean;
};

/** When an event is; its title goes with the other labels. */
export type EventWhen = Pick<
  CalendarEvent,
  "kind" | "allDay" | "start" | "end" | "startDate" | "endDate"
>;

export type CellLabels = { labels: Record<string, string>; events: Record<string, EventWhen> };

const SEPARATOR = "\u001f";
const CHOICES = 40;
const UPCOMING_MS = 90 * 24 * 60 * 60_000;

/** Columns whose value is a text of its own, so another table can show it. */
function showable(field: TableField): boolean {
  return !["link", "file", "relation", "user", "event", "checkbox"].includes(field.type);
}

/** The column of the related table that a relation shows: the chosen one, or its first text. */
function shownField(fields: TableField[], chosen?: string | null): TableField | undefined {
  return (
    fields.find((field) => field.id === chosen && showable(field)) ??
    fields.find((field) => field.type === "text" || field.type === "select") ??
    fields.find(showable)
  );
}

function rowLabel(fields: TableField[], shown: TableField | undefined, raw: unknown): string {
  const cells = ((typeof raw === "string" ? safeJson(raw) : raw) ?? {}) as Record<
    string,
    CellValue
  >;
  if (!shown) return "Fila";
  const value =
    shown.type === "formula" ? computeFormulas(fields, cells).values[shown.id] : cells[shown.id];
  return value === null || value === undefined || Array.isArray(value) ? "Fila" : String(value);
}

const when = (event: CalendarEvent): EventWhen => ({
  kind: event.kind,
  allDay: event.allDay,
  start: event.start,
  end: event.end,
  startDate: event.startDate,
  endDate: event.endDate,
});

async function mayRead(sql: Sql, userId: string, calendarId: string): Promise<boolean> {
  try {
    await calendarFor(sql, userId, calendarId, "read");
    return true;
  } catch (error) {
    if (error instanceof CalendarError) return false;
    throw error;
  }
}

export async function cellLabels(
  sql: Sql,
  ownerId: string,
  fields: TableField[],
  rows: Pick<TableRow, "cells">[],
  viewer: Viewer,
): Promise<CellLabels> {
  const labels: Record<string, string> = {};
  const events: Record<string, EventWhen> = {};
  const people = new Set<string>();
  const wantedEvents = new Map<string, EventRef>();
  for (const field of fields) {
    if (field.type !== "relation" && field.type !== "user" && field.type !== "event") continue;
    const byTable = new Map<string, Set<string>>();
    for (const row of rows) {
      for (const ref of cellRefs(row.cells[field.id])) {
        if (isUserRef(ref)) people.add(ref.userId);
        else if (isEventRef(ref)) wantedEvents.set(refKey(field.id, ref), ref);
        else if (isRowRef(ref))
          byTable.set(ref.tableId, (byTable.get(ref.tableId) ?? new Set()).add(ref.rowId));
      }
    }
    for (const [tableId, ids] of byTable) {
      if (viewer.reads && !(await viewer.reads(tableId))) continue;
      const targetFields = await readFields(sql, ownerId, tableId);
      const shown = shownField(targetFields, field.shownFieldId);
      const found = await sql<{ id: string; cells: unknown }>`
        select id, cells from data_row
        where owner_id = ${ownerId} and doc_id = ${tableId} and not deleted
          and id = any(string_to_array(${[...ids].join(SEPARATOR)}, ${SEPARATOR}))
      `;
      for (const row of found) {
        const key = refKey(field.id, { tableId, rowId: row.id });
        labels[key] = rowLabel(targetFields, shown, row.cells);
      }
    }
  }
  if (people.size > 0) {
    const found = await sql<{ id: string; name: string | null }>`
      select id, name from "user"
      where id = any(string_to_array(${[...people].join(SEPARATOR)}, ${SEPARATOR}))
        and id not in (select owner_id from workspace)
    `;
    for (const row of found)
      labels[refKey("", { userId: row.id })] = row.name?.trim() || "Sin nombre";
  }
  if (wantedEvents.size > 0 && viewer.calendar) {
    const keys = [...wantedEvents.keys()];
    const found = await referencedEvents(sql, [...wantedEvents.values()]);
    const open = new Map<string, boolean>();
    for (const [index, event] of found.entries()) {
      if (!event) continue;
      const { calendarId } = event;
      if (!open.has(calendarId))
        open.set(calendarId, await mayRead(sql, viewer.userId, calendarId));
      if (!open.get(calendarId)) continue;
      labels[keys[index]!] = event.title;
      events[keys[index]!] = when(event);
    }
  }
  return { labels, events };
}

export type RefChoice = { ref: CellRef; label: string; when?: EventWhen };

/** Rows of the related table whose shown column holds the text. */
export async function rowChoices(
  sql: Sql,
  ownerId: string,
  tableId: string,
  shownFieldId: string | null,
  query: string,
): Promise<RefChoice[]> {
  const fields = await readFields(sql, ownerId, tableId);
  const shown = shownField(fields, shownFieldId);
  const rows = await sql<{ id: string; cells: unknown }>`
    select id, cells from data_row
    where owner_id = ${ownerId} and doc_id = ${tableId} and not deleted
    order by position
  `;
  const needle = foldText(query.trim());
  const exact: RefChoice[] = [];
  const others: RefChoice[] = [];
  for (const row of rows) {
    const label = rowLabel(fields, shown, row.cells);
    const text = foldText(label);
    if (needle && !text.includes(needle)) continue;
    const choice = { ref: { tableId, rowId: row.id }, label };
    if (needle && text === needle) exact.push(choice);
    else if (others.length < CHOICES) others.push(choice);
    if (!needle && others.length >= CHOICES) break;
  }
  return [...exact, ...others].slice(0, CHOICES);
}

/** Columns of a table that a relation to it can show. */
export async function shownColumns(
  sql: Sql,
  ownerId: string,
  tableId: string,
): Promise<{ id: string; name: string }[]> {
  return (await readFields(sql, ownerId, tableId))
    .filter(showable)
    .map((field) => ({ id: field.id, name: field.name }));
}

const escaped = (term: string) => term.replace(/[\\%_]/g, "\\$&");

async function peopleLike(sql: Sql, like: string): Promise<RefChoice[]> {
  const rows = await sql<{ id: string; name: string | null }>`
    select u.id, u.name from "user" u
    where lower(u.name) like ${like} and u.id not in (select owner_id from workspace)
      and (exists (select 1 from app_user_role r where r.user_id = u.id)
        or exists (select 1 from app_admin a where a.user_id = u.id))
    order by u.name limit ${CHOICES}
  `;
  return rows.map((row) => ({ ref: { userId: row.id }, label: row.name?.trim() || "Sin nombre" }));
}

/**
 * People by a piece of their name: from two letters, so the whole list is never given. Neither
 * their login nor their email leaves the server.
 */
export async function personChoices(sql: Sql, userId: string, query: string): Promise<RefChoice[]> {
  const term = query.trim().toLowerCase();
  if (term.length < 2) return [];
  const found = await peopleLike(sql, `%${escaped(term)}%`);
  const sight = await sightOf(sql, userId);
  return found.filter((one) => !sight || ("userId" in one.ref && sight.people.has(one.ref.userId)));
}

/** Events of the person's calendars: those with the text, or the next ones without it. */
export async function eventChoices(sql: Sql, userId: string, query: string): Promise<RefChoice[]> {
  const ids = (await listCalendars(sql, userId)).map((calendar) => calendar.id);
  const now = Date.now();
  const found =
    query.trim().length >= 2
      ? await searchEvents(sql, ids, query, CHOICES)
      : (await readEvents(sql, ids, now, now + UPCOMING_MS)).events.slice(0, CHOICES);
  return found.map((event) => ({
    ref: { eventId: event.id, occurrence: event.occurrence },
    label: event.title,
    when: when(event),
  }));
}

/**
 * A value written by name (REST, MCP): a person or a row by what the cell shows, an event by its
 * id. A column of several values takes a list, or names separated by commas. Anything else is
 * left as it came.
 */
export async function namedValue(
  sql: Sql,
  ownerId: string,
  field: TableField,
  value: unknown,
  viewer: Viewer,
): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  if (!isRefType(field.type)) return { ok: true, value };
  const names = Array.isArray(value)
    ? value
    : typeof value === "string" && value.trim()
      ? [value]
      : null;
  if (!names) return { ok: true, value };
  const refs: CellRef[] = [];
  for (const item of names) {
    if (typeof item !== "string") {
      refs.push(item as CellRef);
      continue;
    }
    if (!item.trim()) continue;
    const whole = await namedRef(sql, ownerId, field, item.trim(), viewer);
    if (whole.ok) {
      refs.push(whole.ref);
      continue;
    }
    // A name of its own may hold a comma: only when it is not found is it read as a list.
    const parts = item
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (!isMultiple(field) || parts.length < 2) return whole;
    for (const part of parts) {
      const one = await namedRef(sql, ownerId, field, part, viewer);
      if (!one.ok) return one;
      refs.push(one.ref);
    }
  }
  return { ok: true, value: refs };
}

/** One person, row or event by the text a cell shows of it. */
async function namedRef(
  sql: Sql,
  ownerId: string,
  field: TableField,
  text: string,
  viewer: Viewer,
): Promise<{ ok: true; ref: CellRef } | { ok: false; error: string }> {
  if (field.type === "event") return { ok: true, ref: { eventId: text, occurrence: null } };
  let found: RefChoice[] = [];
  if (field.type === "user") found = await peopleLike(sql, escaped(text.toLowerCase()));
  else if (field.relatedTableId && (!viewer.reads || (await viewer.reads(field.relatedTableId)))) {
    const shown = field.shownFieldId ?? null;
    const rows = await rowChoices(sql, ownerId, field.relatedTableId, shown, text);
    found = rows.filter((row) => foldText(row.label) === foldText(text));
  }
  if (found.length === 0) return { ok: false, error: `«${text}» no está en «${field.name}».` };
  if (found.length > 1) return { ok: false, error: `Hay más de un «${text}» en «${field.name}».` };
  return { ok: true, ref: found[0]!.ref };
}
