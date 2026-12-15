/**
 * Where the icons of a desktop sit (components/vault/Desktop.tsx). A desktop is a grid of cells;
 * a folder nobody arranged fills it row by row in name order; the desktop itself, column by
 * column from the top left, as desktops do. Once an icon is dragged to a cell
 * the folder keeps a layout: every icon's cell, saved per person and per desktop
 * (server/desktop.ts). Icons the layout does not know yet (new files) take the first free cells,
 * and a layout wider than the window wraps what does not fit into free cells, without saving that.
 */

export type Cell = { col: number; row: number };
export type Layout = Record<string, Cell>;

/** Size of one cell in pixels, the gap included: the grid and the drop maths share it. */
export const CELL_WIDTH = 112;
export const CELL_HEIGHT = 136;

/** Limits a saved layout keeps to (the server checks them too). */
export const MAX_LAYOUT_ICONS = 5000;
export const MAX_CELL = 999;
export const MAX_PLACE = 300;

/** How many cells fit in a row of `width` pixels; at least one. */
export function columnsFor(width: number): number {
  return Math.max(1, Math.floor(width / CELL_WIDTH));
}

const id = (cell: Cell) => `${cell.col}:${cell.row}`;

/**
 * The cells of `keys` for a grid `columns` wide: the saved ones first, then the first free. With
 * `rows`, free cells go down each column first, `rows` to a column (more when they would not fit
 * in the width otherwise); without it, along each row.
 */
export function arrange(
  keys: readonly string[],
  saved: Layout | null | undefined,
  columns: number,
  rows?: number,
): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  const taken = new Set<string>();
  if (saved) {
    for (const key of keys) {
      const cell = saved[key];
      if (!cell || cell.col >= columns || taken.has(id(cell))) continue;
      cells.set(key, cell);
      taken.add(id(cell));
    }
  }
  const tall = rows ? Math.max(rows, Math.ceil((keys.length + taken.size) / columns)) : 0;
  let next = 0;
  for (const key of keys) {
    if (cells.has(key)) continue;
    let cell: Cell;
    do {
      cell = tall
        ? { col: Math.floor(next / tall), row: next % tall }
        : { col: next % columns, row: Math.floor(next / columns) };
      next += 1;
    } while (taken.has(id(cell)));
    cells.set(key, cell);
    taken.add(id(cell));
  }
  return cells;
}

/** The keys in reading order: row by row, left to right; `vertical`, column by column. */
export function readingOrder(cells: ReadonlyMap<string, Cell>, vertical = false): string[] {
  return [...cells.entries()]
    .sort(([, a], [, b]) =>
      vertical ? a.col - b.col || a.row - b.row : a.row - b.row || a.col - b.col,
    )
    .map(([key]) => key);
}

/** The cell under a point of the grid (pixels from its top left corner). */
export function cellAt(x: number, y: number, columns: number): Cell {
  return {
    col: Math.min(columns - 1, Math.max(0, Math.floor(x / CELL_WIDTH))),
    row: Math.min(MAX_CELL, Math.max(0, Math.floor(y / CELL_HEIGHT))),
  };
}

/** The free cell nearest to `wanted`, row by row from it, then from the top. */
function freeFrom(wanted: Cell, taken: Set<string>, columns: number): Cell {
  if (!taken.has(id(wanted))) return wanted;
  for (let index = wanted.row * columns + wanted.col; ; index += 1) {
    const cell = { col: index % columns, row: Math.floor(index / columns) };
    if (!taken.has(id(cell))) return cell;
  }
}

/**
 * Move the icons `moving` so that `anchor` lands on `target`, the others keeping their distance to
 * it. An icon that would land on another, or outside the grid, takes the nearest free cell.
 * Returns the whole layout to save: every icon of `cells` with its cell.
 */
export function placeAt(
  cells: ReadonlyMap<string, Cell>,
  moving: readonly string[],
  anchor: string,
  target: Cell,
  columns: number,
): Layout {
  const from = cells.get(anchor);
  const layout: Layout = {};
  if (!from) {
    for (const [key, cell] of cells) layout[key] = cell;
    return layout;
  }
  const leaving = new Set(moving.filter((key) => cells.has(key)));
  const taken = new Set<string>();
  for (const [key, cell] of cells) {
    if (leaving.has(key)) continue;
    layout[key] = cell;
    taken.add(id(cell));
  }
  // The anchor first, so it gets the cell under the pointer when there is one.
  const ordered = [anchor, ...[...leaving].filter((key) => key !== anchor)];
  for (const key of ordered) {
    const cell = cells.get(key)!;
    const wanted = {
      col: Math.min(columns - 1, Math.max(0, target.col + cell.col - from.col)),
      row: Math.min(MAX_CELL, Math.max(0, target.row + cell.row - from.row)),
    };
    const free = freeFrom(wanted, taken, columns);
    layout[key] = free;
    taken.add(id(free));
  }
  return layout;
}

export type StepKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

/**
 * The icon the arrow keys go to from `from`: the nearest one that way (same line first). Home
 * and End take the first and the last in reading order. With nothing chosen yet, the first.
 */
export function spatialStep(
  cells: ReadonlyMap<string, Cell>,
  from: string | null,
  key: StepKey,
): string | null {
  const order = readingOrder(cells);
  const start = from ? cells.get(from) : undefined;
  if (key === "Home" || !start) return order[0] ?? null;
  if (key === "End") return order.at(-1) ?? null;
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  let best: { key: string; score: number } | null = null;
  for (const [other, cell] of cells) {
    if (other === from) continue;
    const along = (horizontal ? cell.col - start.col : cell.row - start.row) * sign;
    const across = Math.abs(horizontal ? cell.row - start.row : cell.col - start.col);
    // Left and Right stay on their row (past its end they go on in reading order below); Up
    // and Down take the nearest column when theirs is empty.
    if (along <= 0 || (horizontal && across > 0)) continue;
    const score = across * 10_000 + along;
    if (!best || score < best.score) best = { key: other, score };
  }
  if (best) return best.key;
  // Past the end of a line, Right and Left go on to the next or the previous icon in order.
  if (horizontal) {
    const index = order.indexOf(from!);
    return order[index + sign] ?? from;
  }
  return from;
}

/** A layout read back (from the server or another tab): only well-formed cells are kept. */
export function parseLayout(raw: unknown): Layout | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const layout: Layout = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_LAYOUT_ICONS) break;
    if (!key || key.length > MAX_PLACE) continue;
    const cell = value as { col?: unknown; row?: unknown } | null;
    const col = cell?.col;
    const row = cell?.row;
    if (!Number.isInteger(col) || !Number.isInteger(row)) continue;
    if ((col as number) < 0 || (row as number) < 0) continue;
    if ((col as number) > MAX_CELL || (row as number) > MAX_CELL) continue;
    layout[key] = { col: col as number, row: row as number };
    count += 1;
  }
  return layout;
}
