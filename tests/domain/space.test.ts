import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkShares,
  convertSize,
  formatBytes,
  sizeBytes,
  splitSize,
} from "../../src/domain/space.ts";

/** Portfolio storage allocation and size formatting without a database. */

test("formato de tamaños", () => {
  assert.equal(formatBytes(0), "0 KB");
  assert.equal(formatBytes(512), "1 KB");
  assert.equal(formatBytes(5 * 1024 ** 2), "5 MB");
  assert.equal(formatBytes(2 * 1024 ** 3), "2 GB");
  assert.equal(formatBytes(1.5 * 1024 ** 3), "1.5 GB");
  assert.equal(formatBytes(1024 ** 4), "1 TB");
});

test("el reparto no pasa del portafolio", () => {
  const MB = 1024 ** 2;
  assert.equal(checkShares(null, new Map([["a", 999 * MB]])), null);
  assert.equal(
    checkShares(
      100 * MB,
      new Map([
        ["a", 40 * MB],
        ["b", 60 * MB],
      ]),
    ),
    null,
  );
  assert.match(checkShares(100 * MB, new Map([["a", 120 * MB]])) ?? "", /más que el portafolio/);
  assert.match(
    checkShares(
      100 * MB,
      new Map([
        ["a", 60 * MB],
        ["b", 60 * MB],
      ]),
    ) ?? "",
    /pasa del espacio/,
  );
});

test("un tope en GB se muestra en GB, no en MB", () => {
  const GB = 1024 ** 3;
  assert.deepEqual(splitSize(60 * GB), { amount: "60", unit: "GB" });
  assert.deepEqual(splitSize(1.5 * GB), { amount: "1.5", unit: "GB" });
  assert.deepEqual(splitSize(100 * GB), { amount: "100", unit: "GB" });
  assert.deepEqual(splitSize(2 * 1024 * GB), { amount: "2", unit: "TB" });
  assert.deepEqual(splitSize(500 * 1024 ** 2), { amount: "500", unit: "MB" });
  assert.deepEqual(splitSize(null), { amount: "", unit: "GB" });
});

test("cambiar de unidad no multiplica el tope guardado", () => {
  const GB = 1024 ** 3;
  let bytes = 60 * GB;
  // GB → MB → GB, several times: the size stays 60 GB.
  for (let round = 0; round < 3; round++) {
    const inMb = convertSize(bytes, "MB");
    assert.equal(inMb, "61440");
    assert.equal(sizeBytes(inMb, "MB"), bytes);
    const inGb = convertSize(sizeBytes(inMb, "MB"), "GB");
    assert.equal(inGb, "60");
    bytes = sizeBytes(inGb, "GB") as number;
  }
  assert.equal(bytes, 60 * GB);
});

test("lo escrito se lee en su unidad", () => {
  assert.equal(sizeBytes("60", "GB"), 60 * 1024 ** 3);
  assert.equal(sizeBytes("1,5", "GB"), 1.5 * 1024 ** 3);
  assert.equal(sizeBytes("  ", "GB"), null);
  assert.ok(Number.isNaN(sizeBytes("diez", "GB")));
  assert.ok(Number.isNaN(sizeBytes("-1", "MB")));
});
