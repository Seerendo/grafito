import type { TopicMatch, TopicRequest } from "@/domain/vault/topics";

/** Fixed destinations. Neither a browser request nor a custom URL can redirect vault content. */
function endpoint() {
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
const CACHE_SIZE = 2500;
const cache = new Map<string, Float32Array>();
type Candidate = { id: string; key: string };

export function vectorSample(docs: Candidate[]) {
  return endpoint() ? docs.slice(0, SAMPLE) : [];
}

export function needsVector(key: string) {
  return !cache.has(key);
}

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

/** Only eligible, revision-keyed samples from this owner. Never cache raw passages or queries. */
export async function withEmbeddings(
  matches: TopicMatch[],
  request: TopicRequest,
  docs: Candidate[],
  samples: Map<string, string>,
): Promise<{ matches: TopicMatch[]; embedded?: number }> {
  const url = endpoint();
  if (!url || !docs.length) return { matches };
  const deadline = AbortSignal.timeout(5500);
  try {
    const vectors = new Map<string, Float32Array>();
    const missing: Candidate[] = [];
    for (const doc of docs) {
      const known = cache.get(doc.key);
      if (known) vectors.set(doc.id, known);
      else if (samples.has(doc.key)) missing.push(doc);
    }
    for (let i = 0; i < missing.length; i += 16) {
      const batch = missing.slice(i, i + 16);
      const texts = batch.map((doc) => "passage: " + samples.get(doc.key));
      const result = await encode(url, texts, deadline);
      batch.forEach(({ id, key }, j) => {
        vectors.set(id, result[j]!);
        cache.set(key, result[j]!);
        if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
      });
    }
    const source = "source" in request ? request.source : undefined;
    const reference =
      "query" in request
        ? (await encode(url, ["query: " + request.query], deadline))[0]
        : vectors.get(request.source);
    if (!reference) return { matches, embedded: 0 };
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
  } catch {
    // An optional worker must never take down the existing search.
    return { matches, embedded: 0 };
  }
}
