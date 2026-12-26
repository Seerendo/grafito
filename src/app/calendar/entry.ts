import type { CSSProperties, ReactNode } from "react";
import { addDays, dateKey, fromKey } from "./dates";

/**
 * What the calendar views draw (components/calendar/views.tsx): the calendar's own events and
 * reminders, those of the mail accounts and the mail waiting to go out, all in one shape.
 */
export type Entry = {
  key: string;
  title: string;
  color: string;
  allDay: boolean;
  start: number;
  end: number;
  /** For an all-day entry: its days, the end not included. */
  startDate: string;
  endDate: string;
  /** Place, or whoever wrote it: what follows the hour. */
  detail?: string;
  look?: "plain" | "tentative" | "declined" | "unanswered" | "done";
  /** Drawn before the title. */
  mark?: ReactNode;
  /** Drawn after it. */
  icons?: ReactNode;
  /** It may be dragged to another time. */
  movable?: boolean;
  /** A moment, not a stretch of time. */
  point?: boolean;
  /** The account's answer, for the mail's agenda. */
  answer?: string;
};

export const PALETTE = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
  "#f97316",
  "#6366f1",
  "#14b8a6",
  "#a16207",
];

/** Its color by default: always the same one for the same calendar. */
export function ownColor(id: string): string {
  let sum = 0;
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[sum % PALETTE.length]!;
}

const mix = (color: string, share: number) =>
  `color-mix(in oklab, ${color} ${share}%, var(--color-surface))`;

/** Tinted with its calendar's color over the theme's own surface: it reads in all of them. */
export function entryStyle(entry: Pick<Entry, "color" | "look">): CSSProperties {
  const { color, look } = entry;
  if (look === "declined") return { background: mix(color, 14), opacity: 0.6 };
  if (look === "done") return { background: mix(color, 16), opacity: 0.7 };
  if (look === "tentative")
    return {
      background: `repeating-linear-gradient(135deg, ${mix(color, 32)} 0 6px, ${mix(color, 16)} 6px 12px)`,
    };
  if (look === "unanswered")
    return {
      outline: `1px dashed ${color}`,
      outlineOffset: "-1px",
      background: "var(--color-surface)",
    };
  return { background: mix(color, 30) };
}

/** Its first and last day on screen, both included. */
export function daysOf(entry: Entry): { first: string; last: string } {
  if (entry.allDay)
    return { first: entry.startDate, last: dateKey(addDays(fromKey(entry.endDate), -1)) };
  const first = dateKey(new Date(entry.start));
  // Until midnight is not the next day.
  const last = dateKey(new Date(Math.max(entry.start, entry.end - 1)));
  return { first, last };
}

export function covers(entry: Entry, key: string): boolean {
  const { first, last } = daysOf(entry);
  return key >= first && key <= last;
}

/** All day, or a whole day or more: it goes in the strip on top, not among the hours. */
export function isLong(entry: Entry): boolean {
  return entry.allDay || entry.end - entry.start >= 86_400_000;
}
