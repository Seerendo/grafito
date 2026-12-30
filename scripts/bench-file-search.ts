/** node --max-old-space-size=4096 scripts/bench-file-search.ts [100000|1000000]
 * Synthetic metadata only. Verify ranks and pagination before publishing timings. */
import assert from "node:assert/strict";
import { fileIndex, parseFileQuery, searchFiles } from "../src/domain/vault/quick-search.ts";
const size = Number(process.argv[2] ?? 100_000);
assert.ok(Number.isInteger(size) && size > 0 && size <= 1_000_000);
const folders = Array.from({ length: 250 }, (_, i) => ({
  id: String(i),
  name: "Equipo " + i,
  parentId: null,
}));
const docs = Array.from({ length: size }, (_, i) => ({
  id: String(i),
  title: "Informe de revisión " + String(i).padStart(6, "0"),
  file: { name: "documento-" + i + (i % 3 ? ".pdf" : ".csv"), mime: "" },
  kind: "file" as const,
  portfolioId: String(i % 250),
}));
const start = performance.now();
const index = fileIndex(docs, folders, "Personal");
const built = performance.now();
const queries = Array.from({ length: 35 }, (_, i) => {
  const n = (i * 118327 + 151) % size;
  const q = "revisión " + String(n).padStart(6, "0");
  return parseFileQuery(i % 2 ? q : q + " ext:" + (n % 3 ? "pdf" : "csv"));
});
function run() {
  const times: number[] = [];
  const hits = queries.map((query, i) => {
    const t = performance.now();
    const result = searchFiles(index, query, 40);
    if (i >= 5) times.push(performance.now() - t);
    assert.deepEqual(result.ids, [String((i * 118327 + 151) % size)]);
    return result;
  });
  times.sort((a, b) => a - b);
  return {
    hits,
    ms: { median: ((times[14]! + times[15]!) / 2).toFixed(3), p95: times[28]!.toFixed(3) },
  };
}
const cold = run();
const t = performance.now();
while (!index.advance(8192)) {
  /* measure CPU time without browser scheduling */
}
const ready = performance.now();
const hot = run();
assert.deepEqual(hot.hits, cold.hits);
console.log({
  size,
  metadataMs: Math.round(built - start),
  postingsMs: Math.round(ready - t),
  heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
});
console.table({ scan: cold.ms, trigrams: hot.ms });
