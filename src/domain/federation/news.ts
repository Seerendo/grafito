import { z } from "zod";
import { itemId } from "./search.ts";

/**
 * What is new for somebody at another instance (docs/FEDERATION-TOGETHER-DESIGN.md, 4): their
 * browser, at home, asks there and waits for the answer. Which conversations have something
 * unread, and never what it says; and which calls ring for them.
 */

export const NEWS_PATH = "/api/federation/news";

/** A question is held this long when there is nothing new. */
export const HOLD_MS = 25_000;
/** What the browser waits for it, and between one and the next. */
export const NEWS_WAIT_MS = 40_000;
export const PAUSE_MS = 2_000;

/** Hosts that somebody hears of at once. */
export const LISTENED = 5;
/** Of one person: a minute, and at once. */
export const NEWS_A_MINUTE = 60;
export const NEWS_HELD = 3;
/** At once, for all the people of an instance. */
export const NEWS_INSTANCE_HELD = 200;
/** Conversations in an answer. */
export const TALKS = 50;
/** Calls that ring at once, in an answer. */
export const RINGS = 10;
const NAME = 200;

export const newsQuestion = z.object({
  /** The `mark` of the last answer: another one is given at once. */
  seen: z.string().max(64).default(""),
  /** A call that rings, and they will not come. The only thing that is done through this door. */
  decline: itemId.optional(),
});

const talk = z.object({
  id: itemId,
  name: z.string().max(NAME),
  unread: z.number().int().positive(),
  /** The number of its last message. */
  last: z.number().int().nonnegative(),
});
export type Talk = z.infer<typeof talk>;

const ring = z.object({ id: itemId, name: z.string().max(NAME), from: z.string().max(NAME) });
export type Ring = z.infer<typeof ring>;

/** What comes from another instance is checked with this before it is shown. */
export const newsAnswer = z.object({
  mark: z.string().max(64),
  talks: z.array(talk).max(TALKS),
  /** An instance of before says nothing of them. */
  rings: z.array(ring).max(RINGS).default([]),
});

/** Those with something unread that are not muted, the latest first. */
export const talksOf = (
  found: readonly { id: string; name: string; last: number; read: number; muted: boolean }[],
): Talk[] =>
  found
    .filter((one) => !one.muted && one.last > one.read)
    .slice(0, TALKS)
    .map(({ id, name, last, read }) => ({
      id,
      name: name.slice(0, NAME),
      unread: last - read,
      last,
    }));

/** Those with something that was not known: what is told as it comes. */
export function fresh(before: readonly Talk[] | null, now: readonly Talk[]): Talk[] {
  if (!before) return [];
  const known = new Map(before.map((one) => [one.id, one.last]));
  return now.filter((one) => one.last > (known.get(one.id) ?? 0));
}
