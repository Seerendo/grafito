/** The days of a package and of those it is tied to, on one line: where each bar goes, in percent. */

export type Span = { id: string; start: string | null; finish: string | null };
export type Bar = { id: string; from: number; wide: number };

const DAY = 86_400_000;
const at = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;

/** Those without any day are left out; with only one of the two, that day. Null: nobody has any. */
export function nearLine(
  spans: readonly Span[],
): { bars: Bar[]; first: string; last: string } | null {
  const dated = spans.flatMap(({ id, start, finish }) => {
    const [from, to] = [start ?? finish, finish ?? start];
    return from && to ? [{ id, from: at(from), to: Math.max(at(from), at(to)) + 1 }] : [];
  });
  if (!dated.length) return null;
  const first = Math.min(...dated.map((one) => one.from));
  const last = Math.max(...dated.map((one) => one.to));
  const day = (value: number) => new Date(value * DAY).toISOString().slice(0, 10);
  return {
    bars: dated.map((one) => ({
      id: one.id,
      from: ((one.from - first) / (last - first)) * 100,
      wide: ((one.to - one.from) / (last - first)) * 100,
    })),
    first: day(first),
    last: day(last - 1),
  };
}
