import { useCallback, useEffect, useRef, useState } from "react";
import { useVault } from "@/app/vault/store";
import {
  answerSchema,
  type RemoteHit,
  SEARCH_PATH,
  WAIT_MS,
  WORKER_PATH,
} from "@/domain/federation/search";
import { placesToSearch, searchPass } from "@/server/visits.functions";

/**
 * Searching at other instances from this browser (docs/FEDERATION-SEARCH-DESIGN.md). The server
 * of here only signs a pass; the words go straight to the instance that was chosen, and what it
 * answers stays in this page.
 */

export type SearchPlace = Awaited<ReturnType<typeof placesToSearch>>[number];
type Failed = "unreached" | "late" | "refused" | "unavailable" | "busy" | "strange";
export type Answer =
  { state: "asking" } | { state: "done"; hits: RemoteHit[]; partial: boolean } | { state: Failed };

/** Asked at once, when there are many. */
const AT_ONCE = 6;
/** Only in memory, and for whoever is in. */
const passes = new Map<string, { pass: string; until: number }>();

async function passFor(id: string, fresh: boolean): Promise<string | null> {
  const key = `${useVault.getState().owner}:${id}`;
  const held = passes.get(key);
  if (!fresh && held && held.until - 30_000 > Date.now()) return held.pass;
  const given = await searchPass({ data: { to: id } });
  if (!given.ok) return null;
  passes.set(key, given);
  return given.pass;
}

function ask(place: SearchPlace, pass: string, q: string, signal: AbortSignal) {
  return new Promise<{ status: number; text: string } | "late">((resolve) => {
    const worker = new Worker(`${WORKER_PATH}?${new URLSearchParams({ to: place.id })}`);
    const end = (answer: { status: number; text: string } | "late") => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.terminate();
      resolve(answer);
    };
    const stop = () => end({ status: 0, text: "" });
    const timer = setTimeout(() => end("late"), WAIT_MS);
    signal.addEventListener("abort", stop);
    worker.onerror = stop;
    worker.onmessage = ({ data }: MessageEvent<{ status: number; text: string }>) => end(data);
    worker.postMessage({ url: place.url + SEARCH_PATH, pass, q });
  });
}

const FAILED: Record<number, Failed> = {
  0: "unreached",
  403: "refused",
  429: "busy",
  503: "unavailable",
};

async function searchAt(place: SearchPlace, q: string, signal: AbortSignal): Promise<Answer> {
  // A pass from before may be no longer good: somebody was let in again, or a key changed.
  for (const fresh of [false, true]) {
    const pass = await passFor(place.id, fresh).catch(() => null);
    if (!pass) return { state: "refused" };
    const answer = await ask(place, pass, q, signal);
    if (answer === "late") return { state: "late" };
    if (answer.status === 403 && !fresh) continue;
    if (answer.status !== 200) return { state: FAILED[answer.status] ?? "strange" };
    try {
      return { state: "done", ...answerSchema.parse(JSON.parse(answer.text)) };
    } catch {
      return { state: "strange" };
    }
  }
  return { state: "refused" };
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
