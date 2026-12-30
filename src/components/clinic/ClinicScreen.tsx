import { PanelLeft } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { Problem } from "@/components/modules/parts";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { ClinicCentre, Patient } from "@/domain/clinic";
import { clinicPatient, clinicReach } from "@/server/clinic.functions";
import { Admission } from "./Admission";
import { Menu } from "./Menu";
import { Empty } from "./parts";
import { PatientPage } from "./PatientPage";
import { Patients } from "./Patients";
import { sectionName, sectionsFor, type SectionId } from "./sections";
import { Services } from "./Services";

/** Salud: the patients of a centre at a time (docs/HIS-DESIGN.md). */
export function ClinicScreen() {
  const [view, setView] = useWindowView("module");
  const wanted = view?.id === "clinic" ? view.place : undefined;
  const can = usePermissions();
  const sections = sectionsFor(can);
  const [picked, setPicked] = useState<SectionId | null>(null);
  // At the desk, who is here; for the rest, the patients.
  const section =
    sections.find((one) => one === picked) ??
    sections.find((one) => one === "admission") ??
    sections[0];
  /** On a narrow window the menu is over the rest, and only when it is asked for. */
  const [menu, setMenu] = useState(false);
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
  const pick = (id: SectionId) => {
    setPicked(id);
    setMenu(false);
    if (wanted) show();
  };
  return (
    <WindowScreen>
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        {orgId && section ? (
          <>
            <button
              type="button"
              aria-expanded={menu}
              onClick={() => setMenu((open) => !open)}
              className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-4 text-sm @3xl:hidden"
            >
              <PanelLeft aria-hidden="true" className="size-4 text-muted" />
              {t(sectionName(section))}
            </button>
            <aside
              data-ui="clinic-menu"
              className={`min-h-0 flex-col border-line bg-surface @3xl:flex @3xl:w-64 @3xl:shrink-0 @3xl:border-r ${menu ? "flex flex-1 @3xl:flex-none" : "hidden"}`}
            >
              {centres && centres.length > 1 ? (
                <Select
                  label={t("Organización")}
                  value={orgId}
                  onChange={setOrgId}
                  className="m-2 text-sm"
                >
                  {centres.map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.name}
                    </option>
                  ))}
                </Select>
              ) : null}
              <div className="min-h-0 flex-1">
                <Menu section={section} can={can} onPick={pick} />
              </div>
            </aside>
          </>
        ) : null}
        <div
          className={`min-h-0 min-w-0 flex-1 overflow-y-auto p-4 @3xl:block @3xl:p-6 ${menu ? "hidden" : ""}`}
        >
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
            ) : section === "admission" ? (
              <Admission key={orgId} orgId={orgId} seen={seen} onOpen={show} />
            ) : section === "services" ? (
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
          </div>
        </div>
      </div>
    </WindowScreen>
  );
}
