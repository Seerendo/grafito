import { useCallback, useEffect, useRef, useState } from "react";
import { askPlace, type Failed } from "@/app/elsewhere";
import { answerSchema, type RemoteHit, SEARCH_PATH, WAIT_MS } from "@/domain/federation/search";
import { placesToSearch } from "@/server/visits.functions";

/**
 * Searching at other instances from this browser (docs/FEDERATION-SEARCH-DESIGN.md). The server
 * of here only signs a pass; the words go straight to the instance that was chosen, and what it
 * answers stays in this page.
 */

export type SearchPlace = Awaited<ReturnType<typeof placesToSearch>>[number];
export type Answer =
  { state: "asking" } | { state: "done"; hits: RemoteHit[]; partial: boolean } | { state: Failed };

/** Asked at once, when there are many. */
const AT_ONCE = 6;
async function searchAt(place: SearchPlace, q: string, signal: AbortSignal): Promise<Answer> {
  const said = await askPlace(
    place,
    { kind: "search", path: SEARCH_PATH, body: { q }, waitMs: WAIT_MS, read: answerSchema.parse },
    signal,
  );
  return said.ok ? { state: "done", ...said.answer } : { state: said.why };
}

/** The instances where this person may search; none without federation. */
export function useSearchPlaces(open: boolean): SearchPlace[] {
  const [places, setPlaces] = useState<SearchPlace[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void placesToSearch()
      .then((found) => alive && setPlaces(found))
      .catch(() => alive && setPlaces([]));
    return () => {
      alive = false;
    };
  }, [open]);
  return places;
}

/** What each instance answered to the last words it was asked. */
export function useSearchElsewhere() {
  const [answers, setAnswers] = useState<Record<string, { q: string; answer: Answer }>>({});
  const running = useRef<AbortController | null>(null);
  const forget = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setAnswers({});
  }, []);
  useEffect(() => () => running.current?.abort(), []);
  const start = useCallback((places: readonly SearchPlace[], words: string) => {
    const q = words.trim();
    running.current?.abort();
    const control = new AbortController();
    running.current = control;
    const put = (id: string, answer: Answer) => {
      if (!control.signal.aborted) setAnswers((known) => ({ ...known, [id]: { q, answer } }));
    };
    for (const place of places) put(place.id, { state: "asking" });
    const waiting = [...places];
    const work = async () => {
      for (let place = waiting.shift(); place; place = waiting.shift())
        put(place.id, await searchAt(place, q, control.signal));
    };
    for (let lane = 0; lane < Math.min(AT_ONCE, places.length); lane += 1) void work();
  }, []);
  const answerOf = (place: SearchPlace, words: string): Answer | null => {
    const known = answers[place.id];
    return known && known.q === words.trim() ? known.answer : null;
  };
  /** There are words, and one of these was not asked for them. */
  const waits = (places: readonly SearchPlace[], words: string) =>
    words.trim().length >= 2 && places.some((place) => !answerOf(place, words));
  return { ask: start, answerOf, waits, forget };
}
