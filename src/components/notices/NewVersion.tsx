import { RefreshCw, X } from "lucide-react";
import { useNewer } from "@/app/newer";
import { t } from "@/app/i18n";

/** Over the taskbar, in a page open since before an update. It is loaded again when they say. */
export function NewVersion() {
  const { build, closed } = useNewer();
  if (build === null || build === closed) return null;
  return (
    <div
      role="status"
      data-ui="new-version"
      className="flex shrink-0 items-center gap-3 border-t border-line bg-elevated pl-4 text-sm"
    >
      <RefreshCw className="size-4 shrink-0 text-accent" aria-hidden="true" />
      <p className="min-w-0 flex-1 py-2">{t("Hay una versión nueva de Grafito.")}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="min-h-11 shrink-0 px-3 font-medium text-accent hover:underline"
      >
        {t("Recargar")}
      </button>
      <button
        type="button"
        aria-label={t("Cerrar el aviso")}
        onClick={() => useNewer.setState({ closed: build })}
        className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
