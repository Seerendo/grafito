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
import { aboutOf, nameOf, numberText } from "./text";
import { usePatients } from "./use-patients";

/** Finds somebody by their name, document or number, or registers whoever is not there. */
export function Finder({
  orgId,
  seen,
  query,
  onQuery,
  onChoose,
  onNew,
  people = false,
  except,
}: {
  orgId: string;
  seen: number;
  query: string;
  onQuery: (query: string) => void;
  onChoose: (patient: Patient) => void;
  /** Without it, only who is there. */
  onNew?: () => void;
  /** Everybody, and not only the patients. */
  people?: boolean;
  /** Whoever is not to be chosen. */
  except?: string;
}) {
  const registers = useCan(PERMISSION.clinicRegister);
  const { found, failed, retry } = usePatients(orgId, { query, people }, seen);
  const shown = found?.patients.filter((one) => one.id !== except);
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
          placeholder={people ? t("Buscar persona") : t("Buscar paciente")}
          className="h-11 min-w-48 flex-1"
        />
        {registers && onNew ? (
          <button type="button" onClick={onNew} className={PLAIN}>
            <UserPlus className="size-4" aria-hidden="true" />
            {people ? t("Nueva persona") : t("Nuevo paciente")}
          </button>
        ) : null}
      </div>
      {failed ? (
        <NotRead onRetry={retry} />
      ) : shown?.length ? (
        <ul data-ui="clinic-finder" className={`${LIST} max-h-80 overflow-y-auto`}>
          {shown.map((one) => (
            <li key={one.id}>
              <button
                type="button"
                onClick={() => onChoose(one)}
                className="w-full px-4 py-2.5 text-left text-sm hover:bg-elevated"
              >
                <span className="block font-medium [overflow-wrap:anywhere]">{nameOf(one)}</span>
                <span className="text-xs text-muted">
                  {numberText(one)} · {aboutOf(one)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : found && query.trim() ? (
        <NoMatch
          text={
            people
              ? t("Nadie coincide con la búsqueda.")
              : t("Ningún paciente coincide con la búsqueda.")
          }
          onClear={() => onQuery("")}
        />
      ) : found ? (
        <p role="status" className="text-sm text-muted">
          {people ? t("Todavía no hay personas.") : t("Todavía no hay pacientes.")}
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
          {numberText(patient)} · {aboutOf(patient)}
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
