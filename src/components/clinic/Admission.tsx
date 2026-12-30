import { UserPlus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { Problem } from "@/components/modules/parts";
import { LIST, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { NotRead } from "@/components/ui/NotRead";
import { SearchField } from "@/components/ui/SearchField";
import { Sure } from "@/components/ui/Sure";
import {
  KIND_NAMES,
  STATUS_NAMES,
  type Encounter,
  type EncounterStatus,
  type Patient,
} from "@/domain/clinic";
import { admissionBoard, moveClinicEncounter } from "@/server/clinic-admission.functions";
import { Empty } from "./parts";
import { PatientForm } from "./PatientForm";
import { Patients } from "./Patients";
import { aboutOf, nameOf } from "./text";

type Waiting = Encounter & { patient: Patient };
type Move = Exclude<EncounterStatus, "arrived">;
const EVERY_MS = 30_000;

/** The desk: finding or registering who comes, and who is here now. */
export function Admission({
  orgId,
  seen,
  onOpen,
}: {
  orgId: string;
  seen: number;
  onOpen: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [making, setMaking] = useState(false);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar paciente")}
          className="h-11 min-w-52 flex-1"
        />
        <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
          <UserPlus className="size-4" aria-hidden="true" />
          {t("Nuevo paciente")}
        </button>
      </div>
      {query.trim() ? (
        <Patients orgId={orgId} query={query} seen={seen} onOpen={onOpen} />
      ) : (
        <Board orgId={orgId} seen={seen} onOpen={onOpen} />
      )}
      {making ? (
        <PatientForm
          orgId={orgId}
          onClose={() => setMaking(false)}
          onSaved={(id) => {
            setMaking(false);
            onOpen(id);
          }}
        />
      ) : null}
    </div>
  );
}

function Board({
  orgId,
  seen,
  onOpen,
}: {
  orgId: string;
  seen: number;
  onOpen: (id: string) => void;
}) {
  const [waiting, setWaiting] = useState<Waiting[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [cancelling, setCancelling] = useState<Waiting | null>(null);
  const load = useCallback(async () => {
    const answer = await admissionBoard({ data: { orgId } }).catch(() => null);
    setFailed(!answer?.ok);
    if (answer?.ok) setWaiting(answer.waiting);
  }, [orgId]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [load, seen]);
  const move = async (id: string, status: Move) => {
    setBusy(id);
    const answer = await moveClinicEncounter({ data: { id, status } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    await load();
    setBusy("");
  };
  if (failed && !waiting) return <NotRead onRetry={() => void load()} />;
  if (!waiting) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium">{t("Aquí ahora")}</h2>
      <Problem>{error}</Problem>
      {waiting.length ? (
        <ul data-ui="clinic-board" className={LIST}>
          {waiting.map((one) => (
            <li key={one.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <button
                type="button"
                onClick={() => onOpen(one.patient.id)}
                className="min-w-56 flex-1 text-left text-sm hover:underline"
              >
                <span className="block font-medium [overflow-wrap:anywhere]">
                  {nameOf(one.patient)}
                </span>
                <span className="block text-xs text-muted">
                  {t("N.º {0}", { 0: one.patient.number })} · {aboutOf(one.patient)}
                </span>
                {one.reason ? (
                  <span className="block text-xs [overflow-wrap:anywhere]">{one.reason}</span>
                ) : null}
              </button>
              <span className="w-40 text-xs text-muted">
                <span className={one.kind === "emergency" ? "text-danger" : ""}>
                  {t(KIND_NAMES[one.kind])}
                </span>{" "}
                · {one.service}
                <span className="block">
                  {t(STATUS_NAMES[one.status])} · {moment(one.startedAt ?? one.arrivedAt)}
                </span>
              </span>
              <span className="flex gap-2">
                {one.status === "arrived" ? (
                  <>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => setCancelling(one)}
                      className={PLAIN}
                    >
                      {t("Cancelar")}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== ""}
                      onClick={() => void move(one.id, "in-progress")}
                      className={PRIMARY}
                    >
                      {t("Atender")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== ""}
                    onClick={() => void move(one.id, "finished")}
                    className={PLAIN}
                  >
                    {t("Terminar")}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <Empty text={t("No hay nadie esperando.")} />
      )}
      {cancelling ? (
        <Sure
          title={t("Cancelar la llegada")}
          text={nameOf(cancelling.patient)}
          action={t("Cancelar la llegada")}
          onClose={() => setCancelling(null)}
          onYes={async () => {
            await move(cancelling.id, "cancelled");
            setCancelling(null);
          }}
        />
      ) : null}
    </section>
  );
}
