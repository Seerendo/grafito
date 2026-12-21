import { create } from "zustand";
import { calendarAlerts } from "@/server/calendar.functions";
import type { CalendarEvent } from "@/server/calendar-events";
import type { ScheduledView } from "@/server/mail/scheduled";

/**
 * Alerts of the calendar in an open window: it asks every ten minutes for those of the next
 * quarter of an hour and tells each one when its time comes, so the server is asked little and
 * the alert is on time. Until when they were told is kept in this browser, so opening Grafito
 * again tells what was missed and never repeats one.
 */

export type Notice =
  | { key: string; kind: "event"; event: CalendarEvent }
  | { key: string; kind: "failed"; message: ScheduledView };

export const useCalendarNotices = create<{ notices: Notice[] }>(() => ({ notices: [] }));

const EVERY_MS = 10 * 60_000;
const STORE = "grafito.calendar-alerts:";

let owner = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const told = new Set<string>();

function toldUntil(): number {
  try {
    return Number(localStorage.getItem(STORE + owner)) || Date.now();
  } catch {
    return Date.now();
  }
}

function keep(until: number): void {
  try {
    localStorage.setItem(STORE + owner, String(Math.max(until, toldUntil())));
  } catch {
    // Without storage, a reload may tell one again.
  }
}

function tell(notice: Notice, title: string): void {
  if (told.has(notice.key)) return;
  told.add(notice.key);
  useCalendarNotices.setState((state) => ({ notices: [...state.notices.slice(-4), notice] }));
  // Behind other windows, the system tells it too, when the person allowed it.
  if (
    document.visibilityState === "hidden" &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  )
    try {
      new Notification(title, { tag: notice.key });
    } catch {
      // Some phones only allow it from a service worker.
    }
}

export function dismissNotice(key: string): void {
  useCalendarNotices.setState((state) => ({
    notices: state.notices.filter((item) => item.key !== key),
  }));
}

async function ask(): Promise<void> {
  const mine = ++run;
  clearTimeout(timer);
  const answer = await calendarAlerts({ data: { from: toldUntil() + 1 } }).catch(() => null);
  if (mine !== run) return;
  timer = setTimeout(() => void ask(), EVERY_MS);
  if (!answer) return;
  // Asked again, the list is the one that counts: what was deleted or moved is not told.
  for (const pending of waiting.values()) clearTimeout(pending);
  waiting.clear();
  for (const message of answer.failures)
    tell({ key: `mail:${message.id}`, kind: "failed", message }, message.subject);
  const now = Date.now();
  for (const { at, event } of answer.alerts) {
    const key = `${event.id}:${event.occurrence ?? ""}:${at}`;
    const go = () => {
      waiting.delete(key);
      tell({ key, kind: "event", event }, event.title);
      keep(at);
    };
    if (at <= now) go();
    else waiting.set(key, setTimeout(go, at - now));
  }
  keep(now);
}

/** Something changed in the calendar: its alerts may be others. */
export function pokeAlerts(): void {
  if (owner) void ask();
}

export function startAlerts(person: string): () => void {
  owner = person;
  void ask();
  // A computer that slept wakes with its timers late.
  const awake = () => {
    if (document.visibilityState === "visible") void ask();
  };
  document.addEventListener("visibilitychange", awake);
  return () => {
    run += 1;
    owner = "";
    clearTimeout(timer);
    for (const pending of waiting.values()) clearTimeout(pending);
    waiting.clear();
    document.removeEventListener("visibilitychange", awake);
    useCalendarNotices.setState({ notices: [] });
  };
}

/** Signing out of a computer that is not one's own: nothing pending, nothing kept in it. */
export function forgetAlerts(userId: string): void {
  run++;
  clearTimeout(timer);
  for (const pending of waiting.values()) clearTimeout(pending);
  waiting.clear();
  told.clear();
  useCalendarNotices.setState({ notices: [] });
  localStorage.removeItem(STORE + userId);
}
