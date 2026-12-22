import type { ChatMessage, Conversation, Quote } from "@/domain/chat";

/**
 * Messages as they come from the server, with their text opened. What is not encrypted passes as
 * it is, and the keys (keys.ts) are only loaded when something is.
 */

type Text = Pick<ChatMessage, "id" | "authorId" | "text" | "deleted" | "epoch" | "locked">;

const closed = (message: Text) =>
  message.epoch !== undefined && !message.deleted && (message.text !== "" || message.locked);

export const isSealed = (message: ChatMessage): boolean =>
  Boolean(closed(message) || message.reply?.sealed);

/** What stays when there is no key: its text, closed, to try again when there is one. */
export const lockedOf = <T extends Text>(message: T): T =>
  closed(message) ? { ...message, locked: true } : message;

async function text<T extends Text>(conversationId: string, message: T): Promise<T> {
  if (!closed(message)) return message;
  const { readSealed } = await import("./keys");
  const { id, authorId, epoch } = message;
  const said = await readSealed({ conversationId, id, authorId, epoch: epoch! }, message.text);
  if (said === null) return lockedOf(message);
  const { locked: _locked, ...rest } = message;
  return { ...rest, text: said } as T;
}

async function quote(conversationId: string, reply: Quote): Promise<Quote> {
  const { sealed, ...rest } = reply;
  if (!sealed) return reply;
  const { readSealed } = await import("./keys");
  const said = await readSealed({ conversationId, ...sealed }, reply.text);
  if (said === null) return { ...reply, locked: true };
  const { locked: _locked, ...open } = rest;
  return { ...open, text: said.slice(0, 160) };
}

export async function opened(message: ChatMessage): Promise<ChatMessage> {
  if (!isSealed(message)) return message;
  const own = await text(message.conversationId, message);
  return own.reply?.sealed
    ? { ...own, reply: await quote(message.conversationId, own.reply) }
    : own;
}

export const openMessages = async (messages: ChatMessage[]): Promise<ChatMessage[]> =>
  messages.some(isSealed) ? Promise.all(messages.map(opened)) : messages;

export const openPreviews = async (list: Conversation[]): Promise<Conversation[]> =>
  Promise.all(
    list.map(async (item) =>
      item.preview && closed(item.preview)
        ? { ...item, preview: await text(item.id, item.preview) }
        : item,
    ),
  );
