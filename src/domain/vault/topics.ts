import type { Finding } from "./discovery";
import { foldText, type Passage } from "../search-text.ts";

/** A bounded bag of terms, derived only from the readable body. Titles are handled by file search. */
export type Terms = [string, number][];
/** A position only has meaning for one indexed revision. Short unpaginated texts have no sequence. */
export type PassageAnchor = { seq: number | null; rev: string; stamp: string };
export type PassageCitation = { quote: Passage; anchor: PassageAnchor };
export type PassagePair = { from: PassageCitation; to: PassageCitation };
export type TopicMatch = {
  id: string;
  terms: string[];
  indirect: boolean;
  semantic?: boolean;
  passage?: Passage;
  pair?: PassagePair;
  finding?: Finding;
};
export type TopicRequest = { query: string } | { source: string; anchor?: PassageAnchor };
export type TopicResult = {
  state: "ok" | "off" | "absent" | "failed";
  matches: TopicMatch[];
  focus?: Passage;
  limited: boolean;
  /** Some eligible files are still being split or encoded. */
  indexing?: boolean;
  /** Absent when off, zero when the optional encoder failed. */
  embedded?: number;
};

const ignore = new Set(
  (
    "para con los las una uno unos unas por del como que sus son mas esta este estos estas esto desde hasta entre " +
    "sin hay cada cuando sobre pero muy mismo parte todo todos donde tambien porque sido puede solo bajo segun " +
    "the with and for that from this not have are was were into their there its will which your our about " +
    "http https www com org html pdf docx archivo informe pagina documento page file report"
  ).split(" "),
);

export function termsOf(text: string): Terms {
  const counts = new Map<string, number>();
  for (const word of foldText(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (word.length < 3 || word.length > 36 || !/\p{L}/u.test(word) || ignore.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 96);
}

type Vector = Map<string, number>;
function normalize(vector: Vector) {
  let square = 0;
  for (const value of vector.values()) square += value * value;
  const length = Math.sqrt(square) || 1;
  for (const [word, value] of vector) vector.set(word, value / length);
  return vector;
}

function overlap(a: Vector, b: Vector) {
  const terms: Terms = [];
  let score = 0;
  for (const [word, weight] of a) {
    const other = b.get(word);
    if (!other) continue;
    const contribution = weight * other;
    terms.push([word, contribution]);
    score += contribution;
  }
  terms.sort((x, y) => y[1] - x[1]);
  return { score, terms: terms.slice(0, 3).map(([word]) => word) };
}

/**
 * TF-IDF cosine with a second pass through words that occur together in the same vault.
 * A suggestion through context requires two supporting terms from one direct match.
 * It always ranks after direct matches, with its evidence available to the reader.
 */
export function rankTopics(
  corpus: ReadonlyMap<string, Terms>,
  request: TopicRequest,
): TopicMatch[] {
  const source = "source" in request ? request.source : null;
  const input = "query" in request ? termsOf(request.query) : corpus.get(request.source);
  if (!input?.length) return [];
  const frequency = new Map<string, number>();
  for (const terms of corpus.values()) {
    for (const [word] of terms) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  const asked = new Set(source ? [] : input.map(([word]) => word));
  const vector = (terms: Terms) => {
    const weights = new Map<string, number>();
    for (const [word, count] of terms) {
      const docs = frequency.get(word) ?? 0;
      if (!docs || (corpus.size >= 8 && docs > corpus.size * 0.8 && !asked.has(word))) continue;
      weights.set(word, (1 + Math.log(count)) * (1 + Math.log((corpus.size + 1) / (docs + 1))));
    }
    return normalize(weights);
  };
  const query = vector(input);
  if (!query.size) return [];
  const hits: (TopicMatch & { score: number })[] = [];
  const vectors = new Map<string, Vector>();
  for (const [id, terms] of corpus) {
    if (id === source || !terms.length) continue;
    const weights = vector(terms);
    vectors.set(id, weights);
    const match = overlap(query, weights);
    if (match.score === 0) continue;
    // A single incidental term is not enough to relate long documents.
    if (source && match.terms.length === 1 && match.score < 0.18) continue;
    hits.push({ id, ...match, indirect: false });
  }
  hits.sort((a, b) => b.score - a.score);
  const bridges = hits.slice(0, 5).map((hit) => {
    const strong = [...vectors.get(hit.id)!]
      .filter(([word]) => !query.has(word) && (frequency.get(word) ?? 0) >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);
    return { score: hit.score, context: new Map(strong) };
  });
  const direct = new Set(hits.map((hit) => hit.id));
  const related: typeof hits = [];
  for (const [id, weights] of vectors) {
    if (direct.has(id)) continue;
    let best: (typeof hits)[number] | undefined;
    for (const bridge of bridges) {
      const match = overlap(bridge.context, weights);
      if (match.terms.length < 2 || match.score < 0.08) continue;
      const score = match.score * bridge.score;
      if (!best || score > best.score) best = { id, score, terms: match.terms, indirect: true };
    }
    if (best) related.push(best);
  }
  related.sort((a, b) => b.score - a.score);
  return [...hits, ...related].map(({ id, terms, indirect }) => ({ id, terms, indirect }));
}
