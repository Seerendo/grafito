import { create } from "zustand";
import { opened, openMessages, openPreviews } from "./open-sealed";
import { onLive, hear as takeEvent, useLive } from "@/app/live";
import { loadMyShares } from "@/app/shares";
import {
  applyChange,
  applyQuote,
  applyReactions,
  mergeMessages,
  type ChatFile,
  type ChatMention,
  type ChatMessage,
  type Conversation,
  type Quote,
} from "@/domain/chat";
import type { LiveEvent } from "@/domain/live";
import type { ItemPick } from "@/server/chat-items";
import { uuid } from "@/lib/uuid";
import {
  chatChange,
  chatDropFile,
  chatList,
  chatMessages,
  chatOnline,
  chatPass,
  chatReact,
  chatRead,
  chatSend,
  chatTyping,
} from "@/server/chat.functions";

/**
 * What the open chat window shows: the conversations and the messages of those looked at. It
 * hears the events of live.ts while the window is open and forgets everything when it closes,
 * but for what was being written.
 */

/** What is being sent: the files already stored, and what was picked from Grafito. */
export type Outgoing = {
  text: string;
  mentions?: ChatMention[];
  files?: ChatFile[];
  items?: (ItemPick & { title: string })[];
  /** Share the items of one's own with whoever is in the conversation. */
  give?: boolean;
  /** The message it answers. */
  reply?: Quote;
};
export type Pending = Outgoing & { id: string; error: string };
type Thread = {
  messages: ChatMessage[];
  /** There are older ones. */
  more: boolean;
  /** There are newer ones: it shows a piece from far back, where a search or an answer led. */
  later: boolean;
  loading: boolean;
  /** Written here and not yet on the server. */
  pending: Pending[];
  /** Opens the files of the conversation (routes/api/chat/files.$id.ts), until then. */
  pass: string;
  passUntil: number;
};

type State = {
  conversations: Conversation[] | null;
  /** The person is of another instance: what they write here is kept here. */
  guest: boolean;
  threads: Record<string, Thread>;
  /** The conversation on screen, kept when everything is read again. */
  current: string | null;
  error: string;
  /** Who is writing where, and until when it is believed. */
  typing: Record<string, { userId: string; name: string; until: number }[]>;
  /** Those with a direct conversation who have Grafito open. */
  online: ReadonlySet<string>;
  /** The message to go to. Each time it is another object. */
  target: { conversationId: string; seq: number } | null;
};

const EMPTY: State = {
  conversations: null,
  guest: false,
  threads: {},
  current: null,
  error: "",
  typing: {},
  online: new Set(),
  target: null,
};
export const useChatStore = create<State>(() => EMPTY);

const NO_THREAD: Thread = {
  messages: [],
  more: false,
  later: false,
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
/** Goes up when something else than the person writes in a draft: its field starts again with it. */
export const useDraftTurns = create<Record<string, number>>(() => ({}));

/** Leave something written in a conversation, after what was there. It is not sent. */
export function addToDraft(conversationId: string, text: string): void {
  const old = drafts.get(conversationId) ?? "";
  drafts.set(conversationId, old && !/\s$/.test(old) ? `${old} ${text}` : old + text);
  useDraftTurns.setState((turns) => ({ [conversationId]: (turns[conversationId] ?? 0) + 1 }));
}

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
/** The messages that arrive while the list is read: the answer may be from before them. */
let meanwhile: ChatMessage[] = [];

/** Read the conversations; asked for meanwhile, once more at the end. */
export function loadList(): Promise<void> {
  if (listing) {
    again = true;
    return listing;
  }
  listing = (async () => {
    do {
      again = false;
      meanwhile = [];
      const answer = await chatList().catch(() => null);
      // Asked for again meanwhile: this answer may lack what was just made.
      if (again) continue;
      if (answer?.ok) {
        const conversations = await openPreviews(answer.conversations);
        if (again) continue;
        set({ conversations, guest: answer.guest, error: "" });
        for (const message of meanwhile) bringUp(message);
      } else set({ error: answer?.error ?? FAILED });
    } while (again);
  })().finally(() => {
    listing = null;
    meanwhile = [];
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
  const page = await openMessages(answer.messages);
  setThread(id, (now) => {
    if (older)
      return { loading: false, more: answer.more, messages: mergeMessages(page, now.messages) };
    // What arrived while it was being read is newer than the page.
    const last = page.at(-1)?.seq ?? 0;
    const newer = now.messages.filter((message) => message.seq > last);
    const sent = new Set(page.map((message) => message.id));
    // What was loaded going up stays, if nothing is missing between it and the page.
    const start = page[0]?.seq ?? 0;
    const above = now.later ? [] : now.messages.filter((message) => message.seq < start);
    const joined = above.at(-1)?.seq === start - 1;
    return {
      loading: false,
      more: joined ? now.more : answer.more,
      later: false,
      pass,
      passUntil,
      messages: mergeMessages(joined ? above : [], [...page, ...newer]),
      pending: now.pending.filter((item) => !sent.has(item.id)),
    };
  });
}

/** Going down from a piece far back: the messages after it. */
export async function loadLater(id: string): Promise<void> {
  const thread = get().threads[id];
  const after = thread?.messages.at(-1)?.seq;
  if (!thread?.later || thread.loading || after === undefined) return;
  setThread(id, () => ({ loading: true }));
  const answer = await chatMessages({
    data: { conversationId: id, before: null, after },
  }).catch(() => null);
  const more = answer?.ok ? await openMessages(answer.messages) : [];
  setThread(id, ({ messages, later }) =>
    answer?.ok && later
      ? { loading: false, later: answer.later, messages: mergeMessages(messages, more) }
      : { loading: false },
  );
}

const AROUND = 20;

/** Show a message, however far back it is, with some of what came before and after it. */
export async function goTo(conversationId: string, seq: number): Promise<void> {
  const there = () => get().threads[conversationId]?.messages.some((item) => item.seq === seq);
  if (!there()) {
    setThread(conversationId, () => ({ loading: true }));
    const answer = await chatMessages({
      data: { conversationId, before: seq + AROUND },
    }).catch(() => null);
    if (!answer?.ok) {
      setThread(conversationId, () => ({ loading: false }));
      set({ error: answer?.error ?? FAILED });
      return;
    }
    const { more, pass, passUntil } = answer;
    const messages = await openMessages(answer.messages);
    const last = get().conversations?.find((item) => item.id === conversationId)?.last ?? 0;
    const later = (messages.at(-1)?.seq ?? 0) < last;
    setThread(conversationId, () => ({ loading: false, messages, more, later, pass, passUntil }));
  }
  set({ target: { conversationId, seq } });
}

/** Ask again who is there. */
export async function loadOnline(): Promise<void> {
  const answer = await chatOnline().catch(() => null);
  if (!answer?.ok) return;
  const now = get().online;
  // The same people: nothing is drawn again.
  if (answer.online.length !== now.size || answer.online.some((id) => !now.has(id)))
    set({ online: new Set(answer.online) });
}

const TYPING_MS = 5000;

function setTyping(conversationId: string, userId: string, name: string | null): void {
  const now = Date.now();
  const all = get().typing;
  const others = (all[conversationId] ?? []).filter(
    (item) => item.userId !== userId && item.until > now,
  );
  if (name === null && others.length === (all[conversationId] ?? []).length) return;
  if (name !== null) {
    others.push({ userId, name, until: now + TYPING_MS });
    setTimeout(() => {
      const one = get().typing[conversationId]?.find((item) => item.userId === userId);
      if (one && one.until <= Date.now()) setTyping(conversationId, userId, null);
    }, TYPING_MS + 50);
  }
  set({ typing: { ...all, [conversationId]: others } });
}

const TELL_MS = 3000;
let told = { at: 0, conversationId: "" };

/** Say that one is writing here, now and then. */
export function tellTyping(conversationId: string): void {
  const now = Date.now();
  if (told.conversationId === conversationId && now - told.at < TELL_MS) return;
  const conversation = get().conversations?.find((item) => item.id === conversationId);
  // Nobody would see it, or it may be the whole organization.
  if (!conversation || conversation.kind === "space") return;
  if (conversation.peerId && !get().online.has(conversation.peerId)) return;
  told = { at: now, conversationId };
  void chatTyping({ data: { conversationId } }).catch(() => undefined);
}

/** A new pass for the files of a conversation, when the one there is has expired or is about to. */
export async function renewPass(id: string): Promise<void> {
  const answer = await chatPass({ data: { conversationId: id } }).catch(() => null);
  if (answer?.ok) setThread(id, () => ({ pass: answer.pass, passUntil: answer.passUntil }));
}

/** At the end of a long conversation, keep only its last messages. */
export function trimThread(id: string): void {
  const thread = get().threads[id];
  if (thread && !thread.later && thread.messages.length > MAX_SHOWN)
    setThread(id, ({ messages }) => ({ messages: messages.slice(-KEEP_SHOWN), more: true }));
}

const byRecent = (a: Conversation, b: Conversation) => b.lastAt - a.lastAt;

function putMessage(message: ChatMessage): void {
  const { conversationId: id, seq } = message;
  const state = get();
  const thread = state.threads[id];
  if (message.authorId) setTyping(id, message.authorId, null);
  // Looking far back, what is new is read on coming down.
  if (thread?.later)
    setThread(id, ({ pending }) => ({ pending: pending.filter((item) => item.id !== message.id) }));
  else if (thread) {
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
  if (listing) meanwhile.push(message);
  bringUp(message);
}

/** The conversation of a message goes first in the list and shows it. */
function bringUp(message: ChatMessage): void {
  const { conversationId: id, seq } = message;
  const state = get();
  if (!state.conversations?.some((item) => item.id === id)) {
    if (state.conversations) void loadList();
    return;
  }
  const mine = message.authorId === useLive.getState().me;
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

function hear(event: LiveEvent): void {
  switch (event.type) {
    case "hello": {
      // The connection started again: what happened meanwhile is on the server.
      const { current, threads } = get();
      set({ threads: current && threads[current] ? { [current]: threads[current] } : {} });
      void loadList();
      if (current && !threads[current]?.later) void loadThread(current);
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
          messages: messages.map((item) =>
            item.seq === message.seq ? applyChange(item, message) : applyQuote(item, message),
          ),
        }));
      setConversation(id, (item) => (item.last === message.seq ? { preview: message } : {}));
      return;
    }
    case "reactions": {
      const { me } = useLive.getState();
      if (get().threads[event.conversationId])
        setThread(event.conversationId, ({ messages }) => ({
          messages: messages.map((item) =>
            item.seq === event.seq
              ? { ...item, reactions: applyReactions(item.reactions, event, me) }
              : item,
          ),
        }));
      return;
    }
    case "keys":
      if (!event.lack) void openLocked();
      return;
    case "typing":
      setTyping(event.conversationId, event.userId, event.name);
      return;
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

/** Read again what could not be opened: its key may be here now. */
export async function openLocked(): Promise<void> {
  const { conversations, threads, current } = get();
  if (conversations?.some((item) => item.preview?.locked)) void loadList();
  const locked = Object.entries(threads).filter(([, thread]) =>
    thread.messages.some((message) => message.locked || message.reply?.locked),
  );
  if (!locked.length) return;
  set((state) => ({
    threads: Object.fromEntries(
      Object.entries(state.threads).filter(
        ([id]) => id === current || !locked.some(([other]) => other === id),
      ),
    ),
  }));
  const mine = locked.find(([id]) => id === current);
  if (!mine) return;
  const messages = await openMessages(mine[1].messages);
  const now = new Map(messages.map((message) => [message.seq, message]));
  setThread(mine[0], (thread) => ({
    messages: thread.messages.map((message) =>
      message.locked || message.reply?.locked ? (now.get(message.seq) ?? message) : message,
    ),
  }));
}

/** While the window is open. */
export function attachChat(): () => void {
  const stop = onLive(hear);
  void loadList();
  return () => {
    stop();
    clearTimeout(reading);
    set(EMPTY);
  };
}

async function deliver(conversationId: string, item: Pending) {
  const keys = await import("./keys");
  const again = async (tries: number): Promise<Awaited<ReturnType<typeof chatSend>>> => {
    const sealed = await keys.seal(conversationId, item.id, item.text);
    if ("error" in sealed) return { ok: false, error: sealed.error };
    const answer = await chatSend({
      data: {
        conversationId,
        id: item.id,
        ...sealed,
        files: item.files?.map(({ id, width, height }) => ({ id, width, height })),
        items: item.items?.map(({ kind, id, shareId }) => ({ kind, id, shareId })),
        give: item.give,
        mentions: item.mentions,
        reply: item.reply?.seq,
      },
    });
    if (answer.ok || !answer.keys || tries <= 1) return answer;
    keys.forget(conversationId);
    return again(tries - 1);
  };
  const answer = await again(3).catch(() => null);
  if (answer?.ok) {
    putMessage(await opened(answer.message));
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
  // Written while looking far back: down to where it goes.
  if (get().threads[conversationId]?.later) void loadThread(conversationId);
  told = { at: 0, conversationId: "" };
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
export async function change(
  message: ChatMessage,
  text: string | null,
  mentions: ChatMention[] = [],
): Promise<string> {
  const { conversationId, seq } = message;
  const keys = await import("./keys");
  const again = async (tries: number): Promise<Awaited<ReturnType<typeof chatChange>>> => {
    const sealed = text ? await keys.seal(conversationId, message.id, text.trim()) : { text };
    if ("error" in sealed) return { ok: false, error: sealed.error };
    const answer = await chatChange({ data: { conversationId, seq, mentions, ...sealed } });
    if (answer.ok || !answer.keys || tries <= 1) return answer;
    keys.forget(conversationId);
    return again(tries - 1);
  };
  const answer = await again(3).catch(() => null);
  if (!answer?.ok) return answer?.error ?? FAILED;
  hear({ type: "changed", message: await opened(answer.message) });
  return "";
}

/** Put or take away a reaction. Returns what went wrong. */
export async function react(message: ChatMessage, emoji: string, on: boolean): Promise<string> {
  const { conversationId, seq } = message;
  const answer = await chatReact({ data: { conversationId, seq, emoji, on } }).catch(() => null);
  if (!answer?.ok) return answer?.error ?? FAILED;
  hear(answer.event);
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
