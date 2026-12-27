import type { TopicMatch, TopicRequest } from "@/domain/vault/topics";

/** Fixed destinations. Neither a browser request nor a custom URL can redirect vault content. */
export function endpoint() {
  switch (process.env.GRAFITO_EMBEDDINGS) {
    case "local":
      return "http://127.0.0.1:8765/embed";
    case "sidecar":
      return "http://embeddings:8765/embed";
    default:
      return null;
  }
}

const SAMPLE = 96;

async function encode(url: string, texts: string[], signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(texts),
    redirect: "error",
    signal,
  });
  const size = Number(response.headers.get("content-length"));
  if (!response.ok || !(size > 0 && size <= 256 * 1024)) throw new Error("Encoder unavailable");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length !== texts.length) throw new Error("Wrong batch size");
  return rows.map((values) => {
    if (!Array.isArray(values) || values.length !== 384 || !values.every(Number.isFinite))
      throw new Error("Invalid vector");
    const norm = Math.hypot(...values);
    if (Math.abs(norm - 1) > 0.001) throw new Error("Expected a normalized vector");
    return Float32Array.from(values);
  });
}

/** Cosine is a ranking signal, never a probability. Ignore weak and undifferentiated neighbours. */
export function nearest(
  reference: Float32Array,
  candidates: ReadonlyMap<string, Float32Array>,
  source?: string,
) {
  const ranked: { id: string; score: number }[] = [];
  for (const [id, vector] of candidates) {
    if (id === source) continue;
    let score = 0;
    for (let j = 0; j < vector.length; j++) score += reference[j]! * vector[j]!;
    ranked.push({ id, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  const floor = source ? 0.9 : 0.84;
  const median = ranked.length >= 4 ? ranked[Math.floor(ranked.length / 2)]!.score : 0;
  const cut = Math.max(
    floor,
    Math.min(median + 0.022, floor + 0.04),
    (ranked[0]?.score ?? 0) - 0.035,
  );
  return ranked.filter((hit) => hit.score >= cut).slice(0, 8);
}

/** Request-local deadline shared by all batches. The server never persists query vectors. */
export function encoder() {
  const url = endpoint();
  const deadline = AbortSignal.timeout(5500);
  let failed = false;
  let remaining = url ? SAMPLE : 0;
  return {
    // Recent and older candidates share one inference budget. Cached vectors cost nothing.
    sample<T>(docs: T[]) {
      const batch = failed ? [] : docs.slice(0, remaining);
      remaining -= batch.length;
      return batch;
    },
    async vectors(texts: string[]) {
      if (!url || failed || !texts.length) return [];
      const vectors: Float32Array[] = [];
      try {
        for (let i = 0; i < texts.length; i += 16) {
          vectors.push(...(await encode(url, texts.slice(i, i + 16), deadline)));
        }
        return vectors;
      } catch {
        failed = true;
        return [];
      }
    },
    failed: () => failed,
  };
}

/** Fixed, disjoint projections for approximate retrieval. Only exact cosine decides a match. */
export function bands(vector: Float32Array) {
  const keys: string[] = [];
  for (let band = 0; band < 16; band++) {
    let code = 0;
    for (let i = 0; i < 12; i++) {
      const at = band * 24 + 2 * i;
      code = (code << 1) | Number(vector[at]! > vector[at + 1]!);
    }
    keys.push("v" + band + "." + code);
  }
  return keys;
}

export function withEmbeddings(
  matches: TopicMatch[],
  request: TopicRequest,
  vectors: Map<string, Float32Array>,
  reference?: Float32Array,
): { matches: TopicMatch[]; embedded?: number } {
  if (!endpoint()) return { matches };
  if (!reference || !vectors.size) return { matches, embedded: 0 };
  const source = "source" in request ? request.source : undefined;
  const known = new Set(matches.map((hit) => hit.id));
  const added: TopicMatch[] = nearest(reference, vectors, source)
    .filter(({ id }) => !known.has(id))
    .map(({ id }) => ({ id, indirect: false, semantic: true, terms: [] }));
  return {
    matches: [
      ...matches.filter((hit) => !hit.indirect),
      ...added,
      ...matches.filter((hit) => hit.indirect),
    ],
    embedded: vectors.size,
  };
}
