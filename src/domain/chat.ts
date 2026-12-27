import type { CallEvent } from "./calls";
import type { Notice } from "./notices";
import type { WindowView } from "./vault/windows";

/** What the chat's server and browser share: its shapes, its limits and how unread is told. */

export const MAX_TEXT = 8000;
export const MAX_NAME = 80;
/** What Administration may set about how long messages are kept. */
export const MAX_KEEP_DAYS = 3650;
export const MIN_KEEP_MESSAGES = 10;
export const MAX_KEEP_MESSAGES = 1_000_000;
/** Letters to look for: with fewer no index helps, as half of what was written has them. */
export const MIN_SEARCH = 3;
/** People in a group. A workspace's channel has everyone in its organization. */
export const MAX_MEMBERS = 500;
/** Messages one answer carries. */
export const PAGE = 50;

/** Files and items of Grafito one message takes, each. */
export const MAX_EXTRAS = 10;

/** A file sent in a message (server/chat-files.ts). */
export type ChatFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Of a picture: its room is kept before it arrives. */
  width: number | null;
  height: number | null;
};

/** A document or a folder of Grafito in a message; its title is asked for by each reader. */
export type ChatItem = {
  kind: "document" | "portfolio";
  ownerId: string;
  id: string;
  /** Its public link, when it had one. */
  link?: string;
};

/** How somebody who may open an item sees it. */
export type ItemView = {
  title: string;
  type: "note" | "file" | "folder";
  /** The window that shows it (domain/vault/windows.ts), or the page of its public link. */
  view?: WindowView;
  href?: string;
};

/** Somebody named in a message with @: the text says `@name`, and this says who it is. */
export type ChatMention = { id: string; name: string };
/** Everybody in a group. */
export const EVERYBODY = "*";
export const MAX_MENTIONS = 50;

/** The message another one answers, as it is now. */
export type Quote = {
  seq: number;
  author: string;
  text: string;
  deleted: boolean;
  /** Its text is closed: what is needed to open it. */
  sealed?: { id: string; authorId: string | null; epoch: number };
  locked?: boolean;
};

/** The usual ones to answer a message with, before the person has used others. */
export const EMOJIS = ["👍", "❤️", "😂", "🎉", "😮", "😢", "🙏", "✅"] as const;
/** Different ones in one message. */
export const MAX_REACTIONS = 30;

let emoji: RegExp | undefined;
/** One emoji and nothing else. */
export const isEmoji = (text: string) =>
  text.length <= 32 && (emoji ??= new RegExp("^\\p{RGI_Emoji}$", "v")).test(text);

/** Up to this many emojis alone are shown big. */
const FEW = 6;
/** The message is only a few emojis. */
export const onlyEmojis = (text: string) =>
  text.length <= FEW * 12 &&
  /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s)+$/u.test(text) &&
  /\p{Extended_Pictographic}/u.test(text) &&
  [...new Intl.Segmenter().segment(text.replace(/\s/g, ""))].length <= FEW;

/** Names said of who reacted; the rest are counted. */
export const MAX_NAMED = 12;

export type Reaction = { emoji: string; count: number; mine: boolean; names: string[] };

export type ConversationKind = "direct" | "group" | "space";

export type ChatMessage = {
  conversationId: string;
  seq: number;
  id: string;
  /** Null when the account is gone. */
  authorId: string | null;
  author: string;
  kind: "text" | "system";
  text: string;
  /** The key its text is closed with (domain/chat-crypto.ts). Opened, it is kept as a mark. */
  epoch?: number;
  /** This browser could not open it. */
  locked?: boolean;
  at: number;
  editedAt: number | null;
  deleted: boolean;
  files?: ChatFile[];
  items?: ChatItem[];
  mentions?: ChatMention[];
  reply?: Quote;
  reactions?: Reaction[];
};

/** What somebody may do in a conversation; see server/chat-posting.ts. */
export type Posting = "read" | "write" | "all";

export type Conversation = {
  id: string;
  kind: ConversationKind;
  name: string;
  /** The other person of a direct one; null when their account is gone. */
  peerId: string | null;
  /** Runs the group: its name and its people. */
  admin: boolean;
  /** Runs the workspace of the channel: says who may write in it. */
  runs: boolean;
  posting: Posting;
  muted: boolean;
  last: number;
  read: number;
  lastAt: number;
  /** The last message, shortened. */
  preview: Pick<
    ChatMessage,
    | "id"
    | "author"
    | "authorId"
    | "kind"
    | "text"
    | "deleted"
    | "files"
    | "items"
    | "epoch"
    | "locked"
  > | null;
};

/** How far a conversation goes, how far the person read, and whether it tells them. */
export type Mark = { last: number; read: number; muted: boolean };

/** What the server tells an open browser. */
export type ChatEvent =
  | { type: "hello"; marks: Record<string, Mark>; notices?: number }
  /** For the bell (domain/notices.ts): one more, or how many are left unread. */
  | { type: "notice"; notice: Notice }
  | { type: "notices"; unread: number }
  /** Something may have been missed: the browser starts again. */
  | { type: "resync" }
  | { type: "message"; message: ChatMessage; name: string }
  | { type: "changed"; message: ChatMessage }
  /** How the reactions of a message are now, and which ones are of whoever changed theirs. */
  | {
      type: "reactions";
      conversationId: string;
      seq: number;
      reactions: Omit<Reaction, "mine">[];
      who: string;
      emojis: string[];
    }
  /** Somebody is writing. */
  | { type: "typing"; conversationId: string; userId: string; name: string }
  | { type: "read"; conversationId: string; seq: number }
  /** Its name or its people changed; or, with `mark`, what the person chose for it. */
  | { type: "conversation"; conversationId: string; mark?: Mark }
  | { type: "gone"; conversationId: string }
  /** Keys arrived for the person, or somebody came who may lack one. */
  | { type: "keys"; conversationId: string; lack?: boolean }
  /** Video calls (domain/calls.ts), which may be used without the chat. */
  | { type: "call"; call: CallEvent }
  /** A work package changed, or several (null): whoever shows them reads them again. */
  | { type: "work"; projectId: string; packageId: string | null; version: number | null };

/** What a message says in one line when it has no text: the name of its file, or that it is an item. */
export function shortOf(message: Pick<ChatMessage, "text" | "files" | "items" | "locked">): string {
  if (message.locked) return "Mensaje cifrado";
  if (message.text) return message.text;
  const { files = [], items = [] } = message;
  if (files[0]) return files.length > 1 ? `${files[0].name} (+${files.length - 1})` : files[0].name;
  return items.length ? "Compartió algo de Grafito" : "";
}

export const unreadOf = (mark: Mark) => Math.max(0, mark.last - mark.read);

/** Unread messages of the conversations that are not muted. */
export function totalUnread(marks: Record<string, Mark>): number {
  let total = 0;
  for (const mark of Object.values(marks)) if (!mark.muted) total += unreadOf(mark);
  return total;
}

/**
 * The marks after an event. Everything goes by the number of the message, so one that arrives
 * twice, or that the first answer already counted, changes nothing.
 */
export function applyEvent(
  marks: Record<string, Mark>,
  event: ChatEvent,
  me: string,
): Record<string, Mark> {
  switch (event.type) {
    case "hello":
      return event.marks;
    case "message": {
      const { conversationId: id, seq, authorId } = event.message;
      const old = marks[id] ?? { last: seq - 1, read: seq - 1, muted: false };
      const next = {
        ...old,
        last: Math.max(old.last, seq),
        read: authorId === me ? Math.max(old.read, seq) : old.read,
      };
      return next.last === old.last && next.read === old.read && marks[id]
        ? marks
        : { ...marks, [id]: next };
    }
    case "read": {
      const old = marks[event.conversationId];
      if (!old || old.read >= event.seq) return marks;
      return {
        ...marks,
        [event.conversationId]: {
          ...old,
          read: event.seq,
          last: Math.max(old.last, event.seq),
        },
      };
    }
    case "conversation":
      return event.mark ? { ...marks, [event.conversationId]: event.mark } : marks;
    case "gone": {
      if (!marks[event.conversationId]) return marks;
      const { [event.conversationId]: _gone, ...rest } = marks;
      return rest;
    }
    default:
      return marks;
  }
}

/** The reactions of a message after somebody changed theirs. Said twice, it is the same. */
export function applyReactions(
  now: readonly Reaction[] | undefined,
  event: Extract<ChatEvent, { type: "reactions" }>,
  me: string,
): Reaction[] | undefined {
  if (!event.reactions.length) return undefined;
  const mine =
    event.who === me
      ? new Set(event.emojis)
      : new Set(now?.filter((item) => item.mine).map((item) => item.emoji));
  return event.reactions.map((item) => ({ ...item, mine: mine.has(item.emoji) }));
}

/** A message as it was changed. The event is for everybody: it does not say what each one put. */
export function applyChange(old: ChatMessage, now: ChatMessage): ChatMessage {
  const { reactions } = old;
  return reactions && !now.deleted ? { ...now, reactions } : now;
}

/** What answers a message that was changed shows it as it is now. */
export function applyQuote(message: ChatMessage, changed: ChatMessage): ChatMessage {
  if (message.reply?.seq !== changed.seq) return message;
  return { ...message, reply: quoteOf(changed) };
}

export const quoteOf = (message: ChatMessage): Quote => ({
  seq: message.seq,
  author: message.author,
  text: message.deleted ? "" : shortOf(message).slice(0, 160),
  deleted: message.deleted,
  ...(message.locked ? { locked: true } : {}),
});

/** Messages by number, without repeats; the newest version of each one stays. */
export function mergeMessages(
  have: readonly ChatMessage[],
  more: readonly ChatMessage[],
): ChatMessage[] {
  const last = have.at(-1);
  // Nearly always: the next one, at the end.
  if (more.length === 1 && (!last || more[0]!.seq > last.seq)) return [...have, more[0]!];
  const all = new Map(have.map((message) => [message.seq, message]));
  for (const message of more) all.set(message.seq, message);
  return [...all.values()].sort((a, b) => a.seq - b.seq);
}

export type Piece = { text: string; href?: string };

/** A message's text with its web addresses apart. Only http and https are ever links. */
export function linkPieces(text: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    // The full stop or the bracket after an address is the sentence's.
    let url = match[0].replace(/[.,;:!?»]+$/, "");
    if (url.endsWith(")") && !url.includes("(")) url = url.slice(0, -1);
    if (!URL.canParse(url)) continue;
    if (match.index > from) pieces.push({ text: text.slice(from, match.index) });
    pieces.push({ text: url, href: url });
    from = match.index + url.length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from) });
  return pieces;
}

/** A complete event at the start of `buffer` (server-sent events), and what is left. */
export function takeEvents(buffer: string): { events: ChatEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: ChatEvent[] = [];
  for (const part of parts) {
    if (!part.startsWith("data: ")) continue;
    try {
      events.push(JSON.parse(part.slice(6)) as ChatEvent);
    } catch {
      // A broken line is not an event.
    }
  }
  return { events, rest };
}
