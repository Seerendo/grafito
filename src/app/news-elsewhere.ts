import { create } from "zustand";
import { announce } from "@/app/chat/live";
import { askPlace, openWorker } from "@/app/elsewhere";
import { t } from "@/app/i18n";
import {
  fresh,
  NEWS_PATH,
  NEWS_WAIT_MS,
  newsAnswer,
  PAUSE_MS,
  type Ring,
  type Talk,
} from "@/domain/federation/news";
import { RING_MS } from "@/domain/calls";
import { placesToHear, searchPass } from "@/server/visits.functions";

/**
 * What is new for the person at the instances they chose to hear from
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 4). This browser asks each one, that answers when there is
 * something; the server of here only signs a pass, and is told nothing of what comes. One tab
 * asks and tells the others. Nothing of it is kept.
 */

export type NewsPlace = Awaited<ReturnType<typeof placesToHear>>[number];
export type Elsewhere = { place: NewsPlace; talks: Talk[]; rings: Ring[] };
export type FreshTalk = { id: string; place: NewsPlace; talk: Talk };
/** A call of another instance that rings here. */
export type RingThere = { place: NewsPlace; ring: Ring };

type State = { heard: Elsewhere[]; fresh: FreshTalk[]; ringing: RingThere[] };
const NOTHING: State = { heard: [], fresh: [], ringing: [] };
export const useElsewhere = create<State>(() => NOTHING);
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

/** Those that were answered here, or rang for long enough. */
const settled = new Map<string, number>();
const ringKey = (place: NewsPlace, id: string) => `${place.id}:${id}`;

function settle(place: NewsPlace, id: string): void {
  const now = Date.now();
  for (const [key, until] of settled) if (until < now) settled.delete(key);
  settled.set(ringKey(place, id), now + 2 * RING_MS);
  useElsewhere.setState((state) => ({
    ringing: state.ringing.filter((one) => one.place.id !== place.id || one.ring.id !== id),
  }));
}

export const saysRing = ({ place, ring }: RingThere) =>
  t("{0} te llama", { 0: `${ring.from} · ${place.name}` });

/** The calls that ring there now, and no others. */
function takeRings(place: NewsPlace, rings: readonly Ring[]): void {
  const mine = rings
    .filter((ring) => (settled.get(ringKey(place, ring.id)) ?? 0) < Date.now())
    .map((ring) => ({ place, ring }));
  const { ringing } = useElsewhere.getState();
  const known = new Set(ringing.map((one) => ringKey(one.place, one.ring.id)));
  useElsewhere.setState({
    ringing: [...ringing.filter((one) => one.place.id !== place.id), ...mine],
  });
  for (const one of mine) {
    const key = ringKey(place, one.ring.id);
    if (known.has(key)) continue;
    announce(`call:${key}`, saysRing(one), one.ring.name, key);
    setTimeout(() => settle(place, one.ring.id), RING_MS);
  }
}

/** Into the call, at that instance, in another tab. */
export function answerThere({ place, ring }: RingThere): void {
  settle(place, ring.id);
  const query = new URLSearchParams({ home: place.home, call: ring.id });
  window.open(`${place.url}/federation/open?${query}`, "_blank", "noopener");
}

/** They will not come: whoever calls is told. */
export function declineThere({ place, ring }: RingThere): void {
  settle(place, ring.id);
  void askPlace(
    place,
    {
      kind: "news",
      path: NEWS_PATH,
      body: { decline: ring.id },
      waitMs: NEWS_WAIT_MS,
      read: (answer) => newsAnswer.parse(answer),
    },
    new AbortController().signal,
  );
}

/** What an instance has now. The first time it is counted, and not told as something new. */
function take({ place, talks, rings = [] }: Elsewhere): void {
  takeRings(place, rings);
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
      { place, talks: [...talks], rings: [...rings] },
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
    ringing: state.ringing.filter((one) => ids.includes(one.place.id)),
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
            const heard = { place, talks: news.talks, rings: news.rings };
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
    useElsewhere.setState(NOTHING);
    settled.clear();
  };
}

/** After choosing whom to hear. */
export const hearAgain = () => restart?.();
