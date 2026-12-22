import { create } from "zustand";
import { onChatEvent, takeEvent, useChatLive } from "@/app/chat/live";
import { loadMyShares } from "@/app/shares";
import {
  mergeMessages,
  type ChatEvent,
  type ChatFile,
  type ChatMessage,
  type Conversation,
} from "@/domain/chat";
import type { ItemPick } from "@/server/chat-items";
import { uuid } from "@/lib/uuid";
import {
  chatChange,
  chatDropFile,
  chatList,
  chatMessages,
  chatPass,
  chatRead,
  chatSend,
} from "@/server/chat.functions";

/**
 * What the open chat window shows: the conversations and the messages of those looked at. It
 * hears the events of live.ts while the window is open and forgets everything when it closes,
 * but for what was being written.
 */

/** What is being sent: the files already stored, and what was picked from Grafito. */
export type Outgoing = {
  text: string;
  files?: ChatFile[];
  items?: (ItemPick & { title: string })[];
  /** Share the items of one's own with whoever is in the conversation. */
  give?: boolean;
};
export type Pending = Outgoing & { id: string; error: string };
type Thread = {
  messages: ChatMessage[];
  /** There are older ones. */
  more: boolean;
  loading: boolean;
  /** Written here and not yet on the server. */
  pending: Pending[];
  /** Opens the files of the conversation (routes/api/chat/files.$id.ts), until then. */
  pass: string;
  passUntil: number;
};

type State = {
  conversations: Conversation[] | null;
  threads: Record<string, Thread>;
  /** The conversation on screen, kept when everything is read again. */
  current: string | null;
  error: string;
};

const EMPTY: State = { conversations: null, threads: {}, current: null, error: "" };
export const useChatStore = create<State>(() => EMPTY);

const NO_THREAD: Thread = {
  messages: [],
  more: false,
  loading: false,
  pending: [],
  pass: "",
  passUntil: 0,
};
const FAILED = "No se pudo completar.";
/** Past this many, the oldest leave the screen while the person is at the end. */
const MAX_SHOWN = 300;
const KEEP_SHOWN = 150;

/** What was left unsent in each conversation, for as long as the page lives. */
export const drafts = new Map<string, string>();

const set = useChatStore.setState;
const get = useChatStore.getState;

function setThread(id: string, change: (thread: Thread) => Partial<Thread>): void {
  set((state) => {
    const thread = state.threads[id] ?? NO_THREAD;
    return { threads: { ...state.threads, [id]: { ...thread, ...change(thread) } } };
  });
}

function setConversation(id: string, change: (item: Conversation) => Partial<Conversation>) {
  set((state) => ({
    conversations:
      state.conversations?.map((item) => (item.id === id ? { ...item, ...change(item) } : item)) ??
      null,
  }));
}

let listing: Promise<void> | null = null;
let again = false;

/** Read the conversations; asked for meanwhile, once more at the end. */
export function loadList(): Promise<void> {
  if (listing) {
    again = true;
    return listing;
  }
  listing = (async () => {
    do {
      again = false;
      const answer = await chatList().catch(() => null);
      // Asked for again meanwhile: this answer may lack what was just made.
      if (again) continue;
      if (answer?.ok) set({ conversations: answer.conversations, error: "" });
      else set({ error: answer?.error ?? FAILED });
    } while (again);
  })().finally(() => {
    listing = null;
  });
  return listing;
}

/** Show one that was just made or found: it opens at once, without waiting for the list. */
export function putConversation(conversation: Conversation): void {
  set((state) => ({
    conversations: [
      conversation,
      ...(state.conversations?.filter((item) => item.id !== conversation.id) ?? []),
    ],
  }));
  void loadList();
}

/** The last messages of a conversation, or the ones before those shown. */
export async function loadThread(id: string, older = false): Promise<void> {
  const thread = get().threads[id] ?? NO_THREAD;
  if (older && (thread.loading || !thread.more)) return;
  const before = older ? (thread.messages[0]?.seq ?? null) : null;
  setThread(id, () => ({ loading: true }));
  const answer = await chatMessages({ data: { conversationId: id, before } }).catch(() => null);
  if (!answer?.ok) {
    setThread(id, () => ({ loading: false }));
    set({ error: answer?.error ?? FAILED });
    return;
  }
  const { pass, passUntil } = answer;
  setThread(id, (now) => {
    const page = answer.messages;
    if (older)
      return { loading: false, more: answer.more, messages: mergeMessages(page, now.messages) };
    // What arrived while it was being read is newer than the page.
    const last = page.at(-1)?.seq ?? 0;
    const newer = now.messages.filter((message) => message.seq > last);
    const sent = new Set(page.map((message) => message.id));
    return {
      loading: false,
      more: answer.more,
      pass,
      passUntil,
      messages: mergeMessages(page, newer),
      pending: now.pending.filter((item) => !sent.has(item.id)),
    };
  });
}

/** A new pass for the files of a conversation, when the one there is has expired or is about to. */
export async function renewPass(id: string): Promise<void> {
  const answer = await chatPass({ data: { conversationId: id } }).catch(() => null);
  if (answer?.ok) setThread(id, () => ({ pass: answer.pass, passUntil: answer.passUntil }));
}

/** At the end of a long conversation, keep only its last messages. */
export function trimThread(id: string): void {
  const thread = get().threads[id];
  if (thread && thread.messages.length > MAX_SHOWN)
    setThread(id, ({ messages }) => ({ messages: messages.slice(-KEEP_SHOWN), more: true }));
}

const byRecent = (a: Conversation, b: Conversation) => b.lastAt - a.lastAt;

function putMessage(message: ChatMessage): void {
  const { conversationId: id, seq } = message;
  const state = get();
  const thread = state.threads[id];
  if (thread) {
    const last = thread.messages.at(-1)?.seq;
    // One is missing in between: read them again.
    if (last !== undefined && seq > last + 1) void loadThread(id);
    setThread(id, (now) => ({
      messages: mergeMessages(now.messages, [message]),
      pending: now.pending.some((item) => item.id === message.id)
        ? now.pending.filter((item) => item.id !== message.id)
        : now.pending,
    }));
  }
  if (!state.conversations?.some((item) => item.id === id)) {
    if (state.conversations) void loadList();
    return;
  }
  const mine = message.authorId === useChatLive.getState().me;
  set({
    conversations: state.conversations
      .map((item) =>
        item.id !== id || seq < item.last
          ? item
          : {
              ...item,
              last: seq,
              lastAt: message.at,
              read: mine ? seq : item.read,
              preview: message,
            },
      )
      .sort(byRecent),
  });
}

function hear(event: ChatEvent): void {
  switch (event.type) {
    case "hello": {
      // The connection started again: what happened meanwhile is on the server.
      const { current, threads } = get();
      set({ threads: current && threads[current] ? { [current]: threads[current] } : {} });
      void loadList();
      if (current) void loadThread(current);
      return;
    }
    case "message":
      putMessage(event.message);
      return;
    case "changed": {
      const { message } = event;
      const id = message.conversationId;
      if (get().threads[id])
        setThread(id, ({ messages }) => ({
          messages: messages.map((item) => (item.seq === message.seq ? message : item)),
        }));
      setConversation(id, (item) => (item.last === message.seq ? { preview: message } : {}));
      return;
    }
    case "read":
      setConversation(event.conversationId, (item) => ({ read: Math.max(item.read, event.seq) }));
      return;
    case "conversation":
      if (event.mark) setConversation(event.conversationId, () => ({ muted: event.mark!.muted }));
      else void loadList();
      return;
    case "gone":
      set((state) => {
        const { [event.conversationId]: _gone, ...threads } = state.threads;
        return {
          threads,
          conversations:
            state.conversations?.filter((item) => item.id !== event.conversationId) ?? null,
        };
      });
  }
}

/** While the window is open. */
export function attachChat(): () => void {
  const stop = onChatEvent(hear);
  void loadList();
  return () => {
    stop();
    clearTimeout(reading);
    set(EMPTY);
  };
}

async function deliver(conversationId: string, item: Pending) {
  const answer = await chatSend({
    data: {
      conversationId,
      id: item.id,
      text: item.text,
      files: item.files?.map(({ id, width, height }) => ({ id, width, height })),
      items: item.items?.map(({ kind, id, shareId }) => ({ kind, id, shareId })),
      give: item.give,
    },
  }).catch(() => null);
  if (answer?.ok) {
    putMessage(answer.message);
    if (item.give && item.items?.length) void loadMyShares();
  } else
    setThread(conversationId, ({ pending }) => ({
      pending: pending.map((other) =>
        other.id === item.id
          ? { ...other, error: answer?.error ?? "No se pudo enviar el mensaje." }
          : other,
      ),
    }));
}

/** Each conversation's messages leave in the order they were written. */
const queues = new Map<string, Promise<void>>();

function enqueue(conversationId: string, item: Pending): void {
  const next = (queues.get(conversationId) ?? Promise.resolve()).then(() =>
    deliver(conversationId, item),
  );
  queues.set(conversationId, next);
  void next.then(() => {
    if (queues.get(conversationId) === next) queues.delete(conversationId);
  });
}

/** Shown at once; it settles when the server numbers it. */
export function send(conversationId: string, what: Outgoing): void {
  const item = { ...what, id: uuid(), text: what.text.trim(), error: "" };
  if (!item.text && !item.files?.length && !item.items?.length) return;
  setThread(conversationId, ({ pending }) => ({ pending: [...pending, item] }));
  enqueue(conversationId, item);
}

/** With the same id: if it did arrive the first time, it is not written twice. */
export function retry(conversationId: string, item: Pending): void {
  setThread(conversationId, ({ pending }) => ({
    pending: pending.map((other) => (other.id === item.id ? { ...other, error: "" } : other)),
  }));
  enqueue(conversationId, item);
}

export function discard(conversationId: string, id: string): void {
  const item = get().threads[conversationId]?.pending.find((other) => other.id === id);
  for (const file of item?.files ?? [])
    void chatDropFile({ data: { id: file.id } }).catch(() => undefined);
  setThread(conversationId, ({ pending }) => ({
    pending: pending.filter((item) => item.id !== id),
  }));
}

/** Change a message of one's own, or delete it with null. Returns what went wrong. */
export async function change(message: ChatMessage, text: string | null): Promise<string> {
  const { conversationId, seq } = message;
  const answer = await chatChange({ data: { conversationId, seq, text } }).catch(() => null);
  if (!answer?.ok) return answer?.error ?? FAILED;
  hear({ type: "changed", message: answer.message });
  return "";
}

const READ_MS = 700;
let reading: ReturnType<typeof setTimeout> | undefined;

/** Seen up to here: at once on the screen, and to the server when the person stops for a moment. */
export function sawUpTo(conversationId: string, seq: number): void {
  takeEvent({ type: "read", conversationId, seq });
  clearTimeout(reading);
  reading = setTimeout(
    () => void chatRead({ data: { conversationId, seq } }).catch(() => undefined),
    READ_MS,
  );
}
