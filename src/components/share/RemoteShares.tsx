import { ExternalLink, FileText, FolderOpen, X } from "lucide-react";
import { useState } from "react";
import { intl, t } from "@/app/i18n";
import type { useOutside } from "@/app/outside";
import { hideFromOutside, stopFromOutside } from "@/server/visits.functions";

/** By instance. Each one opens there, in another tab, with the account of here. */
export function RemoteShares({ places, reload }: ReturnType<typeof useOutside>) {
  const [error, setError] = useState("");
  const change = (action: () => Promise<unknown>) => {
    setError("");
    void action()
      .then(reload)
      .catch(() => setError("No se pudo guardar."));
  };
  if (!places?.length) return null;
  const day = (at: number) => new Date(at).toLocaleDateString(intl(), { dateStyle: "medium" });
  return (
    <div data-ui="remote-shares" className="mt-8 max-w-2xl space-y-6">
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {places.map((place) => (
        <section key={place.id} data-instance={place.name}>
          <div className="flex min-h-11 flex-wrap items-center gap-x-3">
            <h2 className="min-w-0 flex-1 text-sm font-semibold break-words">
              {t("En {0}", { 0: place.name })}
            </h2>
            <button
              type="button"
              onClick={() =>
                change(() =>
                  stopFromOutside({ data: { instance: place.id, stop: !place.stopped } }),
                )
              }
              className="min-h-11 px-2 text-xs text-muted hover:text-fg hover:underline"
            >
              {place.stopped ? t("Volver a recibir") : t("Dejar de recibir")}
            </button>
          </div>
          {place.stopped ? (
            <p className="text-xs text-muted">
              {t("Lo nuevo que se comparta contigo allí no te llega.")}
            </p>
          ) : null}
          {place.items.length ? (
            <ul className="mt-1 overflow-hidden rounded-lg border border-line bg-surface">
              {place.items.map((item) => {
                const Icon = item.kind === "portfolio" ? FolderOpen : FileText;
                const query = new URLSearchParams({ instance: place.id, offer: item.id });
                return (
                  <li
                    key={item.id}
                    className="flex items-center border-b border-line last:border-b-0"
                  >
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
                          {item.title || t("Sin título")}
                        </span>
                        <span className="block text-xs text-muted">
                          {t("De {0}", { 0: item.by || place.name })} · {day(item.at)}
                        </span>
                      </span>
                      <ExternalLink className="size-3.5 shrink-0 text-faint" />
                    </a>
                    <button
                      type="button"
                      aria-label={t("Quitar «{0}» de la lista", {
                        0: item.title || t("Sin título"),
                      })}
                      title={t("Quitar de la lista")}
                      onClick={() =>
                        change(() =>
                          hideFromOutside({ data: { instance: place.id, offer: item.id } }),
                        )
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
        </section>
      ))}
    </div>
  );
}
