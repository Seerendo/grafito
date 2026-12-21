/**
 * Where events go on screen: side by side when they overlap in a day, and in rows that keep
 * their place across the days when they last several (the week's top strip and the month).
 */

export type Placed<T> = { item: T; from: number; to: number; column: number; columns: number };

/**
 * Events of one day, by the minutes they take. Those that overlap share the width; one that is
 * free to its right grows into that room.
 */
export function placeDay<T>(
  items: readonly { item: T; from: number; to: number }[],
  shortest = 25,
): (Placed<T> & { span: number })[] {
  const sorted = items
    .map((entry) => ({ ...entry, end: Math.max(entry.to, entry.from + shortest) }))
    .sort((a, b) => a.from - b.from || b.end - a.end);
  const out: (Placed<T> & { span: number })[] = [];
  let group: { entry: (typeof sorted)[number]; column: number }[] = [];
  let ends: number[] = [];
  let groupEnd = -Infinity;
  const close = () => {
    for (const { entry, column } of group) {
      let span = 1;
      while (
        column + span < ends.length &&
        !group.some(
          (other) =>
            other.column === column + span &&
            other.entry.from < entry.end &&
            other.entry.end > entry.from,
        )
      )
        span += 1;
      out.push({
        item: entry.item,
        from: entry.from,
        to: entry.end,
        column,
        columns: ends.length,
        span,
      });
    }
    group = [];
    ends = [];
  };
  for (const entry of sorted) {
    if (entry.from >= groupEnd) {
      close();
      groupEnd = -Infinity;
    }
    let column = ends.findIndex((end) => end <= entry.from);
    if (column < 0) column = ends.length;
    ends[column] = entry.end;
    group.push({ entry, column });
    groupEnd = Math.max(groupEnd, entry.end);
  }
  close();
  return out;
}

export type Bar<T> = {
  item: T;
  /** First and last column it covers in this row of days. */
  from: number;
  to: number;
  row: number;
  /** It comes from before these days, or goes on after them. */
  before: boolean;
  after: boolean;
};

/** Events over a row of `size` days, `first` and `last` being day offsets (last included). */
export function placeBars<T>(
  items: readonly { item: T; first: number; last: number }[],
  size: number,
): Bar<T>[] {
  const rows: number[] = [];
  return items
    .filter((entry) => entry.last >= 0 && entry.first < size)
    .map((entry) => ({ ...entry, from: Math.max(0, entry.first) }))
    .sort((a, b) => a.from - b.from || b.last - b.first - (a.last - a.first))
    .map((entry) => {
      const to = Math.min(size - 1, entry.last);
      let row = rows.findIndex((end) => end < entry.from);
      if (row < 0) row = rows.length;
      rows[row] = to;
      return {
        item: entry.item,
        from: entry.from,
        to,
        row,
        before: entry.first < 0,
        after: entry.last >= size,
      };
    });
}
