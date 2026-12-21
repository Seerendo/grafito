import assert from "node:assert/strict";
import { test } from "node:test";
import { storable, storableText } from "../../src/domain/storable.ts";
import { cleanCell, MAX_TEXT } from "../../src/domain/vault/table.ts";

test("text loses the null character and half an emoji, and nothing else", () => {
  assert.equal(storableText("a\u0000b"), "ab");
  assert.equal(storableText("fin \ud83c"), "fin \ufffd");
  assert.equal(storableText("ñ 日本 🎉\r\n\t\u0001"), "ñ 日本 🎉\r\n\t\u0001");
});

test("every text of a value is cleaned, whatever holds it", () => {
  const bytes = new Uint8Array([0, 1]);
  assert.deepEqual(
    storable({ a: "x\u0000", list: [{ b: "\u0000y" }, 3, null, true], bytes, gone: undefined }),
    { a: "x", list: [{ b: "y" }, 3, null, true], bytes, gone: undefined },
  );
});

test("a cell cut in the middle of an emoji can still be kept as jsonb", () => {
  const cut = cleanCell("text", `${"x".repeat(MAX_TEXT - 1)}🎉`);
  assert.equal(typeof cut, "string");
  assert.doesNotMatch(JSON.stringify(cut), /\\ud/i);
  assert.equal(cleanCell("text", "\u0000"), null);
  assert.equal(cleanCell("identifier", " A\u0000 "), "A");
});
