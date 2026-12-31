import { useCallback, useEffect, useRef, useState } from "react";
import { chosenFirst } from "@/app/calendar/saves";
import { useCan } from "@/app/permissions";
import type { Appointment } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicCalendarShow, clinicInCalendar } from "@/server/clinic-appointments.functions";

/** The appointments of Salud in the calendar: read apart, and not even asked for without Citas. */

export type ClinicCalendar = { id: string; name: string; shown: boolean };
type Said = { calendars: ClinicCalendar[]; appointments: Appointment[]; more: boolean };
const POLL_MS = 120_000;
const NONE: Said = { calendars: [], appointments: [], more: false };
const CHANGED = "grafito:clinic-changed";
/** What Salud changed is seen at once in a calendar that is open. */
export const tellClinicChanged = () => window.dispatchEvent(new Event(CHANGED));

export function useClinicAppointments(from: number, to: number) {
  // Nobody has it while the module is off.
  const on = useCan(PERMISSION.clinicAppoint);
  const [said, setSaid] = useState<Said>(NONE);
  const [{ read, save }] = useState(chosenFirst);
  const load = useCallback(async () => {
    if (!on) return setSaid(NONE);
    await read(
      () => clinicInCalendar({ data: { from, to } }).catch(() => null),
      (answer) => {
        // Without the server, what is on screen stays.
        if (answer) setSaid(answer.ok ? answer : NONE);
      },
    );
  }, [on, read, from, to]);
  // The days on screen may be others when it is saved.
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    void load();
    if (!on) return;
    const again = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    window.addEventListener(CHANGED, again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      window.removeEventListener(CHANGED, again);
    };
  }, [on, load]);
  const show = async (orgId: string, shown: boolean): Promise<string> => {
    setSaid((now) => ({
      ...now,
      calendars: now.calendars.map((one) => (one.id === orgId ? { ...one, shown } : one)),
    }));
    const answer = await save(
      () => clinicCalendarShow({ data: { orgId, shown } }).catch(() => null),
      () => latest.current(),
    );
    return answer?.ok ? "" : (answer?.error ?? "No se pudo guardar.");
  };
  return { ...said, show, reload: load };
}
