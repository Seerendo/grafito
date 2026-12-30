import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { LIST } from "@/components/modules/text";
import { NotRead } from "@/components/ui/NotRead";
import type { Patient } from "@/domain/clinic";
import { clinicPatients } from "@/server/clinic.functions";
import { Empty } from "./parts";
import { aboutOf, nameOf } from "./text";

/** The patients that match, or the last ones when nothing is written. */
export function Patients({
  orgId,
  query,
  seen,
  onOpen,
}: {
  orgId: string;
  query: string;
  seen: number;
  onOpen: (id: string) => void;
}) {
  const [found, setFound] = useState<{ patients: Patient[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    // While somebody writes, only the last one is asked for.
    const wait = setTimeout(
      () =>
        void clinicPatients({ data: { orgId, query } })
          .catch(() => null)
          .then((answer) => {
            if (mine !== turn.current) return;
            setFailed(!answer?.ok);
            if (answer?.ok) setFound(answer);
          }),
      query ? 300 : 0,
    );
    return () => clearTimeout(wait);
  }, [orgId, query, seen, again]);
  if (failed) return <NotRead onRetry={() => setAgain((count) => count + 1)} />;
  if (!found) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (!found.patients.length)
    return <Empty text={query.trim() ? t("No hay ninguno.") : t("Todavía no hay pacientes.")} />;
  return (
    <div className="space-y-2">
      <ul data-ui="clinic-patients" className={LIST}>
        {found.patients.map((patient) => (
          <li key={patient.id}>
            <button
              type="button"
              onClick={() => onOpen(patient.id)}
              className="flex w-full items-center gap-4 px-4 py-3 text-left text-sm hover:bg-elevated"
            >
              <span className="w-16 shrink-0 font-mono text-xs text-muted">{patient.number}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium [overflow-wrap:anywhere]">
                  {nameOf(patient)}
                </span>
                <span className="text-xs text-muted">{aboutOf(patient)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {found.more && query.trim() ? (
        <p className="text-xs text-muted">{t("Hay más. Escribe algo más para encontrarlo.")}</p>
      ) : null}
    </div>
  );
}
