/** Run with node --experimental-strip-types scripts/bench-file-search.ts. No server or user data. */
import assert from "node:assert/strict";
import { exactPhraseFilter } from "../src/domain/search-text.ts";
import { fileIndex, parseFileQuery, searchFiles } from "../src/domain/vault/quick-search.ts";

const folders = Array.from({ length: 250 }, (_, i) => ({
  id: String(i),
  name: `Equipo ${i}`,
  parentId: null,
}));
const docs = Array.from({ length: 50_000 }, (_, i) => ({
  id: String(i),
  title: `Informe de revisión ${String(i).padStart(5, "0")}`,
  file: { name: `documento-${i}.pdf`, mime: "application/pdf" },
  kind: "file" as const,
  portfolioId: String(i % folders.length),
}));
const start = performance.now();
const index = fileIndex(docs, folders, "Personal");
console.log("Index creation (ms)", (performance.now() - start).toFixed(2));
const before: number[] = [];
const after: number[] = [];
// Compare the same title queries to the old cmdk filter alone. No React, content search or I/O.
for (let i = 0; i < 35; i++) {
  const query = `revision ${String((i * 1171) % docs.length).padStart(5, "0")}`;
  const begin = performance.now();
  const expected = docs.filter((doc) => exactPhraseFilter(doc.title, query));
  const middle = performance.now();
  const result = searchFiles(index, parseFileQuery(query), 40);
  const end = performance.now();
  assert.deepEqual(
    result.ids,
    expected.map((doc) => doc.id),
  );
  assert.equal(result.ids.length, 1);
  if (i >= 5) {
    before.push(middle - begin);
    after.push(end - middle);
  }
}
function timings(ms: number[]) {
  ms.sort((a, b) => a - b);
  const middle = ms.length / 2;
  return {
    median: ((ms[middle - 1]! + ms[middle]!) / 2).toFixed(2),
    p95: ms[Math.ceil(ms.length * 0.95) - 1]!.toFixed(2),
  };
}
console.table({ filter: timings(before), indexed: timings(after) });
