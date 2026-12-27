import {
  Building2,
  CalendarDays,
  ExternalLink,
  FileText,
  FolderOpen,
  House,
  MessageCircle,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { intl, t } from "@/app/i18n";
import type { useOutside } from "@/app/outside";
import { hideFromOutside, stopFromOutside } from "@/server/visits.functions";

type Outside = ReturnType<typeof useOutside>;
type Place = NonNullable<Outside["places"]>[number];

const HERE = "";
const ICON = {
  document: FileText,
  portfolio: FolderOpen,
  chat: MessageCircle,
  calendar: CalendarDays,
};

/**
 * What is shared with the person, in a tab for each instance. `children`: what is shared here,
 * in the first one, and `none` once it is known to be nothing. Without other instances there are
 * no tabs.
 */
export function SharesByInstance({
  places,
  reload,
  none = false,
  children,
}: Outside & { none?: boolean; children?: ReactNode }) {
  const [chosen, setChosen] = useState<string | null>(null);
  if (!places?.length) return children;
  const tabs = [
    ...(children ? [{ id: HERE, name: t("Esta instancia"), fresh: 0 }] : []),
    ...places.map((place) => ({
      id: place.id,
      name: place.name,
      fresh: place.items.filter((item) => !item.opened).length,
    })),
  ];
  // Until one is chosen, the first with something in it.
  const known = tabs.some((tab) => tab.id === chosen);
  const current = known ? chosen : children && !none ? HERE : places[0]!.id;
  const place = places.find((item) => item.id === current);
  return (
    <div data-ui="shares-by-instance" className="flex min-h-full flex-col">
      <div
        role="tablist"
        aria-label={t("Instancias")}
        className="mb-4 flex shrink-0 flex-wrap gap-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.id === HERE ? House : Building2;
          const on = tab.id === current;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setChosen(tab.id)}
              className={`inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 text-sm pointer-coarse:min-h-11 ${
                on
                  ? "border-accent bg-accent/15 text-fg"
                  : "border-line text-muted hover:bg-elevated hover:text-fg"
              }`}
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{tab.name}</span>
              {tab.fresh ? (
                <span title={t("Sin abrir")} className="text-xs font-semibold text-accent">
                  {tab.fresh}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {place ? <RemoteShares key={place.id} place={place} reload={reload} /> : children}
    </div>
  );
}

/** Of one instance. Each one opens there, in another tab, with the account of here. */
function RemoteShares({ place, reload }: { place: Place; reload: Outside["reload"] }) {
  const [error, setError] = useState("");
  const change = (action: () => Promise<unknown>) => {
    setError("");
    void action()
      .then(reload)
      .catch(() => setError("No se pudo guardar."));
  };
  const day = (at: number) => new Date(at).toLocaleDateString(intl(), { dateStyle: "medium" });
  return (
    <section role="tabpanel" aria-label={place.name} data-instance={place.name}>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {place.stopped ? (
        <p className="text-xs text-muted">
          {t("Lo nuevo que se comparta contigo allí no te llega.")}
        </p>
      ) : null}
      {place.items.length ? (
        <ul className="mt-1 overflow-hidden rounded-lg border border-line bg-surface">
          {place.items.map((item) => {
            const chat = item.kind === "chat";
            const Icon = ICON[item.kind];
            const title = chat ? t("Invitación a conversar") : item.title || t("Sin título");
            const query = new URLSearchParams({ instance: place.id, offer: item.id });
            return (
              <li key={item.id} className="flex items-center border-b border-line last:border-b-0">
                <a
                  href={`/federation/to?${query}`}
                  target="_blank"
                  rel="noopener"
                  className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-3 hover:bg-elevated"
                >
                  <Icon className="size-4 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-sm ${item.opened ? "" : "font-semibold"}`}
                    >
                      {title}
                    </span>
                    <span className="block text-xs text-muted">
                      {item.kind === "calendar" ? `${t("Calendario")} · ` : ""}
                      {t("De {0}", { 0: item.by || place.name })} · {day(item.at)}
                    </span>
                  </span>
                  <ExternalLink className="size-3.5 shrink-0 text-faint" />
                </a>
                <button
                  type="button"
                  aria-label={t("Quitar «{0}» de la lista", { 0: title })}
                  title={t("Quitar de la lista")}
                  onClick={() =>
                    change(() => hideFromOutside({ data: { instance: place.id, offer: item.id } }))
                  }
                  className="grid size-11 shrink-0 place-items-center text-faint hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <button
        type="button"
        onClick={() =>
          change(() => stopFromOutside({ data: { instance: place.id, stop: !place.stopped } }))
        }
        className="mt-2 min-h-11 px-2 text-xs text-muted hover:text-fg hover:underline"
      >
        {place.stopped ? t("Volver a recibir") : t("Dejar de recibir")}
      </button>
    </section>
  );
}
