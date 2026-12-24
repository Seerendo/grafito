/**
 * Who has a document open. Process-local entries expire after their time without heartbeats;
 * redis.ts shares them across replicas. Relative imports enable direct tests.
 *
 * There are two lists: the editors of a note with their caret, asked for every second or so
 * (touchPresence), and everybody with a document of any kind in front of them, viewing or
 * editing it, asked for every few seconds (touchViewers).
 */

export const TTL_MS = 30_000;
/** Whoever views says it less often. */
export const VIEW_TTL_MS = 45_000;

export type Entry = {
  name: string;
  at: number;
  start?: number;
  end?: number;
  /** Of who has it open: whether they are editing it. */
  editing?: boolean;
};

const globalRef = globalThis as typeof globalThis & {
  __grafitoPresence__?: Map<string, Map<string, Entry>>;
};

/** Set one person's entry in a list, or take it away (null), and return those of the others. */
export type Beat = (
  key: string,
  userId: string,
  entry: Entry | null,
  ttlMs: number,
  now: number,
) => Promise<[string, Entry][] | null>;

function beatHere(
  key: string,
  userId: string,
  entry: Entry | null,
  ttlMs: number,
  now: number,
): [string, Entry][] {
  globalRef.__grafitoPresence__ ??= new Map();
  const all = globalRef.__grafitoPresence__;
  const people = all.get(key) ?? new Map<string, Entry>();
  if (entry) people.set(userId, entry);
  else people.delete(userId);
  for (const [id, one] of people) if (now - one.at > ttlMs) people.delete(id);
  if (people.size === 0) all.delete(key);
  else all.set(key, people);
  return [...people].filter(([id]) => id !== userId);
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

/** The list of the editors of a note, and what this person puts in it. */
export function editingBeat(input: PresenceInput, now: number) {
  return {
    key: `${input.ownerId}:${input.docId}`,
    entry: input.editing ? presenceEntry(input, now) : null,
  };
}

/** Register or remove userId's presence for ownerId/docId and return the other editors. */
export function touchPresence(input: PresenceInput, now = Date.now()): Person[] {
  const { key, entry } = editingBeat(input, now);
  return beatHere(key, input.userId, entry, TTL_MS, now).map(([id, one]) => personOf(id, one));
}

export function presenceEntry(input: PresenceInput, now: number): Entry {
  return { name: input.name, at: now, start: input.start, end: input.end };
}

/** Without a caret (an older page) they are at the beginning. */
export function personOf(id: string, entry: Entry): Person {
  const start = entry.start ?? 0;
  return { id, name: entry.name, start, end: entry.end ?? start };
}

export type ViewerInput = {
  ownerId: string;
  docId: string;
  userId: string;
  name: string;
  editing: boolean;
  /** False when they close it. */
  here: boolean;
};

/** Somebody with the document open. */
export type DocViewer = { id: string; name: string; editing: boolean };

/** Say that this person has the document open, or no longer, and return who else does. */
export async function touchViewers(
  input: ViewerInput,
  /** The list shared by the replicas; null when there is none. */
  shared?: Beat,
  now = Date.now(),
): Promise<DocViewer[]> {
  const key = `view:${input.ownerId}:${input.docId}`;
  const { userId, name, editing } = input;
  const entry = input.here ? { name, at: now, editing } : null;
  const others =
    (await shared?.(key, userId, entry, VIEW_TTL_MS, now).catch(() => null)) ??
    beatHere(key, userId, entry, VIEW_TTL_MS, now);
  return others
    .map(([id, one]) => ({ id, name: one.name, editing: Boolean(one.editing) }))
    .sort((a, b) => Number(b.editing) - Number(a.editing) || a.name.localeCompare(b.name, "es"));
}
