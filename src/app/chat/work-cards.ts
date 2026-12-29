import { useEffect } from "react";
import { create } from "zustand";
import { onChatEvent } from "@/app/chat/live";
import { MAX_REFS } from "@/domain/projects/refs";
import { workCards } from "@/server/links.functions";
import type { ListedPackage } from "@/server/projects/packages";

/**
 * How the packages named in the messages on screen are. Asked together by their references, never
 * with the message, and again when one of them changes.
 */

export type Card = { package: ListedPackage; works: boolean };
type State = { me: string; cards: Record<string, Card | null> };

/** A card is undefined while it is not known, and null when it is not there or may not be seen. */
export const useWorkCards = create<State>(() => ({ me: "", cards: {} }));

const FRESH_MS = 60_000;
const asked = new Map<string, number>();
/** How many messages show each one. */
const shown = new Map<string, number>();
let waiting = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

async function ask(): Promise<void> {
  const refs = [...waiting];
  waiting = new Set();
  for (let from = 0; from < refs.length; from += MAX_REFS) {
    const some = refs.slice(from, from + MAX_REFS);
    const answer = await workCards({ data: { refs: some } }).catch(() => null);
    if (!answer?.ok) {
      for (const ref of some) asked.delete(ref);
      continue;
    }
    const found = new Map(answer.cards.map(({ asked: ref, ...card }) => [ref, card]));
    useWorkCards.setState(({ cards }) => ({
      me: answer.me,
      cards: { ...cards, ...Object.fromEntries(some.map((ref) => [ref, found.get(ref) ?? null])) },
    }));
  }
}

function want(ref: string, now = false): void {
  if (!now && Date.now() - (asked.get(ref) ?? 0) < FRESH_MS) return;
  asked.set(ref, Date.now());
  waiting.add(ref);
  clearTimeout(timer);
  timer = setTimeout(() => void ask(), now ? 300 : 30);
}

/** Read again one that was just changed from here. */
export const cardChanged = (ref: string) => want(ref, true);

let stop: (() => void) | null = null;
function listen(): void {
  stop ??= onChatEvent((event) => {
    if (event.type === "hello" || event.type === "resync")
      for (const ref of shown.keys()) want(ref, true);
    if (event.type !== "work") return;
    const { cards } = useWorkCards.getState();
    for (const ref of shown.keys()) {
      const one = cards[ref]?.package;
      const its = one?.projectId === event.projectId;
      if (its && (!event.packageId || event.packageId === one.id)) want(ref, true);
    }
  });
}

/** Keep these known for as long as they are shown. */
export function useCardsOf(refs: readonly string[]): void {
  const key = refs.join(" ");
  useEffect(() => {
    const mine = key ? key.split(" ") : [];
    if (mine.length) listen();
    for (const ref of mine) {
      shown.set(ref, (shown.get(ref) ?? 0) + 1);
      want(ref);
    }
    return () => {
      for (const ref of mine) {
        const left = (shown.get(ref) ?? 1) - 1;
        if (left) shown.set(ref, left);
        else shown.delete(ref);
      }
      if (!shown.size) {
        stop?.();
        stop = null;
      }
    };
  }, [key]);
}
