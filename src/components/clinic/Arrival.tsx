import { useRef, useState } from "react";
import { t } from "@/app/i18n";
import { FormPage } from "@/components/modules/FormPage";
import { Part, Problem } from "@/components/modules/parts";
import { toFirstWrong, useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PRIMARY } from "@/components/modules/text";
import type { Patient } from "@/domain/clinic";
import { uuid } from "@/lib/uuid";
import { recordClinicArrival } from "@/server/clinic-admission.functions";
import type { InTab } from "./ClinicScreen";
import { Chosen, Finder } from "./Finder";
import { VisitFields, type VisitData } from "./forms";
import { useCatalog } from "./use-catalog";
import { useRegistering } from "./use-registering";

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
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(uuid);
  const [patient, setPatient] = useState<Patient | null>(known ?? null);
  const [query, setQuery] = useState("");
  const [data, setData] = useState<VisitData>({ serviceId: "", kind: "ambulatory", reason: "" });
  const [tried, setTried] = useState(false);
  const catalog = useCatalog(orgId, seen);
  const services = catalog.choices("service");
  // The only one there is needs no choosing.
  const serviceId = data.serviceId || (services?.length === 1 ? services[0]!.id : "");
  const { busy, error, setError, send } = useSending(() => onMade(id));
  const registering = useRegistering(orgId, {
    onChosen: setPatient,
    onError: setError,
    onChanged,
  });
  const dirty = Boolean(data.reason || data.serviceId || patient?.id !== known?.id);
  useUnsaved(dirty || registering.dirty, onTell);
  return (
    <>
      {registering.page}
      <div className={registering.page ? "hidden" : "h-full"}>
        <FormPage
          name="clinic-arrival"
          title={t("Nueva admisión")}
          dirty={dirty}
          onBack={onBack}
          error={error || catalog.error}
          foot={
            <button type="submit" disabled={busy} className={PRIMARY}>
              {t("Registrar")}
            </button>
          }
          onSubmit={(event) => {
            if (!patient || !serviceId) {
              setTried(true);
              return toFirstWrong(box.current);
            }
            void send(event, () =>
              recordClinicArrival({
                data: { ...data, serviceId, id, orgId, patientId: patient.id },
              }),
            );
          }}
        >
          <div ref={box} className="max-w-5xl space-y-4">
            <Part title={t("Paciente")}>
              {patient ? (
                <Chosen
                  patient={patient}
                  onOpen={() => onOpen(patient.id)}
                  onChange={() => setPatient(null)}
                />
              ) : (
                <>
                  <Problem>{tried ? t("Elige un paciente.") : ""}</Problem>
                  <Finder
                    orgId={orgId}
                    seen={seen}
                    query={query}
                    onQuery={setQuery}
                    onChoose={setPatient}
                    onNew={() => registering.begin(query)}
                  />
                </>
              )}
            </Part>
            <Part title={t("Servicio y motivo")}>
              <VisitFields
                catalog={catalog}
                data={{ ...data, serviceId }}
                error={tried && !serviceId ? t("Elige un servicio.") : undefined}
                onChange={(change) => setData((had) => ({ ...had, ...change }))}
              />
            </Part>
          </div>
        </FormPage>
      </div>
    </>
  );
}
