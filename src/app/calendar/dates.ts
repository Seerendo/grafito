import { intl } from "@/app/i18n";

/** Days and hours as the person's computer shows them (the calendar and the mail's agenda). */

/** «year» is the list of a whole year: it is reached by choosing one, not from the switch. */
export type Mode = "day" | "week" | "month" | "list" | "year";

export const MODES: { id: Mode; label: string }[] = [
  { id: "day", label: "Día" },
  { id: "week", label: "Semana" },
  { id: "month", label: "Mes" },
  { id: "list", label: "Lista" },
];

export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Weeks start on Monday. */
export function startOfWeek(date: Date): Date {
  return addDays(startOfDay(date), -((date.getDay() + 6) % 7));
}

export function dateKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function fromKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}

/** Whole days from one date to another, whatever the clocks do in between. */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000);
}

export function time(ms: number): string {
  return new Date(ms).toLocaleTimeString(intl(), { hour: "2-digit", minute: "2-digit" });
}

/** «09:30», as an input of type time takes it. */
export function clock(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function at(day: string, hour: string): number {
  const [hours, minutes] = hour.split(":").map(Number);
  const date = fromKey(day);
  date.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  return date.getTime();
}

export type Range = { from: Date; to: Date; days: number };

/** The days a view shows. */
export function rangeOf(mode: Mode, anchor: Date, sizes: { week?: number; list?: number } = {}) {
  const span = (from: Date, days: number): Range => ({ from, to: addDays(from, days), days });
  if (mode === "day") return span(startOfDay(anchor), 1);
  // On a phone the week is a few days from the one chosen.
  if (mode === "week")
    return sizes.week && sizes.week < 7
      ? span(startOfDay(anchor), sizes.week)
      : span(startOfWeek(anchor), 7);
  if (mode === "year") {
    const first = new Date(anchor.getFullYear(), 0, 1);
    return span(first, daysBetween(first, new Date(anchor.getFullYear() + 1, 0, 1)));
  }
  if (mode === "list") return span(startOfWeek(anchor), sizes.list ?? 28);
  const first = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  const end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);
  return span(first, Math.ceil(daysBetween(first, end) / 7) * 7);
}

/** The date a step forwards or back leads to. */
export function step(mode: Mode, anchor: Date, by: number, days: number): Date {
  if (mode !== "month" && mode !== "year") return addDays(anchor, by * days);
  const months = mode === "year" ? by * 12 : by;
  const first = new Date(anchor.getFullYear(), anchor.getMonth() + months, 1);
  const size = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(anchor.getDate(), size));
}

export function titleOf(mode: Mode, anchor: Date, range: Range): string {
  if (mode === "year") return String(anchor.getFullYear());
  if (mode === "month")
    return anchor.toLocaleDateString(intl(), { month: "long", year: "numeric" });
  if (mode === "day") return anchor.toLocaleDateString(intl(), { dateStyle: "full" });
  return new Intl.DateTimeFormat(intl(), {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).formatRange(range.from, addDays(range.to, -1));
}
