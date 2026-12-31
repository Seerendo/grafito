import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Part, Problem } from "@/components/modules/parts";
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
import { Empty, Facts, History, Status } from "./parts";
import { Chosen } from "./Finder";
import { Steps } from "./Steps";
import { nameOf } from "./text";
import { useCatalog } from "./use-catalog";

type Read = { admission: Admitted; orgId: string; events: EncounterEvent[] };

/** One admission: what it says, where it is, and what was done in it. */
export function VisitPage({ id, seen, onOpen, onChanged, onTell }: InTab & { id: string }) {
  const registers = useCan(PERMISSION.clinicRegister);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const [pane, setPane] = useState("visit");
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
      pane={pane}
      onPane={setPane}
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
  pane,
  onPane,
  onOpen,
  onTell,
  onAgain,
}: {
  read: Read;
  pane: string;
  onPane: (pane: string) => void;
  onOpen: (place: string) => void;
  onTell: (change: { dirty: boolean }) => void;
  onAgain: () => Promise<void>;
}) {
  const { id, patient, status, serviceId, kind, reason } = admission;
  const had: VisitData = { serviceId, kind, reason };
  const [data, setData] = useState(had);
  const [failed, setFailed] = useState("");
  const catalog = useCatalog(orgId);
  const { busy, error, setError, send } = useSending(() => void onAgain());
  const going = isOpen(status);
  const dirty = JSON.stringify(data) !== JSON.stringify(had);
  useUnsaved(dirty, onTell);
  const times: [string, number | null][] = [
    [t("Llegada"), admission.arrivedAt],
    [t("Inicio"), admission.startedAt],
    [t("Fin"), admission.endedAt],
  ];
  const panes: Pane[] = [
    {
      id: "visit",
      name: t("Admisión"),
      show: () => (
        <div className="max-w-5xl space-y-4">
          <Part title={t("Servicio y motivo")}>
            <fieldset disabled={!going} className="min-w-0">
              <VisitFields
                catalog={catalog}
                had={serviceId}
                data={data}
                disabled={!going}
                onChange={(change) => setData((now) => ({ ...now, ...change }))}
              />
            </fieldset>
          </Part>
          <Part title={t("Tiempos")}>
            <Facts
              of={[
                ...times.map(([name, at]) => [name, at === null ? "—" : moment(at)] as const),
                [t("Organización"), admission.centre],
              ]}
            />
          </Part>
        </div>
      ),
    },
    {
      id: "patient",
      name: t("Paciente"),
      show: () => (
        <div className="max-w-5xl">
          <Part title={t("Paciente")}>
            <Chosen patient={patient} onOpen={() => onOpen(patient.id)} />
          </Part>
        </div>
      ),
    },
    {
      id: "history",
      name: t("Historial"),
      show: () => (
        <div className="max-w-5xl">
          <Part title={t("Historial")}>
            <History
              name="clinic-events"
              of={events.map((one) => ({
                ...one,
                what: t(one.status === "changed" ? "Datos cambiados" : STATUS_NAMES[one.status]),
              }))}
            />
          </Part>
        </div>
      ),
    },
  ];
  return (
    <FormPage
      name="clinic-visit"
      title={nameOf(patient)}
      panes={<PaneStrip label={t("Admisión")} panes={panes} current={pane} onChange={onPane} />}
      dirty={dirty}
      error={error || failed || catalog.error}
      aside={
        <>
          <span className="self-center">
            <Status status={status} />
          </span>
          {dirty ? null : <Steps admission={admission} onDone={onAgain} onError={setFailed} />}
        </>
      }
      cancel={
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
      }
      foot={
        dirty ? (
          <button type="submit" disabled={busy} className={PRIMARY}>
            {t("Guardar")}
          </button>
        ) : null
      }
      onSubmit={(event) => {
        if (dirty)
          void send(event, () =>
            changeClinicEncounter({ data: { ...data, id, seq: events[0]!.seq } }),
          );
      }}
    >
      <PaneBody panes={panes} current={pane} />
    </FormPage>
  );
}
