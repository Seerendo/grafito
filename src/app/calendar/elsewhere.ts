import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ownColor } from "@/app/calendar/entry";
import { chosenFirst } from "@/app/calendar/saves";
import { askPlace, type Failed } from "@/app/elsewhere";
import {
  asksFor,
  CALENDAR_PATH,
  CALENDAR_WAIT_MS,
  calendarAnswer,
  type CalendarAnswer,
  outsideId,
  type RemoteCalendar,
  type RemoteEvent,
} from "@/domain/federation/calendars";
import { calendarPreference } from "@/server/calendar.functions";
import { lookAt, placesToLook } from "@/server/visits.functions";

/**
 * The calendars that the person has at the instances they chose to see here
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 6.3). This browser asks each one for the days on screen;
 * the server of here only signs a pass. What comes stays in this window, and goes with it.
 */

export type LookPlace = Awaited<ReturnType<typeof placesToLook>>[number];
export type OutsideCalendar = RemoteCalendar & { key: string; shown: boolean };
export type OutsidePlace = {
  place: LookPlace;
  /** Null while it never answered. */
  calendars: OutsideCalendar[] | null;
  /** Why what is seen is not of now, if something failed. */
  failed: Failed | null;
  asking: boolean;
  more: boolean;
};
export type OutsideEvent = { place: LookPlace; calendar: OutsideCalendar; event: RemoteEvent };

export const colorOutside = (calendar: OutsideCalendar) => calendar.color || ownColor(calendar.key);

/** Going from one week to the next fast asks once. */
const STILL_MS = 250;
const POLL_MS = 120_000;
const KEPT = 40;

type Said = CalendarAnswer & { failed: Failed | null };

async function lookThere(
  place: LookPlace,
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<CalendarAnswer | Failed> {
  const all: CalendarAnswer = { calendars: [], events: [], more: false };
  // One after another: what lasts over two parts comes in both.
  const known = new Set<string>();
  for (const body of asksFor(from, to)) {
    const said = await askPlace(
      place,
      {
        kind: "calendar",
        path: CALENDAR_PATH,
        body,
        waitMs: CALENDAR_WAIT_MS,
        read: calendarAnswer.parse,
      },
      signal,
    );
    if (!said.ok) return said.why;
    all.calendars = said.answer.calendars;
    all.more ||= said.answer.more;
    for (const event of said.answer.events) {
      const id = `${event.id}:${event.occurrence ?? ""}`;
      if (!known.has(id)) all.events.push(event);
      known.add(id);
    }
  }
  return all;
}

export function useCalendarsElsewhere(from: number, to: number) {
  const [places, setPlaces] = useState<LookPlace[]>([]);
  const [said, setSaid] = useState<Record<string, Said>>({});
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const cache = useRef(new Map<string, CalendarAnswer>());
  const running = useRef<AbortController | null>(null);
  const key = `${from}-${to}`;

  const [{ read, save }] = useState(chosenFirst);
  const readPlaces = useCallback(
    () =>
      read(
        () => placesToLook().catch(() => null),
        (found) => {
          if (found) setPlaces(found);
        },
      ),
    [read],
  );
  useEffect(() => {
    void readPlaces();
  }, [readPlaces]);

  const on = useMemo(() => places.filter((place) => place.on), [places]);
  // A color or a box changes `places`, and is not a reason to ask again.
  const latest = useRef(on);
  latest.current = on;
  const which = on.map((place) => place.id).join();

  const load = useCallback(async () => {
    running.current?.abort();
    const control = new AbortController();
    running.current = control;
    const { signal } = control;
    const now = latest.current;
    setAsking(new Set(now.map((place) => place.id)));
    await Promise.all(
      now.map(async (place) => {
        const answer = await lookThere(place, from, to, signal);
        if (signal.aborted) return;
        if (typeof answer !== "string") {
          if (cache.current.size > KEPT) cache.current.clear();
          cache.current.set(`${place.id} ${key}`, answer);
        } else if (answer === "refused") {
          // They are theirs no more: nothing of it stays on screen.
          for (const kept of [...cache.current.keys()])
            if (kept.startsWith(place.id)) cache.current.delete(kept);
        }
        setSaid((known) => ({
          ...known,
          [place.id]:
            typeof answer !== "string"
              ? { ...answer, failed: null }
              : {
                  ...(answer === "refused" || !known[place.id]
                    ? { calendars: [], events: [], more: false }
                    : known[place.id]!),
                  failed: answer,
                },
        }));
        setAsking((ids) => new Set([...ids].filter((id) => id !== place.id)));
      }),
    );
  }, [from, to, key]);

  useEffect(() => {
    if (!which) return;
    // What was seen of these days before is shown while it is asked.
    setSaid((known) =>
      Object.fromEntries(
        which.split(",").flatMap((id): [string, Said][] => {
          const kept = cache.current.get(`${id} ${key}`);
          if (kept) return [[id, { ...kept, failed: null }]];
          return known[id] ? [[id, { ...known[id], events: [], more: false }]] : [];
        }),
      ),
    );
    const again = () => {
      if (document.visibilityState === "visible") void load();
    };
    const still = setTimeout(() => void load(), STILL_MS);
    const timer = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => {
      clearTimeout(still);
      clearInterval(timer);
      window.removeEventListener("focus", again);
      running.current?.abort();
    };
  }, [load, which, key]);

  const { shown, events } = useMemo(() => {
    const events: OutsideEvent[] = [];
    const shown = places.map((place): OutsidePlace => {
      const known = place.on ? said[place.id] : undefined;
      const calendars =
        known?.calendars.map((one): OutsideCalendar => {
          const chosen = place.chosen[one.id];
          return {
            ...one,
            key: outsideId(place.id, one.id),
            color: chosen?.color || one.color,
            shown: chosen?.shown ?? true,
          };
        }) ?? null;
      const seen = new Map(calendars?.filter((one) => one.shown).map((one) => [one.id, one]));
      for (const event of known?.events ?? []) {
        const calendar = seen.get(event.calendar);
        if (calendar) events.push({ place, calendar, event });
      }
      return {
        place,
        calendars,
        failed: known?.failed ?? null,
        asking: asking.has(place.id),
        more: known?.more ?? false,
      };
    });
    return { shown, events };
  }, [places, said, asking]);

  /** See the calendars of an instance here, or no more. Says why not, or "". */
  const choose = async (place: LookPlace, see: boolean): Promise<string> => {
    const answer = await lookAt({ data: { instance: place.id, on: see } }).catch(() => null);
    if (!see) {
      for (const kept of [...cache.current.keys()])
        if (kept.startsWith(place.id)) cache.current.delete(kept);
      setSaid(({ [place.id]: _, ...rest }) => rest);
    }
    await readPlaces();
    return answer?.ok ? "" : (answer?.error ?? "No se pudo guardar.");
  };
  /** Show or hide one of them, on screen at once. */
  const show = async (place: LookPlace, calendar: OutsideCalendar, see: boolean) => {
    setPlaces((all) =>
      all.map((one) =>
        one.id === place.id
          ? {
              ...one,
              chosen: {
                ...one.chosen,
                [calendar.id]: { color: one.chosen[calendar.id]?.color ?? "", shown: see },
              },
            }
          : one,
      ),
    );
    await save(
      () => calendarPreference({ data: { id: calendar.key, shown: see } }).catch(() => null),
      readPlaces,
    );
  };
  const reload = useCallback(async () => {
    await Promise.all([readPlaces(), load()]);
  }, [readPlaces, load]);
  return { places: shown, events, choose, show, reload };
}
export type CalendarsElsewhere = ReturnType<typeof useCalendarsElsewhere>;

/** Its page there, at a day. In another tab, with the account of here. */
export function openCalendarThere(place: LookPlace, calendar: string, day?: string): void {
  const query = new URLSearchParams({ home: place.home, calendar, ...(day ? { day } : {}) });
  window.open(`${place.url}/federation/open?${query}`, "_blank", "noopener");
}
