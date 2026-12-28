import { CalendarDays } from "lucide-react";
import { t } from "@/app/i18n";

/** A plan with work and not one date: what is done to begin. */
export function NoDates({ children }: { children?: string }) {
  return (
    <div
      role="status"
      data-ui="no-dates"
      className="flex items-start gap-3 rounded-xl border border-line bg-surface p-4 text-sm"
    >
      <CalendarDays aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted" />
      <div className="grid gap-1">
        <strong className="font-semibold">{t("Ningún paquete tiene fechas todavía")}</strong>
        <p className="text-muted">
          {children ??
            t(
              "Pon la duración y el día de comienzo del primero, y di cuáles esperan a cuáles: los automáticos se colocan solos detrás.",
            )}
        </p>
      </div>
    </div>
  );
}
