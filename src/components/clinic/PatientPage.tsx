import { ArrowLeft, LogIn, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { LIST, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import {
  ACCESS_NAMES,
  DOCUMENT_NAMES,
  KIND_NAMES,
  SEX_NAMES,
  STATUS_NAMES,
  type ClinicAccess,
  type Encounter,
  type Patient,
} from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { clinicAccesses } from "@/server/clinic.functions";
import { patientEncounters } from "@/server/clinic-admission.functions";
import { ArrivalForm } from "./forms";
import { PatientForm } from "./PatientForm";
import { ageText, dayOf, nameOf } from "./text";

/** One patient: who they are, always on top, and when they came. */
export function PatientPage({
  patient,
  orgId,
  seen,
  onOpen,
  onBack,
  onChanged,
}: {
  patient: Patient;
  orgId: string;
  seen: number;
  onOpen: (id: string) => void;
  onBack: () => void;
  onChanged: () => void;
}) {
  const registers = useCan(PERMISSION.clinicRegister);
  const supervises = useCan(PERMISSION.clinicSupervise);
  const [open, setOpen] = useState<"edit" | "arrival" | null>(null);
  const done = () => {
    setOpen(null);
    onChanged();
  };
  const facts: [string, string][] = [
    ...patient.documents.map((one): [string, string] => [t(DOCUMENT_NAMES[one.type]), one.number]),
    [t("Teléfono"), patient.phone],
    [t("Correo electrónico"), patient.email],
    [t("Dirección"), patient.address],
    [
      t("A quién avisar"),
      [patient.contactName, patient.contactRelation, patient.contactPhone]
        .filter(Boolean)
        .join(" · "),
    ],
  ];
  return (
    <div data-ui="clinic-patient" className="space-y-5">
      <button type="button" onClick={onBack} className={PLAIN}>
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("Volver")}
      </button>
      <header className="sticky top-0 z-10 flex flex-wrap items-end justify-between gap-3 border-b border-line bg-surface py-3">
        <div className="min-w-0">
          <p className="font-mono text-xs text-muted">{t("N.º {0}", { 0: patient.number })}</p>
          <h2 className="font-serif text-2xl [overflow-wrap:anywhere]">{nameOf(patient)}</h2>
          <p className="text-sm text-muted">
            {[
              ageText(patient),
              t(SEX_NAMES[patient.sex]),
              ...(patient.born ? [dayOf(patient.born)] : []),
              ...(patient.unidentified ? [t("Sin identificar")] : []),
            ].join(" · ")}
          </p>
        </div>
        {registers ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOpen("edit")} className={PLAIN}>
              <Pencil className="size-4" aria-hidden="true" />
              {t("Editar")}
            </button>
            <button type="button" onClick={() => setOpen("arrival")} className={PRIMARY}>
              <LogIn className="size-4" aria-hidden="true" />
              {t("Registrar llegada")}
            </button>
          </div>
        ) : null}
      </header>
      <dl className="grid gap-x-6 gap-y-3 text-sm @lg:grid-cols-2">
        {facts
          .filter(([, value]) => value)
          .map(([name, value], index) => (
            <div key={index}>
              <dt className="text-xs text-muted">{name}</dt>
              <dd className="[overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
      </dl>
      {registers ? <Visits patientId={patient.id} seen={seen} /> : null}
      {supervises ? <Accesses patientId={patient.id} seen={seen} /> : null}
      {open === "edit" ? (
        <PatientForm
          orgId={orgId}
          patient={patient}
          onClose={() => setOpen(null)}
          onSaved={(id) => {
            done();
            if (id !== patient.id) onOpen(id);
          }}
        />
      ) : open === "arrival" ? (
        <ArrivalForm orgId={orgId} patient={patient} onClose={() => setOpen(null)} onSaved={done} />
      ) : null}
    </div>
  );
}

function Visits({ patientId, seen }: { patientId: string; seen: number }) {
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
      <h3 className="text-sm font-medium">{t("Atenciones")}</h3>
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !list ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : list.length ? (
        <ul data-ui="clinic-visits" className={LIST}>
          {list.map((one) => (
            <li key={one.id} className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span className="w-36 shrink-0 text-muted">{moment(one.arrivedAt)}</span>
              <span className="min-w-40 flex-1 [overflow-wrap:anywhere]">
                {t(KIND_NAMES[one.kind])} · {one.service} · {one.centre}
                {one.reason ? <span className="block text-xs text-muted">{one.reason}</span> : null}
              </span>
              <span className="text-muted">{t(STATUS_NAMES[one.status])}</span>
            </li>
          ))}
        </ul>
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
