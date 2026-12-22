import { create } from "zustand";
import { t } from "@/app/i18n";
import {
  applyEvent,
  shortOf,
  takeEvents,
  totalUnread,
  type ChatEvent,
  type Mark,
} from "@/domain/chat";
import { bearerHeader } from "@/lib/auth/bearer";

/**
 * What the chat does with its window closed: one connection per browser that says nothing while
 * nothing happens (routes/api/chat/stream.ts), and how many messages are unread. The rest of the
 * chat (store.ts, ChatScreen.tsx) is downloaded when its window opens and hears the events here.
 *
 * Over HTTP/1.1 a browser opens six connections to a site for all its tabs, so only one tab
 * holds the stream and passes on what it hears. Without the locks that choose it (an address
 * without HTTPS) each tab holds its own only while it is on screen.
 */

type State = { me: string; marks: Record<string, Mark> };
export const useChatLive = create<State>(() => ({ me: "", marks: {} }));

export type ChatNotice = { id: string; conversationId: string; title: string; text: string };
export const useChatNotices = create<{ notices: ChatNotice[] }>(() => ({ notices: [] }));

const NOTICE_MS = 7000;
const MAX_WAIT_MS = 30_000;
/** How long the tab that listens waits for another one on screen before the system tells it. */
const SEEN_MS = 300;

type Passed =
  { event: ChatEvent } | { ask: true } | { marks: Record<string, Mark> } | { seen: string };

const listeners = new Set<(event: ChatEvent) => void>();
let stopRun: (() => void) | null = null;
let channel: BroadcastChannel | null = null;
/** The conversation on screen: what arrives there needs no notice. */
let watching: string | null = null;
let leading = false;
const seen = new Set<string>();

const visible = () => document.visibilityState === "visible";

export function onChatEvent(listener: (event: ChatEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function watchConversation(id: string | null): void {
  watching = id;
  if (id) dismissNotices(id);
}

/** Take away the notices of a conversation, or one of them. */
export function dismissNotices(conversationId: string, id?: string): void {
  const { notices } = useChatNotices.getState();
  const left = notices.filter(
    (notice) => notice.conversationId !== conversationId || (id && notice.id !== id),
  );
  if (left.length !== notices.length) useChatNotices.setState({ notices: left });
}

function notice(event: Extract<ChatEvent, { type: "message" }>): void {
  const { message, name } = event;
  const { me, marks } = useChatLive.getState();
  if (message.authorId === me || message.kind === "system" || marks[message.conversationId]?.muted)
    return;
  const title = name ? `${message.author} · ${name}` : message.author;
  const text = message.text.slice(0, 200) || t(shortOf(message));
  if (visible()) {
    channel?.postMessage({ seen: message.id } satisfies Passed);
    if (watching === message.conversationId) return;
    const item = { id: message.id, conversationId: message.conversationId, title, text };
    useChatNotices.setState((state) => ({ notices: [...state.notices.slice(-2), item] }));
    setTimeout(() => dismissNotices(item.conversationId, item.id), NOTICE_MS);
    return;
  }
  // Behind other windows the system tells it, once, when the person allowed it.
  if (!leading || typeof Notification === "undefined" || Notification.permission !== "granted")
    return;
  setTimeout(() => {
    if (seen.delete(message.id)) return;
    try {
      const shown = new Notification(title, { body: text, tag: message.conversationId });
      shown.onclick = () => window.focus();
    } catch {
      // Some phones only allow it from a service worker.
    }
  }, SEEN_MS);
}

/** Take an event in, from the server or from the tab that listens. */
export function takeEvent(event: ChatEvent): void {
  const { marks, me } = useChatLive.getState();
  const next = applyEvent(marks, event, me);
  if (next !== marks) useChatLive.setState({ marks: next });
  if (event.type === "message") notice(event);
  if (event.type === "read" || event.type === "gone") dismissNotices(event.conversationId);
  for (const listener of listeners) listener(event);
}

const wait = (ms: number, signal: AbortSignal) =>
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
  const answer = await fetch("/api/chat/stream", {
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
      takeEvent(event);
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
  if (typeof BroadcastChannel !== "undefined") {
    const mine = new BroadcastChannel(`grafito.chat:${me}`);
    channel = mine;
    mine.onmessage = ({ data }: MessageEvent<Passed>) => {
      if ("event" in data) takeEvent(data.event);
      else if ("marks" in data) {
        if (!leading) takeEvent({ type: "hello", marks: data.marks });
      } else if ("seen" in data) {
        if (leading && !visible()) seen.add(data.seen);
      } else if (leading) mine.postMessage({ marks: useChatLive.getState().marks });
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
export function startChat(me: string): () => void {
  stopChat();
  useChatLive.setState({ me, marks: {} });
  let ended = false;
  const go = () => {
    if (ended) return;
    const stop = run(me);
    stopRun = () => {
      stop();
      channel = null;
      leading = false;
      stopRun = null;
      useChatLive.setState({ marks: {} });
      useChatNotices.setState({ notices: [] });
    };
  };
  const idle = typeof requestIdleCallback === "function";
  const timer = idle ? requestIdleCallback(go, { timeout: 3000 }) : window.setTimeout(go, 1500);
  return () => {
    ended = true;
    if (idle) cancelIdleCallback(timer);
    else clearTimeout(timer);
    stopChat();
  };
}

export function stopChat(): void {
  stopRun?.();
}

export const useUnread = () => useChatLive((state) => totalUnread(state.marks));
