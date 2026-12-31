import { UserPlus } from "lucide-react";
import { useCallback, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { PageHead, Part, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import { SearchField } from "@/components/ui/SearchField";
import type { Patient, PatientData } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { uuid } from "@/lib/uuid";
import { clinicPatient } from "@/server/clinic.functions";
import { recordClinicArrival } from "@/server/clinic-admission.functions";
import type { InTab } from "./ClinicScreen";
import { VisitFields, type VisitData } from "./forms";
import { NewPatient } from "./PatientForm";
import { aboutOf, nameOf } from "./text";
import { useServices } from "./use-services";
import { usePatients } from "./use-patients";

/** A new admission: who comes, looked for or registered here, and what for. */
export function Arrival({
  patient: known,
  orgId,
  seen,
  onOpen,
  onBack,
  onMade,
  onChanged,
  onTell,
}: Pick<InTab, "orgId" | "seen" | "onOpen" | "onChanged" | "onTell"> & {
  /** Opened from one of them. */
  patient?: Patient;
  onBack: () => void;
  onMade: (id: string) => void;
}) {
  const manages = useCan(PERMISSION.clinicManage);
  const [id] = useState(uuid);
  const [patient, setPatient] = useState<Patient | null>(known ?? null);
  const [query, setQuery] = useState("");
  /** Registering whoever is not there; what is written here stays. */
  const [registering, setRegistering] = useState(false);
  const [data, setData] = useState<VisitData>({ serviceId: "", kind: "ambulatory", reason: "" });
  const { services, error: unread } = useServices(orgId);
  const serviceId = services?.some((one) => one.id === data.serviceId)
    ? data.serviceId
    : (services?.[0]?.id ?? "");
  const { busy, error, setError, send } = useSending(() => onMade(id));
  const dirty = Boolean(data.reason || patient?.id !== known?.id);
  const [inside, setInside] = useState(false);
  const tellInside = useCallback((change: { dirty: boolean }) => setInside(change.dirty), []);
  useUnsaved(dirty || inside, onTell);
  if (registering)
    return (
      <NewPatient
        orgId={orgId}
        start={startOf(query)}
        onBack={() => setRegistering(false)}
        onTell={tellInside}
        onSaved={(made) => {
          setRegistering(false);
          onChanged();
          void clinicPatient({ data: { id: made } })
            .catch(() => null)
            .then((answer) => {
              if (answer?.ok) setPatient(answer.patient);
              setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
            });
        }}
      />
    );
  const save = (event: FormEvent) =>
    void send(event, () =>
      recordClinicArrival({ data: { ...data, serviceId, id, orgId, patientId: patient!.id } }),
    );
  return (
    <form data-ui="clinic-arrival" onSubmit={save} className="flex h-full flex-col">
      <PageHead title={t("Nueva admisión")} dirty={dirty} onBack={onBack}>
        <button type="submit" disabled={busy || !patient || !serviceId} className={PRIMARY}>
          {t("Registrar")}
        </button>
      </PageHead>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <Problem>{error || unread}</Problem>
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          <Part title={t("Paciente")}>
            {patient ? (
              <div data-ui="clinic-chosen" className="flex flex-wrap items-center gap-3">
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
                <button type="button" onClick={() => setPatient(null)} className={PLAIN}>
                  {t("Cambiar")}
                </button>
              </div>
            ) : (
              <Finder
                orgId={orgId}
                seen={seen}
                query={query}
                onQuery={setQuery}
                onChoose={setPatient}
                onNew={() => setRegistering(true)}
              />
            )}
          </Part>
          <Part title={t("Atención")}>
            {services && !services.length ? (
              <div className="space-y-3">
                <p className="text-sm text-muted">{t("Todavía no hay servicios.")}</p>
                {manages ? (
                  <button type="button" onClick={() => onOpen("services")} className={PLAIN}>
                    {t("Servicios")}
                  </button>
                ) : null}
              </div>
            ) : (
              <VisitFields
                services={services ?? []}
                data={{ ...data, serviceId }}
                onChange={(change) => setData((had) => ({ ...had, ...change }))}
              />
            )}
          </Part>
        </div>
      </div>
    </form>
  );
}

/** What was looked for and is not there begins the new one. */
const startOf = (query: string): Partial<PatientData> => {
  const text = query.trim();
  if (/\d/.test(text)) return { documents: [{ type: "national", number: text.slice(0, 40) }] };
  const [given = "", ...family] = text.split(/\s+/);
  return { given, family: family.join(" ") };
};

function Finder({
  orgId,
  seen,
  query,
  onQuery,
  onChoose,
  onNew,
}: {
  orgId: string;
  seen: number;
  query: string;
  onQuery: (query: string) => void;
  onChoose: (patient: Patient) => void;
  onNew: () => void;
}) {
  const { found } = usePatients(orgId, { query }, seen);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <SearchField
          value={query}
          onChange={onQuery}
          placeholder={t("Buscar paciente")}
          className="h-11 min-w-48 flex-1"
        />
        <button type="button" onClick={onNew} className={PLAIN}>
          <UserPlus className="size-4" aria-hidden="true" />
          {t("Nuevo paciente")}
        </button>
      </div>
      {found?.patients.length ? (
        <ul data-ui="clinic-finder" className={`${LIST} max-h-80 overflow-y-auto`}>
          {found.patients.map((one) => (
            <li key={one.id}>
              <button
                type="button"
                onClick={() => onChoose(one)}
                className="w-full px-4 py-2.5 text-left text-sm hover:bg-elevated"
              >
                <span className="block font-medium [overflow-wrap:anywhere]">{nameOf(one)}</span>
                <span className="text-xs text-muted">
                  {t("N.º {0}", { 0: one.number })} · {aboutOf(one)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : found ? (
        <p className="text-sm text-muted">
          {query.trim() ? t("No hay ninguno.") : t("Todavía no hay pacientes.")}
        </p>
      ) : null}
    </>
  );
}
