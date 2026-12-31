import { UserPlus } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { LIST, PLAIN } from "@/components/modules/text";
import { NotRead } from "@/components/ui/NotRead";
import { SearchField } from "@/components/ui/SearchField";
import type { Patient } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { NoMatch } from "./parts";
import { aboutOf, nameOf } from "./text";
import { usePatients } from "./use-patients";

/** Finds a patient by their name, document or number, or registers whoever is not there. */
export function Finder({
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
  const registers = useCan(PERMISSION.clinicRegister);
  const { found, failed, retry } = usePatients(orgId, { query }, seen);
  const box = useRef<HTMLDivElement>(null);
  /** The arrows go from what is written to the ones that were found, and back. */
  const keys = (event: KeyboardEvent) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      // What was found is looked at before it is chosen.
      event.preventDefault();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = [...box.current!.querySelectorAll<HTMLElement>("input, li button")];
    const next =
      stops[stops.indexOf(event.target as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div ref={box} data-finds onKeyDown={keys} className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <SearchField
          value={query}
          onChange={onQuery}
          placeholder={t("Buscar paciente")}
          className="h-11 min-w-48 flex-1"
        />
        {registers ? (
          <button type="button" onClick={onNew} className={PLAIN}>
            <UserPlus className="size-4" aria-hidden="true" />
            {t("Nuevo paciente")}
          </button>
        ) : null}
      </div>
      {failed ? (
        <NotRead onRetry={retry} />
      ) : found?.patients.length ? (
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
      ) : found && query.trim() ? (
        <NoMatch
          text={t("Ningún paciente coincide con la búsqueda.")}
          onClear={() => onQuery("")}
        />
      ) : found ? (
        <p role="status" className="text-sm text-muted">
          {t("Todavía no hay pacientes.")}
        </p>
      ) : null}
    </div>
  );
}

/** The one that was chosen. */
export function Chosen({
  patient,
  onOpen,
  onChange,
}: {
  patient: Patient;
  onOpen?: () => void;
  onChange?: () => void;
}) {
  return (
    <div data-ui="clinic-chosen" className="flex flex-wrap items-center gap-3">
      <p className="min-w-48 flex-1 text-sm">
        <span className="block font-medium [overflow-wrap:anywhere]">{nameOf(patient)}</span>
        <span className="text-xs text-muted">
          {t("N.º {0}", { 0: patient.number })} · {aboutOf(patient)}
        </span>
      </p>
      {onOpen ? (
        <button type="button" onClick={onOpen} className={PLAIN}>
          {t("Ver ficha")}
        </button>
      ) : null}
      {onChange ? (
        <button type="button" onClick={onChange} className={PLAIN}>
          {t("Cambiar")}
        </button>
      ) : null}
    </div>
  );
}
