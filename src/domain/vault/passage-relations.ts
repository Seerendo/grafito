/** One actual window, or a short file whose entire body fits in one window. */
export type Part = {
  id: string;
  seq: number | null;
  words: string[];
  vector?: Float32Array;
};

export type Relation = { from: Part; to: Part; terms: string[]; score: number };

/** Count a common term only once per document, even in overlapping windows. */
function termWeights(parts: Part[]) {
  const byFile = new Map<string, Set<string>>();
  for (const part of parts) {
    const file = byFile.get(part.id) ?? new Set<string>();
    for (const word of part.words) file.add(word);
    byFile.set(part.id, file);
  }
  const df = new Map<string, number>();
  for (const file of byFile.values())
    for (const word of file) df.set(word, (df.get(word) ?? 0) + 1);
  const weight = new Map<string, number>();
  for (const [word, count] of df) {
    if (byFile.size >= 8 && count > byFile.size * 0.8) continue;
    weight.set(word, 1 + Math.log((byFile.size + 1) / (count + 1)));
  }
  return weight;
}

/** Each relation must be supported by a single pair. Never combine a term on one
 * page with a second term on another page to explain an edge. */
export function rankPassagePairs(source: Part[], others: Part[], semantic: boolean) {
  const weights = termWeights([...source, ...others]);
  const weight = (word: string) => weights.get(word) ?? 0;
  const vocabulary = (part: Part) => part.words.filter((word) => weights.has(word));
  const inputs = source.map((from) => ({ from, words: new Set(vocabulary(from)) }));
  const direct = new Map<string, Relation>();
  const meaning = new Map<string, Relation>();
  for (const to of others) {
    const keys = vocabulary(to);
    for (const { from, words } of inputs) {
      if (from.id === to.id) continue;
      const shared = keys.filter((key) => words.has(key));
      if (shared.length >= 2) {
        const coverage = shared.length / Math.sqrt(keys.length * words.size);
        if (coverage >= 0.15 || (shared.length >= 3 && coverage >= 0.08)) {
          shared.sort((a, b) => weight(b) - weight(a));
          const score = (coverage * shared.reduce((n, w) => n + weight(w), 0)) / shared.length;
          if (score > (direct.get(to.id)?.score ?? 0))
            direct.set(to.id, { from, to, terms: shared.slice(0, 3), score });
        }
      }
      // Single-word headings and boilerplate can produce identical vectors on unrelated pages.
      if (semantic && words.size >= 2 && keys.length >= 2 && from.vector && to.vector) {
        let score = 0;
        for (let j = 0; j < from.vector.length; j++) score += from.vector[j]! * to.vector[j]!;
        if (score > (meaning.get(to.id)?.score ?? -Infinity))
          meaning.set(to.id, { from, to, terms: [], score });
      }
    }
  }
  const byScore = (a: Relation, b: Relation) => b.score - a.score || a.to.id.localeCompare(b.to.id);
  const ranked = [...meaning.values()].sort(byScore);
  const median = ranked.length >= 4 ? ranked[Math.floor(ranked.length / 2)]!.score : 0;
  const threshold = Math.max(0.91, Math.min(0.95, median + 0.022));
  const similar = ranked.filter((r) => r.score >= threshold && !direct.has(r.to.id)).slice(0, 8);
  return {
    pairs: [...[...direct.values()].sort(byScore), ...similar].slice(0, 12),
    compared: meaning.size,
  };
}
