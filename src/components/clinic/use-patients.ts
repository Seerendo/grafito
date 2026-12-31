import { useEffect, useRef, useState } from "react";
import type { Patient, PatientOrder } from "@/domain/clinic";
import { clinicPatients } from "@/server/clinic.functions";

/** The patients that match, or all of them when nothing is written; a page at a time. */
export function usePatients(
  orgId: string,
  {
    query,
    order,
    page,
    people,
  }: {
    query: string;
    order?: PatientOrder;
    page?: number;
    /** Everybody, and not only the patients. */
    people?: boolean;
  },
  seen: number,
) {
  const [found, setFound] = useState<{ patients: Patient[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const turn = useRef(0);
  const asked = useRef(query);
  useEffect(() => {
    const mine = ++turn.current;
    // While somebody writes, only the last one is asked for.
    const written = asked.current !== query;
    asked.current = query;
    const wait = setTimeout(
      () =>
        void clinicPatients({ data: { orgId, query, order, page, people } })
          .catch(() => null)
          .then((answer) => {
            if (mine !== turn.current) return;
            setFailed(!answer?.ok);
            if (answer?.ok) setFound(answer);
          }),
      written && query ? 300 : 0,
    );
    return () => clearTimeout(wait);
  }, [orgId, query, order, page, people, seen, again]);
  return { found, failed, retry: () => setAgain((count) => count + 1) };
}
