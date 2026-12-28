import { useCallback, useEffect, useRef, useState } from "react";
import { chosenFirst } from "@/app/calendar/saves";
import { onPlansChanged } from "@/app/calls/plans";
import type { PlannedCall } from "@/domain/call-plans";
import { callsCalendarShow, callsInCalendar } from "@/server/calls.functions";

/** The planned video calls in the calendar: read apart, and nothing without the extension. */

/** `shown`: null when the calls are not for them. */
type Said = { shown: boolean | null; calls: PlannedCall[] };
const POLL_MS = 120_000;
const NONE: Said = { shown: null, calls: [] };

export function usePlannedCalls(from: number, to: number) {
  const [said, setSaid] = useState<Said>(NONE);
  const [{ read, save }] = useState(chosenFirst);
  const load = useCallback(
    () =>
      read(
        () => callsInCalendar({ data: { from, to } }).catch(() => null),
        (answer) => {
          // Without the server, what is on screen stays.
          if (answer) setSaid(answer.ok ? answer : NONE);
        },
      ),
    [read, from, to],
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
    const stop = onPlansChanged(again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      stop();
    };
  }, [load]);
  const show = async (shown: boolean): Promise<string> => {
    setSaid((now) => ({ ...now, shown }));
    const answer = await save(
      () => callsCalendarShow({ data: { shown } }).catch(() => null),
      () => latest.current(),
    );
    return answer?.ok ? "" : (answer?.error ?? "No se pudo guardar.");
  };
  return { shown: said.shown, calls: said.shown ? said.calls : [], show, reload: load };
}
