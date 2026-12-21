import { dateKey } from "@/app/calendar/dates";
import { useDesktopWindows } from "@/app/desktop-windows";
import { intl, t } from "@/app/i18n";
import { refKey, type CellRef } from "@/domain/vault/table";
import type { WindowView } from "@/domain/vault/windows";
import type { CellLabels, EventWhen, RefChoice } from "@/server/table-refs";

/** What the references of a table say on screen, with the names the server gave. */

/** An event's day and hour, short enough for a cell. */
export function eventWhen(event: EventWhen): string {
  const day: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  if (event.allDay) return new Date(`${event.startDate}T00:00:00`).toLocaleDateString(intl(), day);
  return new Date(event.start).toLocaleString(intl(), {
    ...day,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function refText(fieldId: string, ref: CellRef, { labels, events }: CellLabels): string {
  const key = refKey(fieldId, ref);
  const label = labels[key];
  // One that was deleted and one this person may not see read the same.
  if (label === undefined) return "rowId" in ref ? t("(sin nombre)") : t("(no disponible)");
  const event = events[key];
  return event ? `${label} · ${eventWhen(event)}` : label;
}

/** The names of what a search found, joined to those already known. */
export function withChoices(known: CellLabels, fieldId: string, choices: RefChoice[]): CellLabels {
  const labels = { ...known.labels };
  const events = { ...known.events };
  for (const choice of choices) {
    const key = refKey(fieldId, choice.ref);
    labels[key] = choice.label;
    if (choice.when) events[key] = choice.when;
  }
  return { labels, events };
}

/** The calendar on the day of an event. */
export function openEventDay(event: EventWhen): void {
  const date = event.allDay ? event.startDate : dateKey(new Date(event.start));
  const view: WindowView = { kind: "calendar", view: "day", date };
  const windows = useDesktopWindows.getState();
  windows.setView(windows.open(view), view);
}
