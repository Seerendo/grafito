import { merge3, type MergeResult } from "./merge.ts";

/**
 * Several people in the same note at once (app/presence.ts): where a change is, what it does to
 * a caret, and a merge that keeps what both typed when the line merge would ask.
 */

type Span = { start: number; end: number; text: string };

/** The one stretch of `from` that becomes `text` in `to`. */
export function changedSpan(from: string, to: string): Span {
  const most = Math.min(from.length, to.length);
  let start = 0;
  while (start < most && from[start] === to[start]) start += 1;
  let tail = 0;
  while (tail < most - start && from[from.length - 1 - tail] === to[to.length - 1 - tail])
    tail += 1;
  return { start, end: from.length - tail, text: to.slice(start, to.length - tail) };
}

/** Where a caret at `at` in `from` goes once the text is `to`, changed by somebody else. */
export function carryCaret(from: string, to: string, at: number): number {
  const span = changedSpan(from, to);
  if (at <= span.start) return at;
  if (at >= span.end) return at + to.length - from.length;
  return Math.min(at, span.start + span.text.length);
}

/** Both changes to the same lines, when they touch different parts of them. */
function bySpans(base: string, mine: string, theirs: string): string | null {
  const a = changedSpan(base, mine);
  const b = changedSpan(base, theirs);
  const join = (first: Span, second: Span) =>
    base.slice(0, first.start) +
    first.text +
    base.slice(first.end, second.start) +
    second.text +
    base.slice(second.end);
  if (a.start === b.start && a.end === a.start && b.end === b.start) {
    // Both added at the same place: what stays on the line goes before a new line.
    return a.text.startsWith("\n") || !b.text.startsWith("\n") ? join(b, a) : join(a, b);
  }
  if (a.end <= b.start) return join(a, b);
  if (b.end <= a.start) return join(b, a);
  return null;
}

/**
 * merge3 for people who see each other typing: changes to different parts of a line, and lines
 * both added at the same place, are kept together instead of asking. Fails only when both changed
 * the same characters.
 */
export function mergeLive(base: string, mine: string, theirs: string): MergeResult {
  return merge3(base, mine, theirs, (o, a, b) => {
    if (o.length === 0) return [...b, ...a];
    if (a.length === 0) return b;
    if (b.length === 0) return a;
    return bySpans(o.join("\n"), a.join("\n"), b.join("\n"))?.split("\n") ?? null;
  });
}

/** Colours of the people editing, readable on light and dark themes. */
const COLORS = ["#e5484d", "#0091ff", "#30a46c", "#f76b15", "#8e4ec6", "#12a594", "#d6409f"];

/** The same person has the same colour in every note. */
export function personColor(id: string): string {
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length]!;
}
