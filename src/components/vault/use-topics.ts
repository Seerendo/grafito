import { useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { useVault } from "@/app/vault/store";
import { searchTopics } from "@/server/topics.functions";
import type { TopicRequest, TopicResult } from "@/domain/vault/topics";

/** A response belongs to one immutable vault snapshot and one question. */
export function useTopics(asked: TopicRequest | null) {
  const input = useCan(PERMISSION.discoveryUse) ? asked : null;
  const owner = useVault((state) => state.owner);
  const documents = useVault((state) => state.documents);
  const query = input && "query" in input ? input.query : "";
  const source = input && "source" in input ? input.source : "";
  const anchor = input && "source" in input ? input.anchor : undefined;
  const key = useMemo(
    () => ({ owner, documents, query, source, anchor }),
    [owner, documents, query, source, anchor],
  );
  const [answer, setAnswer] = useState<{ key: typeof key; result: TopicResult } | null>(null);
  useEffect(() => {
    if (!key.query && !key.source) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        void searchTopics({
          data: key.source
            ? { source: key.source, ...(key.anchor ? { anchor: key.anchor } : {}) }
            : { query: key.query },
        })
          .then((result) => {
            if (!cancelled) setAnswer({ key, result });
          })
          .catch(() => {
            if (!cancelled)
              setAnswer({ key, result: { state: "failed", matches: [], limited: false } });
          });
      },
      key.source ? 100 : 320,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [key]);
  return answer?.key === key ? answer.result : null;
}

export function topicStatus(result: TopicResult | null): string {
  if (!result) return t("Comparando contenidos…");
  if (result.state === "absent") return t("Este archivo aún no tiene texto indexado.");
  if (result.state !== "ok") return t("La búsqueda por tema no está disponible.");
  const message =
    result.embedded === 0
      ? t("Modelo local no disponible. Se usaron coincidencias por palabras.")
      : result.embedded
        ? t("Comparación semántica local en {0} documentos.", { 0: String(result.embedded) })
        : "";
  return [
    message,
    result.indexing ? t("Se siguen indexando fragmentos…") : "",
    result.limited
      ? t("Se comparó una selección de documentos recientes y coincidencias del índice.")
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function topicReason(indirect: boolean, terms: string[]) {
  return indirect
    ? t("Contexto relacionado · {0}", { 0: terms.join(", ") })
    : t("Contenido en común · {0}", { 0: terms.join(", ") });
}
