import { intl, t } from "@/app/i18n";
import { DAY_MS, dayNumber } from "@/domain/calendar/time";
import type { DaySpan, GanttZoom, LinkType, Tick } from "@/domain/projects/gantt";
import type { GanttLink, GanttRow } from "./types";

const formats = new Map<string, Intl.DateTimeFormat>();

/** Making a format is slow, and a scroll writes hundreds of dates. */
function written(day: number, name: string, options: Intl.DateTimeFormatOptions): string {
  const key = `${intl()} ${name}`;
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(intl(), { ...options, timeZone: "UTC" });
    formats.set(key, found);
  }
  return found.format(day * DAY_MS);
}

export function dateText(date: string | null): string {
  if (date === null) return "";
  return written(dayNumber(date), "date", { day: "numeric", month: "short", year: "numeric" });
}

export function spanText(span: DaySpan): string {
  return `${dateText(span.start)} – ${dateText(span.finish)}`;
}

/** Whole texts: a «T{0}» in the dictionary would match any text that begins with a T. */
const QUARTERS = ["T1", "T2", "T3", "T4"] as const;

export function tickText(tick: Tick, top: boolean): string {
  switch (tick.unit) {
    case "day":
      return written(tick.day, "day", { day: "numeric" });
    case "week":
      return written(tick.day, "week", { day: "numeric", month: "short" });
    case "month":
      return top
        ? written(tick.day, "month", { month: "long", year: "numeric" })
        : written(tick.day, "short", { month: "short" });
    case "quarter":
      return t(QUARTERS[Math.floor(new Date(tick.day * DAY_MS).getUTCMonth() / 3)]!);
    case "year":
      return written(tick.day, "year", { year: "numeric" });
  }
}

export function zoomText(zoom: GanttZoom): string {
  switch (zoom) {
    case "day":
      return t("Día");
    case "week":
      return t("Semana");
    case "month":
      return t("Mes");
    case "quarter":
      return t("Trimestre");
    case "year":
      return t("Año");
  }
}

export function linkTypeText(type: LinkType): string {
  switch (type) {
    case "FS":
      return t("Empieza cuando la otra termina");
    case "SS":
      return t("Empieza cuando la otra empieza");
    case "FF":
      return t("Termina cuando la otra termina");
    case "SF":
      return t("Termina cuando la otra empieza");
  }
}

const SHORT: Readonly<Record<LinkType, string>> = { FS: "FC", SS: "CC", FF: "FF", SF: "CF" };

/** «WEB-12 FC +2 d»: the package it depends on, how, and the days between. */
export function linkText(link: GanttLink, from: GanttRow | undefined): string {
  const parts = [from?.code ?? t("Otro paquete"), t(SHORT[link.type])];
  if (link.lag !== 0) {
    const days = `${link.lag > 0 ? "+" : "−"}${Math.abs(link.lag)}`;
    parts.push(link.lagUnit === "working" ? `${days} d` : t("{0} d naturales", { 0: days }));
  }
  return parts.join(" ");
}

/** Its finish, or its deadline, went by. */
export function isLate(row: GanttRow, today: string): boolean {
  if (row.done || row.finish === null) return false;
  return row.finish < today || (row.deadline !== null && row.finish > row.deadline);
}

/** What the marks beside a bar say, in words. */
export function stateText(row: GanttRow, today: string): string {
  const said: string[] = [];
  if (row.done) said.push(t("Terminado"));
  if (row.blocked) said.push(t("Bloqueado"));
  if (isLate(row, today)) said.push(t("Atrasado"));
  if (row.kind === "milestone") said.push(t("Hito"));
  return said.join(", ");
}

/** How long it is, in working days; without a working calendar, in those of the calendar. */
export function daysText(row: GanttRow): string {
  if (row.days === null) {
    const span = spanOf(row);
    if (!span) return "";
    const days = dayNumber(span.finish) - dayNumber(span.start) + 1;
    return days === 1
      ? t("Duración: 1 día natural")
      : t("Duración: {0} días naturales", { 0: days });
  }
  return row.days === 1 ? t("Duración: 1 día") : t("Duración: {0} días", { 0: row.days });
}

export function progressText(row: GanttRow): string {
  return row.progress === null ? "" : t("Avance: {0} %", { 0: row.progress });
}

/** The dates of a row that has the two. */
export function spanOf(row: GanttRow): DaySpan | null {
  return row.start !== null && row.finish !== null
    ? { start: row.start, finish: row.finish }
    : null;
}
