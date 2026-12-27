import { AlarmClock, CalendarDays, RefreshCw, X } from "lucide-react";
import { t } from "@/app/i18n";

export type AgendaDock = {
  close: () => void;
  expand: (date: Date) => void;
};

const icon = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-elevated";

export function AgendaBar({
  dock,
  anchor,
  pending,
  toggle,
  syncing,
  refresh,
  reminder,
  external,
  showSources,
}: {
  dock: AgendaDock;
  anchor: Date;
  pending: boolean;
  toggle: () => void;
  syncing: boolean;
  refresh: () => void;
  reminder?: () => void;
  external?: () => void;
  showSources?: () => void;
}) {
  return (
    <div className="shrink-0 border-b border-line bg-surface px-3 py-2 text-sm">
      <div className="flex items-center gap-1">
        <h2 className="min-w-0 flex-1 font-serif text-xl">{t("Agenda lateral")}</h2>
        <button
          type="button"
          className={icon}
          aria-label={t("Sincronizar ahora")}
          title={t("Sincronizar ahora")}
          disabled={syncing}
          onClick={refresh}
        >
          <RefreshCw className={`size-4 ${syncing ? "animate-spin" : ""}`} />
        </button>
        <button
          type="button"
          className={icon}
          aria-label={t("Abrir calendario completo")}
          title={t("Abrir calendario completo")}
          onClick={() => dock.expand(anchor)}
        >
          <CalendarDays className="size-4" />
        </button>
        <button type="button" className={icon} aria-label={t("Cerrar")} onClick={dock.close}>
          <X className="size-4" />
        </button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {reminder ? (
          <button
            type="button"
            onClick={reminder}
            className="flex h-9 items-center gap-1 rounded-md bg-accent px-2 text-accent-fg"
          >
            <AlarmClock className="size-4" />
            {t("Nuevo recordatorio")}
          </button>
        ) : null}
        {showSources ? (
          <button type="button" onClick={showSources} className="h-9 px-2 text-accent">
            {t("Calendarios CalDAV")}
          </button>
        ) : null}
        {external ? (
          <button
            type="button"
            onClick={external}
            className="h-9 rounded-md border border-line px-2 hover:bg-elevated"
          >
            {t("Evento CalDAV")}
          </button>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-muted">
        <label className="flex min-h-8 items-center gap-2">
          <input type="checkbox" checked={pending} onChange={toggle} />
          {t("Solo recordatorios pendientes")}
        </label>
        <span role="status">{syncing ? t("Sincronizando…") : t("7 días")}</span>
      </div>
    </div>
  );
}
