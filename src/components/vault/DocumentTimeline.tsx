import { useEffect, useMemo, useState } from "react";
import { History } from "lucide-react";
import { t } from "@/app/i18n";
import { useVault } from "@/app/vault/store";
import { documentTimeline } from "@/server/history.functions";
import type { Document } from "@/domain/vault/types";
import { chronology, type Timeline } from "@/domain/vault/chronology";
import { formatWhen } from "./desktop-icons";

export function DocumentTimeline({
  item,
  onOpen,
  graph,
  canCreate,
}: {
  item: Document;
  onOpen: (id: string) => void;
  graph: boolean;
  canCreate: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<Timeline | null | undefined>();
  const [limit, setLimit] = useState(8);
  const documents = useVault((state) => state.documents);
  const owner = useVault((state) => state.owner);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    void documentTimeline({ data: { docId: item.id } })
      .then((data) => {
        if (current) setResult(data);
      })
      .catch(() => {
        if (current) setResult(null);
      });
    return () => {
      current = false;
    };
  }, [visible, item.id, item.updatedAt, owner]);
  const events = useMemo(
    () => (visible && result ? chronology(item, documents, result, graph) : []),
    [visible, item, documents, result, graph],
  );
  const labels = {
    created: t("Creación"),
    version: t("Versión guardada"),
    parent: t("Derivado de"),
    child: t("Nota derivada"),
    related: t("Última edición de un documento vinculado"),
  };
  const derive = () => {
    const id = useVault
      .getState()
      .createDocument(item.portfolioId, t("Notas sobre {0}", { 0: item.title }).slice(0, 180), "", {
        derivedFrom: item.id,
      });
    if (id) onOpen(id);
  };
  return (
    <section className="mt-3 border-t border-line pt-2 text-xs" data-ui="document-timeline">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md p-2 text-left text-sm font-medium hover:bg-elevated"
        aria-expanded={visible}
        onClick={() => {
          setVisible(!visible);
          setResult(undefined);
          setLimit(8);
        }}
      >
        <History className="size-4 text-accent" />
        {t("Evolución del documento")}
        <span className="ml-auto">{visible ? "−" : "+"}</span>
      </button>
      {visible ? (
        <div className="pt-1">
          {canCreate ? (
            <button
              type="button"
              data-ui="derive-note"
              className="mb-2 w-full rounded-md border border-line px-2 py-1.5 hover:bg-elevated"
              onClick={derive}
            >
              {t("Crear nota derivada")}
            </button>
          ) : null}
          {result === undefined ? (
            <p role="status">{t("Cargando…")}</p>
          ) : !result ? (
            <p role="status">{t("No se pudo leer el historial.")}</p>
          ) : (
            <>
              <ol className="ml-2 border-l border-line pl-3">
                {events.slice(0, limit).map((event, i) => (
                  <li key={i} className="relative pb-3">
                    <span className="absolute top-1 -left-4 size-2 rounded-full bg-accent" />
                    <span className="block text-muted">
                      {formatWhen(event.at)}
                      {event.author ? " · " + event.author : ""}
                    </span>
                    <strong className="block font-medium">{labels[event.kind]}</strong>
                    {event.id ? (
                      <button
                        type="button"
                        className="max-w-full truncate text-accent underline"
                        onClick={() => onOpen(event.id!)}
                      >
                        {event.title}
                      </button>
                    ) : (
                      <span className="block truncate" title={event.title}>
                        {event.title}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
              {events.length > limit ? (
                <button
                  type="button"
                  className="rounded-md p-2 hover:bg-elevated"
                  onClick={() => setLimit(limit + 12)}
                >
                  {t("Ver más")}
                </button>
              ) : null}
              {result.limited ? (
                <p>{t("Se muestran las 200 derivaciones más recientes.")}</p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
