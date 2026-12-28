/** Where a row of a tree goes when it is dropped on another: over it, under it, or inside. */

export type TreeRow = { id: string; parentId: string | null };
export type Spot = "before" | "inside" | "after";
export type Move = {
  parentId: string | null;
  /** Between which two of its new brothers; both null: wherever it was. */
  after: string | null;
  before: string | null;
};

/** The rows are those on the screen, as they are seen; a whole branch closed is still in them. */
export function moveTo(
  rows: readonly TreeRow[],
  id: string,
  target: string,
  spot: Spot,
): Move | null {
  const by = new Map(rows.map((row) => [row.id, row]));
  const over = by.get(target);
  if (!over || id === target) return null;
  // Not inside itself, however deep.
  for (let up: TreeRow | undefined = over; up; up = up.parentId ? by.get(up.parentId) : undefined)
    if (up.id === id) return null;
  const parentId = spot === "inside" ? target : over.parentId;
  const brothers = rows.filter((row) => row.parentId === parentId && row.id !== id);
  if (spot === "inside") return { parentId, after: brothers.at(-1)?.id ?? null, before: null };
  const at = brothers.findIndex((row) => row.id === target);
  return spot === "before"
    ? { parentId, after: brothers[at - 1]?.id ?? null, before: target }
    : { parentId, after: target, before: brothers[at + 1]?.id ?? null };
}

/** One step with the keyboard or from a menu, as dragging it would; null, when there is none. */
export function stepOf(
  rows: readonly TreeRow[],
  id: string,
  way: "up" | "down" | "in" | "out",
): Move | null {
  const row = rows.find((one) => one.id === id);
  if (!row) return null;
  const brothers = rows.filter((one) => one.parentId === row.parentId);
  const at = brothers.findIndex((one) => one.id === id);
  const [above, below] = [brothers[at - 1], brothers[at + 1]];
  if (way === "up") return above ? moveTo(rows, id, above.id, "before") : null;
  if (way === "down") return below ? moveTo(rows, id, below.id, "after") : null;
  if (way === "in") return above ? moveTo(rows, id, above.id, "inside") : null;
  // Out of it, right after it; its own parent may not be on the screen.
  const parent = row.parentId && rows.find((one) => one.id === row.parentId);
  if (parent) return moveTo(rows, id, parent.id, "after");
  return row.parentId ? { parentId: null, after: null, before: null } : null;
}
