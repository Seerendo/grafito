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
export function useContentSearch(query: string): { hits: ContentHit[]; unavailable: boolean } {
  const [hits, setHits] = useState<ContentHit[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setUnavailable(false);
      return;
    }
    let cancelled = false;
    const handle = setTimeout(() => {
      void searchDocuments({ data: { q } })
        .then((result) => {
          if (cancelled) return;
          setUnavailable(result.unavailable);
          setHits(
            result.hits.map((hit) => ({
              ...hit,
              passages: hit.passages ?? [],
              more: hit.more ?? 0,
            })),
          );
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query]);
  return { hits, unavailable };
}
