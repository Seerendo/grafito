import { create } from "zustand";
import { announce, joinChat, shownHere, useLive, wait } from "@/app/live";
import { t } from "@/app/i18n";
import { applyEvent, shortOf, totalUnread, type Mark } from "@/domain/chat";
import { plainOf } from "@/domain/chat-format";
import type { LiveEvent } from "@/domain/live";
import { isSealed, lockedOf, opened } from "./open-sealed";

/**
 * What the chat does with its window closed: how many messages are unread, and what was just
 * written. It hears by the connection of the core (app/live.ts). The rest of the chat (store.ts,
 * ChatScreen.tsx) is downloaded when its window opens.
 */

export const useChatLive = create<{ marks: Record<string, Mark> }>(() => ({ marks: {} }));

export type ChatNotice = { id: string; conversationId: string; title: string; text: string };
export const useChatNotices = create<{ notices: ChatNotice[] }>(() => ({ notices: [] }));

const NOTICE_MS = 7000;

/** The conversation on screen: what arrives there needs no notice. */
let watching: string | null = null;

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

function notice(event: Extract<LiveEvent, { type: "message" }>): void {
  const { message, name } = event;
  const { marks } = useChatLive.getState();
  if (
    message.authorId === useLive.getState().me ||
    message.kind === "system" ||
    marks[message.conversationId]?.muted
  )
    return;
  const title = name ? `${message.author} · ${name}` : message.author;
  const said = message.locked ? "" : plainOf(message.text).slice(0, 200);
  const text = said || t(shortOf(message));
  if (!shownHere(message.id)) return announce(message.id, title, text, message.conversationId);
  if (watching === message.conversationId) return;
  const item = { id: message.id, conversationId: message.conversationId, title, text };
  useChatNotices.setState((state) => ({ notices: [...state.notices.slice(-2), item] }));
  setTimeout(() => dismissNotices(item.conversationId, item.id), NOTICE_MS);
}

/** The events that wait for one before them to be opened. */
let turn: Promise<void> | null = null;
/** An event without its key waits no longer than this. */
const OPEN_MS = 6000;

/** An event as it arrived: what is encrypted is opened first, and nothing goes past it. */
function enter(event: LiveEvent, heard: (event: LiveEvent) => void): void {
  if (event.type === "keys") void import("./keys").then((keys) => keys.heard(event));
  const closed = (event.type === "message" || event.type === "changed") && isSealed(event.message);
  if (!turn && !closed) return heard(event);
  const open = async () =>
    closed
      ? {
          ...event,
          message: await Promise.race([
            opened(event.message),
            wait(OPEN_MS, new AbortController().signal).then(() => lockedOf(event.message)),
          ]),
        }
      : event;
  const mine = (turn ?? Promise.resolve())
    .then(open)
    .then(heard)
    .catch(() => undefined)
    .finally(() => {
      if (turn === mine) turn = null;
    });
  turn = mine;
}

function first(event: LiveEvent): void {
  const { marks } = useChatLive.getState();
  const next = applyEvent(marks, event, useLive.getState().me);
  if (next !== marks) useChatLive.setState({ marks: next });
  if (event.type === "message") notice(event);
  if (event.type === "read" || event.type === "gone") dismissNotices(event.conversationId);
}

joinChat({
  enter,
  first,
  marks: () => useChatLive.getState().marks,
  // A mention is told by its own message, unless the conversation is muted.
  tells: ({ kind, conversationId }) =>
    kind === "mention" && !!conversationId && !useChatLive.getState().marks[conversationId]?.muted,
  start: () => useChatLive.setState({ marks: {} }),
  stop: () => {
    useChatLive.setState({ marks: {} });
    useChatNotices.setState({ notices: [] });
  },
});

export const useUnread = () => useChatLive((state) => totalUnread(state.marks));
