import { foldText, type Passage } from "../search-text.ts";
import type { PageRange } from "./pdf-text.ts";

export const WINDOW = 384;
export const MAX_SPANS = 4096;
const OVERLAP = 48;
type Section = { start: number; end: number; page?: number; ocr?: boolean };
export type Window = {
  pos: number;
  span: number;
  text: string;
  page?: number;
  ocr: boolean;
};

function boundaries(body: string, pages: PageRange[] | null) {
  const sections: Section[] = [];
  let at = 0;
  for (const range of pages ?? []) {
    if (range.start >= body.length) break;
    if (range.start > at) sections.push({ start: at, end: range.start });
    at = Math.min(range.end, body.length);
    sections.push({ ...range, end: at });
  }
  // Tables or metadata appended after PDF extraction have no page.
  if (at < body.length) sections.push({ start: at, end: body.length });
  return sections;
}

const high = (s: string, at: number) => /[\uD800-\uDBFF]/.test(s[at] ?? "");
const points = (s: string) => s.length - (s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);

/** Prefer whole paragraphs, sentences and words. Overlap hard cuts, never two pages.
 * PDF ranges are UTF-16, PostgreSQL substring uses one-based Unicode code points. */
export function passageWindows(body: string, pages: PageRange[] | null): Window[] {
  const chunks: Section[] = [];
  for (const section of boundaries(body, pages)) {
    let start = section.start;
    while (start < section.end) {
      while (start < section.end && /\s/.test(body[start]!)) start++;
      if (start >= section.end) break;
      let end = Math.min(start + WINDOW, section.end);
      let overlap = false;
      if (end < section.end) {
        if (high(body, end - 1)) end--;
        const sample = body.slice(start, end);
        const cut = Math.max(
          sample.lastIndexOf("\n\n"),
          sample.lastIndexOf(". "),
          sample.lastIndexOf("? "),
          sample.lastIndexOf("! "),
          sample.lastIndexOf(".\n"),
        );
        if (cut >= WINDOW * 0.55) end = start + cut + 1;
        else {
          const space = Math.max(sample.lastIndexOf(" "), sample.lastIndexOf("\n"));
          if (space > WINDOW * 0.65) end = start + space;
          overlap = true;
        }
      }
      let right = end;
      while (right > start && /\s/.test(body[right - 1]!)) right--;
      chunks.push({ ...section, start, end: right });
      start = end;
      if (overlap) {
        const tail = body.slice(end - OVERLAP, end);
        const gap = tail.search(/\s/);
        start -= OVERLAP - (gap >= 0 ? gap + 1 : 0);
        if (high(body, start - 1)) start++;
      }
    }
  }
  // Exceptional documents with thousands of tiny pages retain both ends and a uniform sample.
  const size = Math.min(MAX_SPANS, chunks.length);
  let previous = 0;
  let pos = 1;
  return Array.from({ length: size }, (_, i) => {
    const chunk =
      chunks[size === chunks.length ? i : Math.round((i * (chunks.length - 1)) / (size - 1))]!;
    pos += points(body.slice(previous, chunk.start));
    previous = chunk.start;
    const text = body.slice(chunk.start, chunk.end);
    return { pos, span: points(text), text, page: chunk.page, ocr: !!chunk.ocr };
  });
}

/** Highlight a contiguous piece of the source even when a paraphrase triggered the match. */
export function excerpt(
  text: string,
  words: string[],
  page?: number | null,
  ocr = false,
): Passage | undefined {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (!clean) return;
  // Prefer the tightest group of distinct matching words. A term may occur
  // more than once before the actual phrase on the same page.
  const targets = new Set(words);
  const tokens = [...clean.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length, word: foldText(m[0]) }))
    .filter((token) => targets.has(token.word));
  if (words.length && !tokens.length) return;
  const tail = clean.slice(0, 84);
  let start = 0;
  let width =
    tail.length === 84 && tail.lastIndexOf(" ") > 32 ? tail.lastIndexOf(" ") : tail.length;
  let count = 0;
  for (const [i, first] of tokens.entries()) {
    const seen = new Set<string>();
    for (let j = i; j < tokens.length; j++) {
      const token = tokens[j]!;
      const size = token.end - first.start;
      if (size > 84) break;
      seen.add(token.word);
      if (seen.size > count || (seen.size === count && size < width)) {
        count = seen.size;
        start = first.start;
        width = size;
      }
    }
  }
  const end = start + width - Number(high(clean, start + width - 1));
  const left = Math.max(0, start - 64);
  const right = Math.min(clean.length, end + 110);
  return {
    before: (left ? "…" : "") + clean.slice(left + Number(high(clean, left - 1)), start),
    match: clean.slice(start, end),
    after:
      clean.slice(end, right - Number(high(clean, right - 1))) + (right < clean.length ? "…" : ""),
    ...(page ? { page } : {}),
    ...(ocr ? { ocr: true } : {}),
  };
}
