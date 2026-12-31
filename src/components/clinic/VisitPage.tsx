import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { PageHead, Part, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { moment, PLAIN, PRIMARY } from "@/components/modules/text";
import {
  isOpen,
  STATUS_NAMES,
  type Admission as Admitted,
  type EncounterEvent,
} from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { changeClinicEncounter, clinicEncounter } from "@/server/clinic-admission.functions";
import type { InTab } from "./ClinicScreen";
import { VisitFields, type VisitData } from "./forms";
import { Empty, Status } from "./parts";
import { Steps } from "./Steps";
import { aboutOf, nameOf } from "./text";
import { useServices } from "./use-services";

type Read = { admission: Admitted; orgId: string; events: EncounterEvent[] };

/** One admission: what it says, where it is, and what was done in it. */
export function VisitPage({ id, seen, onOpen, onChanged, onTell }: InTab & { id: string }) {
  const registers = useCan(PERMISSION.clinicRegister);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const dirty = useRef(false);
  const load = useCallback(async () => {
    const answer = await clinicEncounter({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: t("Admisión: {0}", { 0: nameOf(answer.admission.patient) }) });
  }, [id, onTell]);
  useEffect(() => {
    // What is being written is not taken away.
    if (registers && !dirty.current) void load();
  }, [load, registers, seen]);
  const onUnsaved = useCallback(
    (change: { dirty: boolean }) => {
      dirty.current = change.dirty;
      onTell(change);
    },
    [onTell],
  );
  if (!registers) return <Empty text={t("No tienes permiso para verlo.")} />;
  if (!read)
    return (
      <div className="p-4 text-sm text-muted">
        {error ? <Problem>{error}</Problem> : t("Cargando…")}
      </div>
    );
  return (
    <VisitForm
      // Another state of it is another form.
      key={read.events[0]?.seq}
      read={read}
      onOpen={onOpen}
      onTell={onUnsaved}
      onAgain={async () => {
        dirty.current = false;
        await load();
        onChanged();
      }}
    />
  );
}

function VisitForm({
  read: { admission, orgId, events },
  onOpen,
  onTell,
  onAgain,
}: {
  read: Read;
  onOpen: (place: string) => void;
  onTell: (change: { dirty: boolean }) => void;
  onAgain: () => Promise<void>;
}) {
  const { id, patient, status, serviceId, kind, reason } = admission;
  const had: VisitData = { serviceId, kind, reason };
  const [data, setData] = useState(had);
  const [failed, setFailed] = useState("");
  const { services, error: unread } = useServices(orgId, serviceId);
  const { busy, error, setError, send } = useSending(() => void onAgain());
  const going = isOpen(status);
  const dirty = JSON.stringify(data) !== JSON.stringify(had);
  useUnsaved(dirty, onTell);
  const times: [string, number | null][] = [
    [t("Llegada"), admission.arrivedAt],
    [t("Inicio"), admission.startedAt],
    [t("Fin"), admission.endedAt],
  ];
  return (
    <form
      data-ui="clinic-visit"
      className="flex h-full flex-col"
      onSubmit={(event) =>
        void send(event, () =>
          changeClinicEncounter({ data: { ...data, id, seq: events[0]!.seq } }),
        )
      }
    >
      <PageHead over={t("Admisión")} title={nameOf(patient)} about={admission.centre}>
        <Status status={status} />
        {dirty ? (
          <>
            <button
              type="button"
              onClick={() => {
                setData(had);
                setError("");
              }}
              className={PLAIN}
            >
              {t("Descartar")}
            </button>
            <button type="submit" disabled={busy} className={PRIMARY}>
              {t("Guardar")}
            </button>
          </>
        ) : (
          <Steps admission={admission} onDone={onAgain} onError={setFailed} />
        )}
      </PageHead>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <Problem>{error || failed || unread}</Problem>
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          <Part title={t("Paciente")}>
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-48 flex-1 text-sm">
                <span className="block font-medium [overflow-wrap:anywhere]">
                  {nameOf(patient)}
                </span>
                <span className="text-xs text-muted">
                  {t("N.º {0}", { 0: patient.number })} · {aboutOf(patient)}
                </span>
              </p>
              <button type="button" onClick={() => onOpen(patient.id)} className={PLAIN}>
                {t("Ver ficha")}
              </button>
            </div>
            <dl className="grid grid-cols-3 gap-3 border-t border-line pt-3 text-sm">
              {times.map(([name, at]) => (
                <div key={name}>
                  <dt className="text-xs text-muted">{name}</dt>
                  <dd>{at === null ? "—" : moment(at)}</dd>
                </div>
              ))}
            </dl>
          </Part>
          <div className="space-y-4">
            <Part title={t("Atención")}>
              <fieldset disabled={!going}>
                <VisitFields
                  services={
                    services ?? [{ id: serviceId, name: admission.service, archived: false }]
                  }
                  data={data}
                  onChange={(change) => setData((now) => ({ ...now, ...change }))}
                />
              </fieldset>
            </Part>
            <Part title={t("Historial")}>
              <ol data-ui="clinic-events" className="space-y-2 text-sm">
                {events.map((one) => (
                  <li key={one.seq} className="flex flex-wrap gap-x-4">
                    <span className="w-36 shrink-0 text-muted">{moment(one.at)}</span>
                    <span className="min-w-28 flex-1">
                      {one.status === "changed"
                        ? t("Datos cambiados")
                        : t(STATUS_NAMES[one.status])}
                    </span>
                    <span className="text-muted [overflow-wrap:anywhere]">{one.actor}</span>
                  </li>
                ))}
              </ol>
            </Part>
          </div>
        </div>
      </div>
    </form>
  );
}
