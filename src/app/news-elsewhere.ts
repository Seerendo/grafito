import { create } from "zustand";
import { announce } from "@/app/chat/live";
import { openWorker } from "@/app/elsewhere";
import { t } from "@/app/i18n";
import {
  fresh,
  NEWS_PATH,
  NEWS_WAIT_MS,
  newsAnswer,
  PAUSE_MS,
  type Talk,
} from "@/domain/federation/news";
import { placesToHear, searchPass } from "@/server/visits.functions";

/**
 * What is new for the person at the instances they chose to hear from
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 4). This browser asks each one, that answers when there is
 * something; the server of here only signs a pass, and is told nothing of what comes. One tab
 * asks and tells the others. Nothing of it is kept.
 */

export type NewsPlace = Awaited<ReturnType<typeof placesToHear>>[number];
export type Elsewhere = { place: NewsPlace; talks: Talk[] };
export type FreshTalk = { id: string; place: NewsPlace; talk: Talk };

export const useElsewhere = create<{ heard: Elsewhere[]; fresh: FreshTalk[] }>(() => ({
  heard: [],
  fresh: [],
}));
export const useHeardUnread = () =>
  useElsewhere((state) => state.heard.reduce((sum, one) => sum + one.talks.length, 0));

const FRESH_MS = 7000;
const MAX_WAIT_MS = 5 * 60_000;
const LOOK_AGAIN_MS = 10 * 60_000;

/** `again`: what is listened to was changed in another tab. */
type Passed = { heard: Elsewhere } | { places: string[] } | { ask: true } | { again: true };
let channel: BroadcastChannel | null = null;
let restart: (() => void) | null = null;

export function openTalk(place: NewsPlace, conversation: string): void {
  useElsewhere.setState((state) => ({
    fresh: state.fresh.filter((one) => one.talk.id !== conversation),
  }));
  const query = new URLSearchParams({ home: place.home, conversation });
  window.open(`${place.url}/federation/open?${query}`, "_blank", "noopener");
}

export const hideTalk = (id: string) =>
  useElsewhere.setState((state) => ({ fresh: state.fresh.filter((one) => one.id !== id) }));

export const saysTalk = ({ place, talk }: { place: NewsPlace; talk: Talk }) =>
  talk.unread === 1
    ? t("{0} · {1}: 1 mensaje sin leer", { 0: talk.name, 1: place.name })
    : t("{0} · {1}: {2} mensajes sin leer", { 0: talk.name, 1: place.name, 2: talk.unread });

/** What an instance has now. The first time it is counted, and not told as something new. */
function take({ place, talks }: Elsewhere): void {
  const { heard } = useElsewhere.getState();
  const before = heard.find((one) => one.place.id === place.id)?.talks ?? null;
  const news = fresh(before, talks).map((talk) => ({
    id: `${place.id}:${talk.id}:${talk.last}`,
    place,
    talk,
  }));
  const open = new Set(talks.map((talk) => talk.id));
  useElsewhere.setState((state) => ({
    heard: [
      ...state.heard.filter((one) => one.place.id !== place.id),
      { place, talks: [...talks] },
    ].sort((a, b) => a.place.name.localeCompare(b.place.name)),
    fresh: [
      ...state.fresh.filter(
        (one) =>
          one.place.id !== place.id ||
          (open.has(one.talk.id) && !news.some((other) => other.talk.id === one.talk.id)),
      ),
      ...news,
    ].slice(-3),
  }));
  for (const one of news) {
    announce(one.id, "Grafito", saysTalk(one), one.id);
    setTimeout(() => hideTalk(one.id), FRESH_MS);
  }
}

const only = (ids: readonly string[]) =>
  useElsewhere.setState((state) => ({
    heard: state.heard.filter((one) => ids.includes(one.place.id)),
    fresh: state.fresh.filter((one) => ids.includes(one.place.id)),
  }));

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });

/** One instance, one question after another. It waits longer each time that it does not answer. */
async function hear(place: NewsPlace, signal: AbortSignal): Promise<void> {
  let worker: ReturnType<typeof openWorker> | null = null;
  let pass: { pass: string; until: number } | null = null;
  let seen = "";
  let failures = 0;
  while (!signal.aborted) {
    if (!pass || pass.until - NEWS_WAIT_MS < Date.now()) {
      const given = await searchPass({ data: { to: place.id, kind: "news" } }).catch(() => null);
      pass = given?.ok ? given : null;
    }
    let good = false;
    if (pass && !signal.aborted) {
      worker ??= openWorker(place.id);
      const answer = await worker.ask(
        place.url + NEWS_PATH,
        pass.pass,
        { seen },
        NEWS_WAIT_MS,
        signal,
      );
      if (signal.aborted) break;
      if (answer !== "late" && answer.status === 200)
        try {
          const news = newsAnswer.parse(JSON.parse(answer.text));
          good = true;
          if (news.mark !== seen) {
            seen = news.mark;
            const heard = { place, talks: news.talks };
            take(heard);
            channel?.postMessage({ heard } satisfies Passed);
          }
        } catch {
          // It says something that is not this. As if it had not answered.
        }
      if (!good) {
        worker.close();
        worker = null;
        pass = null;
      }
    }
    failures = good ? 0 : failures + 1;
    await wait(
      good ? PAUSE_MS : Math.min(MAX_WAIT_MS, 5_000 * 2 ** failures) * (0.5 + Math.random()),
      signal,
    );
  }
  worker?.close();
}

async function hearAll(signal: AbortSignal): Promise<void> {
  const places = (await placesToHear().catch(() => [])).filter((place) => place.on);
  if (signal.aborted) return;
  const ids = places.map((place) => place.id);
  only(ids);
  channel?.postMessage({ places: ids } satisfies Passed);
  await Promise.all(places.map((place) => hear(place, signal)));
}

/** Listen while the page is open. Without the locks that choose one tab, each one does. */
export function startElsewhere(me: string): () => void {
  const end = new AbortController();
  let turn = new AbortController();
  let mine = false;
  const run = async () => {
    mine = true;
    while (!end.signal.aborted) {
      turn = new AbortController();
      await hearAll(turn.signal);
      // There was none: until one is chosen, or in case it could not be read.
      await wait(LOOK_AGAIN_MS, turn.signal);
    }
    mine = false;
  };
  end.signal.addEventListener("abort", () => turn.abort());
  if (typeof BroadcastChannel !== "undefined") {
    const passes = new BroadcastChannel(`grafito.elsewhere:${me}`);
    channel = passes;
    passes.onmessage = ({ data }: MessageEvent<Passed>) => {
      if ("again" in data) {
        if (mine) turn.abort();
      } else if ("ask" in data) {
        if (mine)
          for (const heard of useElsewhere.getState().heard)
            passes.postMessage({ heard } satisfies Passed);
      } else if (mine) return;
      else if ("heard" in data) take(data.heard);
      else only(data.places);
    };
    end.signal.addEventListener("abort", () => passes.close());
  }
  restart = () => {
    if (mine) turn.abort();
    else channel?.postMessage({ again: true } satisfies Passed);
  };
  if (channel && navigator.locks) {
    channel.postMessage({ ask: true } satisfies Passed);
    navigator.locks
      .request(`grafito.elsewhere:${me}`, { signal: end.signal }, run)
      .catch(() => undefined);
  } else {
    channel?.close();
    channel = null;
    void run();
  }
  return () => {
    end.abort();
    channel = null;
    restart = null;
    useElsewhere.setState({ heard: [], fresh: [] });
  };
}

/** After choosing whom to hear. */
export const hearAgain = () => restart?.();
