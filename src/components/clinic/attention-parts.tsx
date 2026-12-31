import { X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { DayInput, ROW } from "@/components/modules/fields";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { addDays } from "@/domain/clinic-agenda";
import type { Named } from "@/domain/clinic-nursing";
import { momentOf } from "./nursing-draft";
import { today } from "./text";
import type { Catalog } from "./use-catalog";
import { TimeInput } from "./Vitals";

/** What the forms of nursing and of the physicians have in common. */

export const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
  >
    <X className="size-4" aria-hidden="true" />
  </button>
);

export type WhereDraft = {
  day: string;
  from: string;
  /** Empty while it is not over. */
  to: string;
  outside: boolean;
  placeId: string;
};
/** When it was, and what is wrong with that. */
export function useTimes(draft: WhereDraft, had: WhereDraft) {
  const [badDay, setBadDay] = useState(false);
  const start = momentOf(draft.day, draft.from);
  const end = draft.to ? momentOf(draft.day, draft.to) : null;
  const wrong = {
    day: badDay
      ? t("Escribe la fecha como día/mes/año.")
      : draft.day > today()
        ? t("Ese día todavía no llega.")
        : draft.day !== had.day && draft.day < addDays(today(), -3)
          ? t("Solo se registra lo de los últimos tres días.")
          : "",
    from: start === null ? t("Escribe la hora.") : "",
    to:
      !draft.to && draft.day < today()
        ? t("Escribe la hora.")
        : start !== null && (end ?? Date.now()) < start
          ? t("El fin es anterior al inicio.")
          : end !== null && end > Date.now() + 60_000
            ? t("Esa hora todavía no llega.")
            : "",
  };
  return { start, end, badDay, setBadDay, wrong, bad: Object.values(wrong).some(Boolean) };
}

/** Where and when somebody was attended. */
export function WherePart({
  draft,
  had,
  times,
  catalog,
  error,
  onChange,
}: {
  draft: WhereDraft;
  had: WhereDraft;
  times: ReturnType<typeof useTimes>;
  catalog: Catalog;
  /** What is said when the place is missing. */
  error: string;
  onChange: (change: Partial<WhereDraft>) => void;
}) {
  return (
    <Part title={t("Lugar de atención")}>
      <div className={ROW}>
        <Pick
          label={t("Tipo de atención")}
          required
          choices={[
            { id: "in", name: t("En el centro") },
            { id: "out", name: t("Fuera del centro") },
          ]}
          value={draft.outside ? "out" : "in"}
          onChange={(one) => one && onChange({ outside: one === "out" })}
        />
        {draft.outside ? (
          <Pick
            label={t("Lugar")}
            required
            choices={catalog.choices("place", had.placeId)}
            value={draft.placeId}
            onChange={(placeId) => onChange({ placeId })}
            onMake={catalog.make("place")}
            error={error}
          />
        ) : null}
        <DayInput
          label={t("Fecha")}
          required
          value={times.badDay ? null : draft.day}
          onChange={(day) => {
            times.setBadDay(!day);
            if (day) onChange({ day });
          }}
          error={times.wrong.day}
        />
        <TimeInput
          label={t("Hora de inicio")}
          required
          value={draft.from}
          onChange={(from) => onChange({ from })}
          error={times.wrong.from}
        />
        <TimeInput
          label={t("Hora de fin")}
          value={draft.to}
          onChange={(to) => onChange({ to })}
          error={times.wrong.to}
        />
      </div>
    </Part>
  );
}

/** What is advised, out of the catalogue. */
export function AdvicePart({
  chosen,
  had = [],
  most,
  required = false,
  error = "",
  catalog,
  onChange,
}: {
  chosen: readonly string[];
  /** What was there before, with what it was called. */
  had?: readonly Named[];
  most: number;
  required?: boolean;
  error?: string;
  catalog: Catalog;
  onChange: (chosen: string[]) => void;
}) {
  return (
    <Part title={t("Recomendaciones")}>
      <Problem>{error}</Problem>
      {chosen.length ? (
        <ul data-ui="clinic-advice" className="divide-y divide-line">
          {chosen.map((one) => {
            const name =
              had.find((other) => other.id === one)?.name ?? catalog.find(one)?.name ?? "";
            return (
              <li key={one} className="flex min-h-11 items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(name)}</span>
                <Remove
                  label={t("Quitar {0}", { 0: t(name) })}
                  onClick={() => onChange(chosen.filter((other) => other !== one))}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
      <Pick
        key={chosen.length}
        label={t("Añadir una recomendación")}
        required={required && !chosen.length}
        disabled={chosen.length >= most}
        choices={catalog.choices("advice")?.filter((one) => !chosen.includes(one.id)) ?? null}
        value=""
        onChange={(one) => one && onChange([...new Set([...chosen, one])])}
        onMake={catalog.make("advice")}
      />
    </Part>
  );
}
