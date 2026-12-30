import type { CallEvent } from "./calls";
import type { ChatEvent, Mark } from "./chat";
import type { Notice } from "./notices";

/**
 * What the server tells an open browser, by the one connection it keeps (server/live-hub.ts). It is
 * of the core: each module says its own by it, and the others arrive with any of them off.
 */
export type LiveEvent =
  /** The first one: what is unread, in the bell and in each conversation. */
  | { type: "hello"; marks: Record<string, Mark>; notices?: number }
  /** For the bell (domain/notices.ts): one more, or how many are left unread. */
  | { type: "notice"; notice: Notice }
  | { type: "notices"; unread: number }
  /** Something may have been missed: the browser starts again. */
  | { type: "resync" }
  /** Video calls (domain/calls.ts), which may be used without the chat. */
  | { type: "call"; call: CallEvent }
  /** A work package changed, or several (null): whoever shows them reads them again. */
  | { type: "work"; projectId: string; packageId: string | null; version: number | null }
  | ChatEvent;

/** The kinds that only whoever has the chat is told. */
const OF_CHAT: Record<ChatEvent["type"], true> = {
  message: true,
  changed: true,
  reactions: true,
  typing: true,
  read: true,
  conversation: true,
  gone: true,
  keys: true,
};
export const isOfChat = (event: LiveEvent): boolean => event.type in OF_CHAT;

/** A complete event at the start of `buffer` (server-sent events), and what is left. */
export function takeEvents(buffer: string): { events: LiveEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: LiveEvent[] = [];
  for (const part of parts) {
    if (!part.startsWith("data: ")) continue;
    try {
      events.push(JSON.parse(part.slice(6)) as LiveEvent);
    } catch {
      // A broken line is not an event.
    }
  }
  return { events, rest };
}
