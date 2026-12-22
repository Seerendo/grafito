import type { WindowView } from "./vault/windows";

/** What the chat's server and browser share: its shapes, its limits and how unread is told. */

export const MAX_TEXT = 8000;
export const MAX_NAME = 80;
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
  at: number;
  editedAt: number | null;
  deleted: boolean;
  files?: ChatFile[];
  items?: ChatItem[];
};

export type Conversation = {
  id: string;
  kind: ConversationKind;
  name: string;
  /** The other person of a direct one; null when their account is gone. */
  peerId: string | null;
  /** Runs the group: its name and its people. */
  admin: boolean;
  muted: boolean;
  last: number;
  read: number;
  lastAt: number;
  /** The last message, shortened. */
  preview: Pick<
    ChatMessage,
    "author" | "authorId" | "kind" | "text" | "deleted" | "files" | "items"
  > | null;
};

/** How far a conversation goes, how far the person read, and whether it tells them. */
export type Mark = { last: number; read: number; muted: boolean };

/** What the server tells an open browser. */
export type ChatEvent =
  | { type: "hello"; marks: Record<string, Mark> }
  /** Something may have been missed: the browser starts again. */
  | { type: "resync" }
  | { type: "message"; message: ChatMessage; name: string }
  | { type: "changed"; message: ChatMessage }
  | { type: "read"; conversationId: string; seq: number }
  /** Its name or its people changed; or, with `mark`, what the person chose for it. */
  | { type: "conversation"; conversationId: string; mark?: Mark }
  | { type: "gone"; conversationId: string };

/** What a message says in one line when it has no text: the name of its file, or that it is an item. */
export function shortOf(message: Pick<ChatMessage, "text" | "files" | "items">): string {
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
