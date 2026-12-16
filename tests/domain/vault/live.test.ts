import assert from "node:assert/strict";
import { test } from "node:test";
import { carryCaret, changedSpan, mergeLive, personColor } from "../../../src/domain/vault/live.ts";

/** Two people typing in the same note at once. */

const merged = (base: string, mine: string, theirs: string) => {
  const result = mergeLive(base, mine, theirs);
  return result.ok ? result.text : null;
};

test("finds the stretch that changed", () => {
  assert.deepEqual(changedSpan("hola mundo", "hola gran mundo"), {
    start: 5,
    end: 5,
    text: "gran ",
  });
  assert.deepEqual(changedSpan("aaa", "aa"), { start: 2, end: 3, text: "" });
});

test("the caret stays by the same words", () => {
  assert.equal(carryCaret("uno dos", "cero uno dos", 4), 9);
  assert.equal(carryCaret("uno dos", "uno dos tres", 4), 4);
  // The words it was among are gone: it stays at what replaced them.
  assert.equal(carryCaret("uno dos tres", "uno tres", 6), 4);
});

test("different parts of one line are both kept", () => {
  assert.equal(merged("uno dos tres", "UNO dos tres", "uno dos TRES"), "UNO dos TRES");
  assert.equal(merged("uno dos tres", "uno dos TRES", "UNO dos tres"), "UNO dos TRES");
});

test("both typing at the same place loses nothing", () => {
  const text = merged("a\n", "a\nmía", "a\nsuya");
  assert.ok(text?.includes("mía") && text.includes("suya"));
  const lines = merged("a\nz", "a\nmía\nz", "a\nsuya\nz");
  assert.ok(lines?.includes("mía") && lines.includes("suya"));
});

test("the same words changed in two ways are left to the person", () => {
  assert.equal(merged("uno dos tres", "uno DOS tres", "uno 2 tres"), null);
});

test("a person's colour does not change", () => {
  assert.equal(personColor("ana"), personColor("ana"));
  assert.match(personColor("luis"), /^#[0-9a-f]{6}$/);
});
