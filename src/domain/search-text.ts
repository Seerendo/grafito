/**
 * Bounded search-index text and match excerpts without models. Per-document limits keep
 * indexing viable on small machines.
 */

/**
 * Characters of a document that are searched: some 400 pages. Measured with 1,000,000 each:
 * Grafeno takes one in 0.13 s and finds among 60 of them in 30 ms.
 */
export const INDEX_CAP = 1_000_000;

/** Characters of a file an assistant can read, from the file itself past what is indexed. */
export const READ_CAP = 5_000_000;

/** Remove null bytes, which Postgres text does not accept. */
function stripNuls(value: string): string {
  const nul = String.fromCharCode(0);
  return value.includes(nul) ? value.split(nul).join("") : value;
}

/** Combine parts and truncate to the limit. */
export function indexBody(parts: readonly string[], cap = INDEX_CAP): string {
  const text = parts
    .map((part) => stripNuls(part).trim())
    .filter(Boolean)
    .join("\n");
  return text.length > cap ? text.slice(0, cap) : text;
}

/** One phrase occurrence with surrounding document text. */
export type Passage = {
  before: string;
  match: string;
  after: string;
  page?: number;
  ocr?: boolean;
};

/** A passage picked in the search, on its way to the document that opens. */
export type SearchPlace = { docId: string; query: string; passage: Passage };

const PASSAGE_RADIUS = 36;
const PASSAGE_LIMIT = 20;

function collapse(value: string): string {
  return stripNuls(value).replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Text without case or accents, as the search engine compares it. */
export function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

/** The accented letters of each plain one: `a` → `aàáâ…`. */
const ACCENTED = new Map<string, string>();
for (let code = 0xc0; code < 0x250; code += 1) {
  const letter = String.fromCharCode(code);
  const plain = foldText(letter);
  if (/^[a-z]$/.test(plain)) ACCENTED.set(plain, (ACCENTED.get(plain) ?? plain) + letter);
}

/** A word whatever its accents, in the query or in the text. */
function wordPattern(word: string): string {
  return [...foldText(word)]
    .map((char) => {
      const letters = ACCENTED.get(char);
      return `${letters ? `[${letters}]` : escapeRegExp(char)}\\p{M}*`;
    })
    .join("");
}

/**
 * Match the complete phrase whatever its case and accents. Between two words there may be spaces
 * or punctuation, as Grafeno has it.
 */
function phrasePattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.join(" ").length < 2) return null;
  return new RegExp(words.map(wordPattern).join("[^\\p{L}\\p{N}]+"), "giu");
}

/** Return every full-phrase occurrence with context. Individual matching words alone do not qualify. */
export function findPassages(
  body: string,
  query: string,
  radius = PASSAGE_RADIUS,
  limit = PASSAGE_LIMIT,
): { items: Passage[]; more: number } {
  return passageFinder(query, radius, limit)(body);
}

/** Compile the phrase once for a batch of local notes. matchAll never advances the shared regex. */
export function passageFinder(query: string, radius = PASSAGE_RADIUS, limit = PASSAGE_LIMIT) {
  const pattern = phrasePattern(query);
  return (body: string): { items: Passage[]; more: number } => {
    if (!pattern || !body) return { items: [], more: 0 };
    const hay = collapse(body);
    const items: Passage[] = [];
    let count = 0;
    for (const match of hay.matchAll(pattern)) {
      if (!match[0]) continue;
      count += 1;
      if (items.length >= limit) continue;
      const at = match.index ?? 0;
      const start = Math.max(0, at - radius);
      const end = Math.min(hay.length, at + match[0].length + radius);
      items.push({
        before: `${start > 0 ? "…" : ""}${hay.slice(start, at)}`,
        match: match[0],
        after: `${hay.slice(at + match[0].length, end)}${end < hay.length ? "…" : ""}`,
      });
    }
    return { items, more: Math.max(0, count - items.length) };
  };
}

/**
 * Where the phrase is in a text as it is shown (a page of a PDF, a rendered note), whatever its
 * case and accents. Its words may be apart by spaces or punctuation, as the search engine has it,
 * or by nothing: the text of a page says a new line in one place and leaves it out in another.
 */
export function phraseSpans(text: string, query: string): { start: number; end: number }[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const pattern = new RegExp(words.map(wordPattern).join("[^\\p{L}\\p{N}]*?"), "giu");
  const spans: { start: number; end: number }[] = [];
  for (const match of text.matchAll(pattern))
    if (match[0]) spans.push({ start: match.index, end: match.index + match[0].length });
  return spans;
}

/** Letters and digits alone: two extractors of one text agree on them, not on its spaces. */
const bare = (value: string) => foldText(value).replace(/[^\p{L}\p{N}]+/gu, "");

/** How much of what surrounds a passage is also around `start`; `whole`: all of it. */
export function passageScore(
  text: string,
  start: number,
  passage: Passage,
): { score: number; whole: boolean } {
  const before = bare(passage.before);
  const after = bare(passage.match + passage.after);
  const left = bare(text.slice(Math.max(0, start - passage.before.length * 3), start));
  const right = bare(text.slice(start, start + (passage.match.length + passage.after.length) * 3));
  let back = 0;
  while (back < before.length && before.at(-1 - back) === left.at(-1 - back)) back += 1;
  let on = 0;
  while (on < after.length && after[on] === right[on]) on += 1;
  return { score: back + on, whole: back === before.length && on === after.length };
}

/** Of several places of a phrase, the one a passage was taken from; the first without passage. */
export function placeOfPassage(
  text: string,
  spans: readonly { start: number; end: number }[],
  passage: Passage | null,
): { start: number; end: number } | null {
  if (!passage) return spans[0] ?? null;
  let best: { span: { start: number; end: number }; score: number } | null = null;
  for (const span of spans) {
    const { score } = passageScore(text, span.start, passage);
    if (!best || score > best.score) best = { span, score };
  }
  return best?.span ?? null;
}

/** First occurrence on one line; empty when the phrase is absent. */
export function snippet(body: string, query: string, radius = 90): string {
  const first = findPassages(body, query, radius, 1).items[0];
  return first ? `${first.before}${first.match}${first.after}` : "";
}

/** Split text into spans for bolding every phrase occurrence. */
export function markSpans(text: string, query: string): { text: string; mark: boolean }[] {
  const pattern = phrasePattern(query);
  if (!pattern) return [{ text, mark: false }];
  const spans: { text: string; mark: boolean }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (!match[0] || at < cursor) continue;
    if (at > cursor) spans.push({ text: text.slice(cursor, at), mark: false });
    spans.push({ text: match[0], mark: true });
    cursor = at + match[0].length;
  }
  if (cursor < text.length) spans.push({ text: text.slice(cursor), mark: false });
  return spans.length > 0 ? spans : [{ text, mark: false }];
}

/** Search-bar filtering requires the exact phrase in item text; approximate matches are insufficient. */
export function exactPhraseFilter(value: string, search: string, keywords: string[] = []): number {
  const needle = foldText(collapse(search));
  if (!needle) return 1;
  const hay = foldText(collapse(`${value} ${keywords.join(" ")}`));
  return hay.includes(needle) ? 1 : 0;
}

/**
 * Exclude indexed results already matching title or visible local text, preventing duplicate
 * search entries.
 */
export function hitsBeyondTitle<T extends { id: string }>(
  hits: readonly T[],
  local: readonly { id: string; title: string; extra?: string }[],
  query: string,
): T[] {
  const needle = foldText(query.trim());
  if (needle.length < 2) return [];
  return hits.filter((hit) => {
    const known = local.find((item) => item.id === hit.id);
    if (!known) return true;
    return !foldText(`${known.title} ${known.extra ?? ""}`).includes(needle);
  });
}

/**
 * The phrase in Grafeno's query language: its words in order (`+"reunión de coordinación"`), and
 * while the last word is still being typed, the finished ones in order plus that one as a prefix
 * (`+"reunión de" +coord*`). Every part is required. With `fields`, each part must match in one
 * of them (`+(area:x message:x)`). `whole` takes the last word as finished too: the exact
 * words, as a title is looked for. Only letters and digits reach the engine, never its syntax.
 * Null when the query has none.
 */
export function grafenoQuery(
  query: string,
  fields: readonly string[] = [],
  whole = false,
): string | null {
  const trimmed = query.trim();
  const words = trimmed
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 16)
    .map((word) => word.toLowerCase());
  if (words.length === 0) return null;
  const open = !whole && /[\p{L}\p{N}]$/u.test(trimmed);
  const done = open ? words.slice(0, -1) : words;
  const terms: string[] = [];
  if (done.length === 1) terms.push(done[0]!);
  else if (done.length > 1) terms.push(`"${done.join(" ")}"`);
  if (open) terms.push(`${words[words.length - 1]}*`);
  const scoped = (term: string) => {
    if (fields.length === 0) return `+${term}`;
    if (fields.length === 1) return `+${fields[0]}:${term}`;
    return `+(${fields.map((field) => `${field}:${term}`).join(" ")})`;
  };
  return terms.map(scoped).join(" ");
}

/** A piece of a field around matched words, as Grafeno returns it. */
export type TextFragment = { field: string; text: string; matches: [number, number][] };

/**
 * Passages from Grafeno's fragments of one field: words matched next to each other (only spaces
 * or punctuation between them) are one phrase, shown with the words around it.
 */
export function passagesFromFragments(
  fragments: readonly TextFragment[],
  field: string,
  radius = PASSAGE_RADIUS,
  limit = PASSAGE_LIMIT,
): { items: Passage[]; more: number } {
  const items: Passage[] = [];
  let count = 0;
  for (const fragment of fragments) {
    if (fragment.field !== field) continue;
    const text = stripNuls(fragment.text);
    const spans: [number, number][] = [];
    for (const [start, end] of [...fragment.matches].sort((a, b) => a[0] - b[0])) {
      const last = spans[spans.length - 1];
      if (last && /^[^\p{L}\p{N}]*$/u.test(text.slice(last[1], start)))
        last[1] = Math.max(last[1], end);
      else spans.push([start, end]);
    }
    for (const [start, end] of spans) {
      count += 1;
      if (items.length >= limit) continue;
      const from = Math.max(0, start - radius);
      const to = Math.min(text.length, end + radius);
      items.push({
        before: `${from > 0 ? "…" : ""}${collapse(text.slice(from, start))}${/\s$/.test(text.slice(from, start)) ? " " : ""}`,
        match: text.slice(start, end),
        after: `${/^\s/.test(text.slice(end, to)) ? " " : ""}${collapse(text.slice(end, to))}${to < text.length ? "…" : ""}`,
      });
    }
  }
  return { items, more: Math.max(0, count - items.length) };
}
