import { create } from "zustand";
import type { ChatItem, ItemView } from "@/domain/chat";
import { chatItems } from "@/server/chat.functions";

/**
 * How the person sees the items of Grafito in the messages on screen. Asked together, and again
 * when a conversation is opened later: access is given and taken away.
 */

const FRESH_MS = 60_000;
const MAX_ASKED = 200;

/** Undefined while it is not known; null when they may not open it. */
export const useItemViews = create<Record<string, ItemView | null>>(() => ({}));

export const itemKey = (item: ChatItem) => `${item.kind}:${item.ownerId}:${item.id}`;

const asked = new Map<string, number>();
let waiting = new Map<string, ChatItem>();
let timer: ReturnType<typeof setTimeout> | undefined;

async function ask(): Promise<void> {
  const items = [...waiting.values()];
  waiting = new Map();
  for (let from = 0; from < items.length; from += MAX_ASKED) {
    const some = items.slice(from, from + MAX_ASKED);
    const answer = await chatItems({ data: { items: some } }).catch(() => null);
    if (!answer?.ok) {
      for (const item of some) asked.delete(itemKey(item));
      continue;
    }
    useItemViews.setState(
      Object.fromEntries(some.map((item, index) => [itemKey(item), answer.views[index] ?? null])),
    );
  }
}

export function wantItem(item: ChatItem): void {
  const key = itemKey(item);
  const now = Date.now();
  if (now - (asked.get(key) ?? 0) < FRESH_MS) return;
  asked.set(key, now);
  waiting.set(key, item);
  clearTimeout(timer);
  timer = setTimeout(() => void ask(), 30);
}
