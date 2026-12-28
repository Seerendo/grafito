import { CalendarOff } from "lucide-react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";

/** Where the working days are said: of all, for who configures the projects; or of this one. */
export type CalendarDoors = { all: (() => void) | null; own: (() => void) | null };

/** Nobody has said which days are worked: what that stops, and what it does not. */
export function NoCalendar({ doors }: { doors: CalendarDoors }) {
  return (
    <div
      role="status"
      data-ui="no-calendar"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line p-3 text-sm"
    >
      <CalendarOff aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <p className="min-w-0 flex-1 basis-72">
        {t(
          "Las fechas escritas a mano se ven y valen. Las automáticas (por dependencias, duración o ruta crítica) no se calculan hasta que alguien diga qué días se trabaja.",
        )}
      </p>
      {doors.all ? (
        <button type="button" onClick={doors.all} className={PLAIN}>
          {t("Calendario laboral")}
        </button>
      ) : null}
      {doors.own ? (
        <button type="button" onClick={doors.own} className={PLAIN}>
          {t("Ajustes del proyecto")}
        </button>
      ) : null}
      {doors.all || doors.own ? null : (
        <p className="text-muted">{t("Pídeselo a quien dirige el proyecto.")}</p>
      )}
    </div>
  );
}
