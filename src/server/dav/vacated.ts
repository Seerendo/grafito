/**
 * Names a person has just left free over WebDAV, by renaming, moving or deleting the document
 * that had them. Office and other programs save that way: they write a new file, take the old one
 * off its name and put the new one there. What takes the name a moment later is that document,
 * so it keeps its permissions. In memory, as the locks are.
 */

const KEPT_MS = 2 * 60_000;
const MAX = 5000;

const names = new Map<string, { docId: string; at: number }>();

const keyOf = (userId: string, ownerId: string, folderId: string | null, name: string) =>
  [userId, ownerId, folderId ?? "", name.toLowerCase()].join("\n");

export function leaveName(
  userId: string,
  ownerId: string,
  folderId: string | null,
  name: string,
  docId: string,
): void {
  const now = Date.now();
  if (names.size >= MAX)
    for (const [key, entry] of names) if (now - entry.at > KEPT_MS) names.delete(key);
  if (names.size >= MAX) names.delete(names.keys().next().value!);
  names.set(keyOf(userId, ownerId, folderId, name), { docId, at: now });
}

/** The document that had that name until a moment ago; asked once. */
export function takeName(
  userId: string,
  ownerId: string,
  folderId: string | null,
  name: string,
): string | null {
  const key = keyOf(userId, ownerId, folderId, name);
  const entry = names.get(key);
  names.delete(key);
  return entry && Date.now() - entry.at <= KEPT_MS ? entry.docId : null;
}
