import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDays, dateKey, fromKey } from "@/app/calendar/dates";
import { chosenFirst } from "@/app/calendar/saves";
import { workCalendarShow, workInCalendar } from "@/server/links.functions";
import type { WorkCalendar, WorkDate } from "@/server/projects/work-calendar";

/** The dates of the projects in the calendar: read apart, and nothing without the extension. */

export type ShownWork = { date: WorkDate; calendar: WorkCalendar };
type Said = { calendars: WorkCalendar[]; dates: WorkDate[]; more: boolean };

const POLL_MS = 120_000;
const NONE: Said = { calendars: [], dates: [], more: false };

/** What each kind is called, before its title. */
export const WORK_KIND: Record<WorkDate["kind"], string> = {
  package: "Paquete",
  milestone: "Hito",
  deadline: "Fecha límite",
  sprint: "Sprint",
  version: "Versión",
};

export function useWorkDates(from: number, to: number) {
  const [said, setSaid] = useState<Said>(NONE);
  const [{ read, save }] = useState(chosenFirst);
  const first = dateKey(new Date(from));
  // The end is the midnight of the day after.
  const last = dateKey(new Date(to - 1));
  const load = useCallback(
    () =>
      read(
        () => workInCalendar({ data: { from: first, to: last } }).catch(() => null),
        (answer) => {
          // Not theirs any more, or turned off: nothing of it stays on screen. Without the server,
          // it does.
          if (answer) setSaid(answer.ok ? answer : NONE);
        },
      ),
    [read, first, last],
  );
  // The days on screen may be others when it is saved.
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    const timer = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [load]);
  const show = async (calendar: WorkCalendar, shown: boolean): Promise<string> => {
    setSaid((now) => ({
      ...now,
      calendars: now.calendars.map((one) => (one.id === calendar.id ? { ...one, shown } : one)),
    }));
    const answer = await save(
      () => workCalendarShow({ data: { id: calendar.id, shown } }).catch(() => null),
      () => latest.current(),
    );
    return answer?.ok ? "" : (answer?.error ?? "No se pudo guardar.");
  };
  const dates = useMemo(() => {
    const shown = new Map(said.calendars.filter((one) => one.shown).map((one) => [one.id, one]));
    return said.dates.flatMap((date): ShownWork[] => {
      const calendar = shown.get(date.calendarId);
      return calendar ? [{ date, calendar }] : [];
    });
  }, [said]);
  return { calendars: said.calendars, more: said.more, dates, show, reload: load };
}
export type WorkDates = ReturnType<typeof useWorkDates>;

/** As the calendar keeps whole days: with the end not included. */
export const asDays = ({ start, end }: { start: string; end: string }) => {
  const after = addDays(fromKey(end), 1);
  return {
    kind: "event" as const,
    allDay: true,
    start: fromKey(start).getTime(),
    end: after.getTime(),
    startDate: start,
    endDate: dateKey(after),
  };
};
