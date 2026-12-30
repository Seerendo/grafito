import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { Problem } from "@/components/modules/parts";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { ClinicCentre, Patient } from "@/domain/clinic";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import { clinicPatient, clinicReach } from "@/server/clinic.functions";
import { Admission } from "./Admission";
import { Empty } from "./parts";
import { PatientPage } from "./PatientPage";
import { Patients } from "./Patients";
import { Services } from "./Services";

/**
 * The sections of the window: each part of the family adds its own, and it is there for whoever
 * has its permission, which nobody has while the part is off.
 */
const SECTIONS: { id: string; name: string; permission: PermissionKey }[] = [
  { id: "admission", name: "Admisión", permission: PERMISSION.clinicRegister },
  { id: "patients", name: "Pacientes", permission: PERMISSION.clinicUse },
  { id: "setup", name: "Configuración", permission: PERMISSION.clinicManage },
];

/** Salud: the patients of a centre at a time (docs/HIS-DESIGN.md). */
export function ClinicScreen() {
  const [view, setView] = useWindowView("module");
  const wanted = view?.id === "clinic" ? view.place : undefined;
  const can = usePermissions();
  const sections = SECTIONS.filter((one) => can(one.permission));
  const [picked, setPicked] = useState("");
  const section = sections.find((one) => one.id === picked) ?? sections[0];
  const [centres, setCentres] = useState<ClinicCentre[] | null>(null);
  const known = useRef<ClinicCentre[]>([]);
  const ready = centres !== null;
  const [orgId, setOrgId] = useState("");
  const [patient, setPatient] = useState<Patient | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  /** What was changed or asked again: every list reads itself. */
  const [seen, setSeen] = useState(0);
  const again = useCallback(() => setSeen((count) => count + 1), []);
  useWindowRefresh(again);

  useEffect(() => {
    let on = true;
    void clinicReach({ data: {} })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (!answer?.ok) return;
        known.current = answer.centres;
        setCentres(answer.centres);
        setOrgId((had) =>
          answer.centres.some((one) => one.id === had) ? had : (answer.centres[0]?.id ?? ""),
        );
      });
    return () => {
      on = false;
    };
  }, [seen]);

  useEffect(() => {
    // Never the one before under what is asked of the next.
    setPatient((had) => (had?.id === wanted ? had : null));
    if (!wanted || !ready) return;
    let on = true;
    void clinicPatient({ data: { id: wanted } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        setPatient(answer?.ok ? answer.patient : null);
        // One of another institution brings its own centre.
        if (answer?.ok)
          setOrgId((had) =>
            known.current.find((one) => one.id === had)?.institution === answer.institution
              ? had
              : answer.orgId,
          );
      });
    return () => {
      on = false;
    };
  }, [wanted, seen, ready]);

  const show = (place?: string) =>
    setView({ kind: "module", id: "clinic", ...(place ? { place } : {}) });
  return (
    <WindowScreen>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <Problem>{error ? t(error) : ""}</Problem>
          {!centres ? (
            error ? null : (
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            )
          ) : !orgId || !section ? (
            <Empty text={t("No perteneces a ninguna organización con Salud.")} />
          ) : patient && wanted ? (
            <PatientPage
              key={patient.id}
              patient={patient}
              orgId={orgId}
              seen={seen}
              onOpen={show}
              onBack={() => show()}
              onChanged={again}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <nav aria-label={t("Salud")} className="flex flex-1 flex-wrap gap-1">
                  {sections.map((one) => (
                    <button
                      key={one.id}
                      type="button"
                      aria-current={section.id === one.id ? "page" : undefined}
                      onClick={() => {
                        setPicked(one.id);
                        if (wanted) show();
                      }}
                      className={`h-11 rounded-md px-4 text-sm ${section.id === one.id ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}
                    >
                      {t(one.name)}
                    </button>
                  ))}
                </nav>
                {centres.length > 1 ? (
                  <Select
                    label={t("Organización")}
                    value={orgId}
                    onChange={setOrgId}
                    className="w-full text-sm @lg:w-60"
                  >
                    {centres.map((one) => (
                      <option key={one.id} value={one.id}>
                        {one.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </div>
              {section.id === "admission" ? (
                <Admission key={orgId} orgId={orgId} seen={seen} onOpen={show} />
              ) : section.id === "setup" ? (
                <Services key={orgId} orgId={orgId} seen={seen} onChanged={again} />
              ) : (
                <div className="space-y-4">
                  <SearchField
                    value={query}
                    onChange={setQuery}
                    placeholder={t("Buscar paciente")}
                    className="h-11 w-full"
                  />
                  <Patients key={orgId} orgId={orgId} query={query} seen={seen} onOpen={show} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </WindowScreen>
  );
}
