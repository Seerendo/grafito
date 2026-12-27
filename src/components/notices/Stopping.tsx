import { CircleArrowUp, X } from "lucide-react";
import { intl, t } from "@/app/i18n";
import { useStopping } from "@/app/stopping";

/** Over the taskbar, from the day before: until when one can work. */
export function Stopping() {
  const { at, closed } = useStopping();
  if (at === null || at === closed) return null;
  const hour = new Date(at).toLocaleString(intl(), {
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <div
      role="status"
      data-ui="stopping"
      className="flex shrink-0 items-center gap-3 border-t border-line bg-elevated pl-4 text-sm"
    >
      <CircleArrowUp className="size-4 shrink-0 text-accent" aria-hidden="true" />
      <p className="min-w-0 flex-1 py-2">
        {t("Grafito se detendrá un rato para actualizarse: {0}. Guarda tu trabajo antes.", {
          0: hour,
        })}
      </p>
      <button
        type="button"
        aria-label={t("Cerrar el aviso")}
        onClick={() => useStopping.setState({ closed: at })}
        className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
