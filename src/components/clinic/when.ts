import { intl } from "@/app/i18n";
import { DAY_MS, momentIn, partsIn, type Slot } from "@/domain/clinic-agenda";
import { ZONE } from "./use-catalog";

/** How the days and times of the agenda are said, all of them where this browser is. */
const noon = (day: string) => new Date(`${day}T12:00:00`);
export const longDay = (day: string): string =>
  noon(day).toLocaleDateString(intl(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
export const shortDay = (day: string): string =>
  noon(day).toLocaleDateString(intl(), { weekday: "short", day: "numeric", month: "short" });
export const hourOf = (at: number): string =>
  new Date(at).toLocaleTimeString(intl(), { hour: "2-digit", minute: "2-digit" });
export const spanOf = ({ start, minutes }: { start: number; minutes: number }): string =>
  `${hourOf(start)} – ${hourOf(start + minutes * 60_000)}`;

export const dayAt = (at: number): string => partsIn(at, ZONE).day;
export const minuteAt = (at: number): number => partsIn(at, ZONE).minute;
/** From the start of a day until the end of another. */
export const between = (from: string, to: string) => {
  const last = momentIn(to, 0, ZONE);
  // The day after, whatever it lasts.
  return { from: momentIn(from, 0, ZONE), to: momentIn(dayAt(last + 1.5 * DAY_MS), 0, ZONE) };
};

/** What tells a free time from another. */
export const slotKey = (one: Slot) => `${one.start}:${one.professionalId}`;
