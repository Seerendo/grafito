import assert from "node:assert/strict";
import test from "node:test";
import { modernPdfJs } from "../../src/domain/pdf-support.ts";

/** Which PDF.js build a browser gets. */

const fn = () => undefined;
const complete = () =>
  ({
    Map: { prototype: { getOrInsertComputed: fn } },
    Math: { sumPrecise: fn },
    Promise: { try: fn, withResolvers: fn },
    URL: { parse: fn },
    Uint8Array: { fromBase64: fn, prototype: { toBase64: fn, toHex: fn } },
  }) as unknown as typeof globalThis;

test("un navegador con todo lo reciente recibe la versión moderna", () => {
  assert.equal(modernPdfJs(complete()), true);
});

test("si falta una sola función reciente, recibe la versión de compatibilidad", () => {
  const scope = complete() as unknown as Record<string, Record<string, unknown>>;
  delete (scope.Map!.prototype as Record<string, unknown>).getOrInsertComputed;
  assert.equal(modernPdfJs(scope as unknown as typeof globalThis), false);
  const other = complete() as unknown as Record<string, Record<string, unknown>>;
  delete other.Math!.sumPrecise;
  assert.equal(modernPdfJs(other as unknown as typeof globalThis), false);
  assert.equal(modernPdfJs({} as typeof globalThis), false);
});
