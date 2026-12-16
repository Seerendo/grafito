/**
 * Process-local editing presence expires after TTL_MS without heartbeats. Redis presence is
 * shared across replicas. Relative imports enable direct tests.
 */

export const TTL_MS = 30_000;

export type Entry = { name: string; at: number; start?: number; end?: number };

const globalRef = globalThis as typeof globalThis & {
  __grafitoPresence__?: Map<string, Map<string, Entry>>;
};

function notes(): Map<string, Map<string, Entry>> {
  globalRef.__grafitoPresence__ ??= new Map();
  return globalRef.__grafitoPresence__;
}

export type PresenceInput = {
  ownerId: string;
  docId: string;
  userId: string;
  name: string;
  editing: boolean;
  /** Their caret or selection, in their own text. */
  start?: number;
  end?: number;
};

/** Somebody editing a note. */
export type Person = { id: string; name: string; start: number; end: number };

/** Register or remove userId's presence for ownerId/docId and return the other editors. */
export function touchPresence(input: PresenceInput, now = Date.now()): Person[] {
  const key = `${input.ownerId}:${input.docId}`;
  const all = notes();
  const people = all.get(key) ?? new Map<string, Entry>();
  if (input.editing) people.set(input.userId, presenceEntry(input, now));
  else people.delete(input.userId);
  for (const [id, entry] of people) if (now - entry.at > TTL_MS) people.delete(id);
  if (people.size === 0) all.delete(key);
  else all.set(key, people);
  return [...people.entries()]
    .filter(([id]) => id !== input.userId)
    .map(([id, entry]) => personOf(id, entry));
}

export function presenceEntry(input: PresenceInput, now: number): Entry {
  return { name: input.name, at: now, start: input.start, end: input.end };
}

/** Without a caret (an older page) they are at the beginning. */
export function personOf(id: string, entry: Entry): Person {
  const start = entry.start ?? 0;
  return { id, name: entry.name, start, end: entry.end ?? start };
}
