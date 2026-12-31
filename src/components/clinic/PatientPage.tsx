import { ClipboardPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { DataTable } from "@/components/modules/DataTable";
import { PageHead, Problem } from "@/components/modules/parts";
import { LIST, moment, PRIMARY } from "@/components/modules/text";
import {
  ACCESS_NAMES,
  KIND_NAMES,
  SEX_NAMES,
  type ClinicAccess,
  type Encounter,
  type Patient,
} from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { clinicAccesses, clinicPatient } from "@/server/clinic.functions";
import { patientEncounters } from "@/server/clinic-admission.functions";
import { Arrival } from "./Arrival";
import type { InTab } from "./ClinicScreen";
import { Status } from "./parts";
import { PatientEditor } from "./PatientForm";
import { visitPlace } from "./sections";
import { ageText, dayOf, nameOf } from "./text";

type Read = { patient: Patient; institution: string; orgId: string };

/** One patient, in the form it is changed with, and under it when they came. */
export function PatientPage({
  id,
  orgId: chosen,
  centres,
  seen,
  asked,
  onOpen,
  onSwap,
  onChanged,
  onTell,
}: InTab & { id: string }) {
  const registers = useCan(PERMISSION.clinicRegister);
  const supervises = useCan(PERMISSION.clinicSupervise);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  /** Being admitted, in the place of their form. */
  const [coming, setComing] = useState(false);
  const dirty = useRef(false);
  const load = useCallback(async () => {
    const answer = await clinicPatient({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: nameOf(answer.patient) });
  }, [id, onTell]);
  useEffect(() => {
    // What is being written is not taken away.
    if (!dirty.current) void load();
  }, [load, asked]);
  const onUnsaved = useCallback(
    (change: { dirty: boolean }) => {
      dirty.current = change.dirty;
      onTell(change);
    },
    [onTell],
  );
  if (!read)
    return (
      <div className="p-4 text-sm text-muted">
        {error ? <Problem>{error}</Problem> : t("Cargando…")}
      </div>
    );
  const { patient, institution } = read;
  // One of another institution is of its own centre.
  const orgId =
    centres.find((one) => one.id === chosen)?.institution === institution ? chosen : read.orgId;
  if (coming)
    return (
      <Arrival
        patient={patient}
        orgId={orgId}
        seen={seen}
        onOpen={onOpen}
        onChanged={onChanged}
        onTell={onTell}
        onBack={() => setComing(false)}
        onMade={(made) => {
          setComing(false);
          onChanged();
          onOpen(visitPlace(made));
        }}
      />
    );
  return (
    <div data-ui="clinic-patient" className="h-full">
      <PatientEditor
        key={patient.version}
        orgId={orgId}
        patient={patient}
        locked={!registers}
        onTell={onUnsaved}
        onSaved={(now) => {
          dirty.current = false;
          onChanged();
          // Their document was of somebody else.
          if (now === id) void load();
          else onSwap(now);
        }}
        header={(actions) => (
          <PageHead
            over={t("N.º {0}", { 0: patient.number })}
            title={nameOf(patient)}
            about={[
              ageText(patient),
              t(SEX_NAMES[patient.sex]),
              ...(patient.born ? [dayOf(patient.born)] : []),
              ...(patient.unidentified ? [t("Sin identificar")] : []),
            ].join(" · ")}
          >
            {actions ??
              (registers ? (
                <button type="button" onClick={() => setComing(true)} className={PRIMARY}>
                  <ClipboardPlus className="size-4" aria-hidden="true" />
                  {t("Nueva admisión")}
                </button>
              ) : null)}
          </PageHead>
        )}
      >
        <Problem>{error}</Problem>
        {registers ? <Visits patientId={id} seen={seen} onOpen={onOpen} /> : null}
        {supervises ? <Accesses patientId={id} seen={seen} /> : null}
      </PatientEditor>
    </div>
  );
}

function Visits({
  patientId,
  seen,
  onOpen,
}: {
  patientId: string;
  seen: number;
  onOpen: (place: string) => void;
}) {
  const [list, setList] = useState<Encounter[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void patientEncounters({ data: { id: patientId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setList(answer.encounters);
      });
    return () => {
      on = false;
    };
  }, [patientId, seen]);
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{t("Admisiones")}</h3>
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !list ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : list.length ? (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <DataTable
            name="clinic-visits"
            label={t("Admisiones")}
            columns={[
              { id: "arrived", name: "Llegada", cell: (one) => moment(one.arrivedAt) },
              { id: "kind", name: "Tipo de atención", cell: (one) => t(KIND_NAMES[one.kind]) },
              { id: "service", name: "Servicio", cell: (one) => one.service },
              { id: "centre", name: "Organización", cell: (one) => one.centre },
              { id: "reason", name: "Motivo", cell: (one) => one.reason, long: true },
              { id: "status", name: "Estado", cell: (one) => <Status status={one.status} /> },
            ]}
            rows={list}
            keyOf={(one) => one.id}
            onOpen={(one) => onOpen(visitPlace(one.id))}
          />
        </div>
      ) : (
        <p className="text-sm text-muted">{t("Todavía no ha venido.")}</p>
      )}
    </section>
  );
}

function Accesses({ patientId, seen }: { patientId: string; seen: number }) {
  const [list, setList] = useState<ClinicAccess[] | null>(null);
  useEffect(() => {
    let on = true;
    void clinicAccesses({ data: { id: patientId } })
      .catch(() => null)
      .then((answer) => {
        if (on && answer?.ok) setList(answer.accesses);
      });
    return () => {
      on = false;
    };
  }, [patientId, seen]);
  if (!list) return null;
  return (
    <details data-ui="clinic-accesses" className="text-sm">
      <summary className="min-h-11 cursor-pointer content-center font-medium">
        {t("Quién ha visto sus datos")}
      </summary>
      <ul className={LIST}>
        {list.map((one) => (
          <li key={one.seq} className="flex flex-wrap gap-x-4 px-4 py-2">
            <span className="w-36 shrink-0 text-muted">{moment(one.at)}</span>
            <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{one.actor}</span>
            <span className="text-muted">{t(ACCESS_NAMES[one.action] ?? one.action)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
