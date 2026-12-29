import assert from "node:assert/strict";
import { test } from "node:test";
import { draftOf, MOST_CARDS, namedIn } from "../../src/domain/chat-work.ts";

const codes = new Set(["ABC", "OBRA"]);
const named = (text: string) => namedIn(text, undefined, codes);

test("the packages a message names, once each and as they are called", () => {
  assert.deepEqual(named("mira abc-42 y **OBRA-7**, y otra vez ABC-0042"), [
    "ABC-0042",
    "OBRA-0007",
  ]);
  assert.deepEqual(named("> ABC-1 \nsí"), ["ABC-0001"]);
  assert.deepEqual(named("CVE-2026 no es de aquí"), []);
  assert.equal(named("ABC-1 ABC-2 ABC-3 ABC-4 ABC-5").length, MOST_CARDS);
  assert.deepEqual(namedIn("ABC-1", undefined, new Set()), []);
});

test("neither in code nor in an address", () => {
  assert.deepEqual(named("`ABC-1` y https://a.org/ABC-2"), []);
  assert.deepEqual(named("```\nABC-3\n```"), []);
});

test("a package made from a message", () => {
  assert.deepEqual(draftOf(" Falta la firma "), { title: "Falta la firma", description: "" });
  assert.deepEqual(draftOf("Falta la firma\nde Luis"), {
    title: "Falta la firma",
    description: "Falta la firma\nde Luis",
  });
  const long = draftOf("palabra ".repeat(40));
  assert.ok(long.title.length <= 120 && long.title.endsWith("palabra…"));
  assert.equal(long.description.length, 319);
  assert.ok(draftOf("x".repeat(500)).title.length <= 120);
});
