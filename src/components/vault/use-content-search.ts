import type { FileScope } from "@/domain/vault/quick-search";
import { useEffect, useState } from "react";
import type { Passage } from "@/domain/search-text";
import { searchDocuments } from "@/server/admin.functions";

export type ContentHit = {
  id: string;
  title: string;
  kind: string;
  snippet: string;
  passages: Passage[];
  more: number;
  /** Someone else's document, read through this share or workspace. */
  shareId?: string;
};

/**
 * Debounced content-index search while typing. Queries shorter than two characters do not
 * contact the server. `unavailable`: Grafeno, the search engine, does not answer.
 */
export function useContentSearch(
  query: string,
  scope?: FileScope,
): { hits: ContentHit[]; unavailable: boolean } {
  const q = query.trim();
  const [answer, setAnswer] = useState<{
    q: string;
    scope?: FileScope;
    hits: ContentHit[];
    unavailable: boolean;
  } | null>(null);
  useEffect(() => {
    if (q.length < 2) return;
    let cancelled = false;
    const handle = setTimeout(() => {
      void searchDocuments({ data: { q, scope } })
        .then((result) => {
          if (cancelled) return;
          setAnswer({
            q,
            scope,
            unavailable: result.unavailable,
            hits: result.hits.map((hit) => ({
              ...hit,
              passages: hit.passages ?? [],
              more: hit.more ?? 0,
            })),
          });
        })
        .catch(() => {
          if (!cancelled) setAnswer(null);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [q, scope]);
  return answer?.q === q && answer.scope === scope ? answer : { hits: [], unavailable: false };
}
