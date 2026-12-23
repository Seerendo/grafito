/**
 * What two people did to the same drawing since the version both started from. Excalidraw keeps no
 * trace of what was erased in a file, so that version tells it: an element that is missing and
 * nobody changed was erased. Relative imports permit direct Node tests.
 */

export type Piece = { id: string; version: number; index?: string | null };

export function mergeDrawing<T extends Piece>(
  before: readonly Piece[],
  mine: readonly T[],
  theirs: readonly T[],
): T[] {
  const was = new Map(before.map((piece) => [piece.id, piece.version]));
  const own = new Map(mine.map((piece) => [piece.id, piece]));
  const other = new Map(theirs.map((piece) => [piece.id, piece]));
  const kept: T[] = [];
  for (const piece of theirs) {
    const same = own.get(piece.id);
    if (same) kept.push(piece.version > same.version ? piece : same);
    else if (was.get(piece.id) !== piece.version) kept.push(piece);
  }
  for (const piece of mine)
    if (!other.has(piece.id) && was.get(piece.id) !== piece.version) kept.push(piece);
  // From back to front, as each piece says.
  return kept.every((piece) => piece.index)
    ? kept.sort((a, b) => (a.index! < b.index! ? -1 : a.index! > b.index! ? 1 : 0))
    : kept;
}
