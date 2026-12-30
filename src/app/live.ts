import { create } from "zustand";
import { forgetNotices, saysNotice, setUnreadNotices, takeNotice, useNotices } from "@/app/notices";
import type { Mark } from "@/domain/chat";
import { takeEvents, type LiveEvent } from "@/domain/live";
import type { Notice } from "@/domain/notices";
import { bearerHeader } from "@/lib/auth/bearer";

/**
 * What this browser is told while Grafito is open: one connection that says nothing while nothing
 * happens (server/live-stream.ts). It is of the core and rings the bell; the chat, the calls and
 * the projects listen here to their own (`onLive`).
 *
 * Over HTTP/1.1 a browser opens six connections to a site for all its tabs, so only one tab
 * holds the stream and passes on what it hears. Without the locks that choose it (an address
 * without HTTPS) each tab holds its own only while it is on screen.
 */

/** Who listens; empty until it starts. */
export const useLive = create<{ me: string }>(() => ({ me: "" }));

const MAX_WAIT_MS = 30_000;
/** How long the tab that listens waits for another one on screen before the system tells it. */
const SEEN_MS = 300;

type Passed =
  | { event: LiveEvent }
  | { ask: true }
  | { marks: Record<string, Mark>; notices: number }
  | { seen: string };

const listeners = new Set<(event: LiveEvent) => void>();
let stopRun: (() => void) | null = null;
let channel: BroadcastChannel | null = null;
let leading = false;
const seen = new Set<string>();

const visible = () => document.visibilityState === "visible";

/**
 * What the chat adds (app/chat/live.ts), once it is loaded. Without it everything else is heard
 * the same.
 */
type ChatPart = {
  /** Take an event in, now or once what is encrypted is open, and give it back to be heard. */
  enter(event: LiveEvent, heard: (event: LiveEvent) => void): void;
  /** Before anybody else hears it. */
  first(event: LiveEvent): void;
  /** How it is, for a tab that opens. */
  marks(): Record<string, Mark>;
  /** Whether a notice is told by its own message. */
  tells(notice: Notice): boolean;
  start(): void;
  stop(): void;
};
let chat: ChatPart | null = null;
export const joinChat = (part: ChatPart): void => void (chat = part);

export function onLive(listener: (event: LiveEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Behind other windows the system tells it, once, when the person allowed it. */
function bySystem(id: string, title: string, body: string, tag: string): void {
  if (!leading || typeof Notification === "undefined" || Notification.permission !== "granted")
    return;
  setTimeout(() => {
    if (seen.delete(id)) return;
    try {
      const shown = new Notification(title, { body, tag });
      shown.onclick = () => window.focus();
    } catch {
      // Some phones only allow it from a service worker.
    }
  }, SEEN_MS);
}

/** This tab shows it: the one that listens does not ask the system to. */
export function shownHere(id: string): boolean {
  if (!visible()) return false;
  channel?.postMessage({ seen: id } satisfies Passed);
  return true;
}

/** Tell something that is on screen here already: by the system when no tab is in front. */
export function announce(id: string, title: string, body: string, tag: string): void {
  if (!shownHere(id)) bySystem(id, title, body, tag);
}

/** Whether this tab is the one that makes a sound: the one in front, or the one that listens. */
export const sounds = () => visible() || leading;

/** One for the bell. */
function ring(item: Notice): void {
  const said = chat?.tells(item) ?? false;
  takeNotice(item, said || !visible());
  if (!said) announce(item.id, "Grafito", saysNotice(item), item.id);
}

/** What everybody who listens is told, in order. */
export function hear(event: LiveEvent): void {
  chat?.first(event);
  if (event.type === "hello" && event.notices !== undefined) setUnreadNotices(event.notices);
  if (event.type === "notice") ring(event.notice);
  if (event.type === "notices") setUnreadNotices(event.unread);
  for (const listener of listeners) listener(event);
}

/** An event as it arrived. */
const take = (event: LiveEvent): void => (chat ? chat.enter(event, hear) : hear(event));

export const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Read one answer until it ends. True when it got to say something. */
async function readStream(signal: AbortSignal): Promise<boolean> {
  const answer = await fetch("/api/live", {
    headers: bearerHeader(),
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!answer.ok || !answer.body) return false;
  const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
  let heard = false;
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return heard;
    const taken = takeEvents(buffer + value);
    buffer = taken.rest;
    for (const event of taken.events) {
      heard = true;
      if (event.type === "resync") {
        void reader.cancel().catch(() => undefined);
        return true;
      }
      take(event);
      channel?.postMessage({ event } satisfies Passed);
    }
  }
}

/** Keep listening until told to stop, waiting longer each time the server is not there. */
async function listen(signal: AbortSignal): Promise<void> {
  leading = true;
  let failures = 0;
  while (!signal.aborted) {
    const heard = await readStream(signal).catch(() => false);
    if (signal.aborted) break;
    failures = heard ? 0 : failures + 1;
    // Spread, so a restart of the server does not bring everybody back at once.
    await wait(Math.min(MAX_WAIT_MS, 1000 * 2 ** failures) * (0.5 + Math.random()), signal);
  }
  leading = false;
}

function run(me: string): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  // «chat» in these names is from when it was only of the chat: a tab open since before an update
  // shares the connection with the new ones.
  if (typeof BroadcastChannel !== "undefined") {
    const mine = new BroadcastChannel(`grafito.chat:${me}`);
    channel = mine;
    mine.onmessage = ({ data }: MessageEvent<Passed>) => {
      if ("event" in data) take(data.event);
      else if ("marks" in data) {
        if (!leading) hear({ type: "hello", marks: data.marks, notices: data.notices });
      } else if ("seen" in data) {
        if (leading && !visible()) seen.add(data.seen);
      } else if (leading)
        mine.postMessage({
          marks: chat?.marks() ?? {},
          notices: useNotices.getState().unread,
        });
    };
    signal.addEventListener("abort", () => mine.close());
  }
  if (channel && navigator.locks) {
    channel.postMessage({ ask: true } satisfies Passed);
    navigator.locks
      .request(`grafito.chat:${me}`, { signal }, () => listen(signal))
      .catch(() => undefined);
  } else {
    let turn: AbortController | null = null;
    const look = () => {
      if (visible() && !turn) {
        turn = new AbortController();
        void listen(turn.signal);
      } else if (!visible()) {
        turn?.abort();
        turn = null;
      }
    };
    look();
    document.addEventListener("visibilitychange", look);
    signal.addEventListener("abort", () => {
      document.removeEventListener("visibilitychange", look);
      turn?.abort();
    });
  }
  return () => stop.abort();
}

/** Listen for this person once the page has finished loading. */
export function startLive(me: string): () => void {
  stopLive();
  useLive.setState({ me });
  chat?.start();
  let ended = false;
  const go = () => {
    if (ended) return;
    const stop = run(me);
    stopRun = () => {
      stop();
      channel = null;
      leading = false;
      stopRun = null;
      chat?.stop();
      forgetNotices();
    };
  };
  const idle = typeof requestIdleCallback === "function";
  const timer = idle ? requestIdleCallback(go, { timeout: 3000 }) : window.setTimeout(go, 1500);
  return () => {
    ended = true;
    if (idle) cancelIdleCallback(timer);
    else clearTimeout(timer);
    stopLive();
  };
}

export function stopLive(): void {
  stopRun?.();
}
