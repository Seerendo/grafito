import assert from "node:assert/strict";
import { test } from "node:test";
import { readCitation, workQuestion } from "../../../src/domain/federation/work.ts";

const places = [{ id: "b", url: "https://b.test" }];

test("only the address of a package of a known instance is a citation", () => {
  const read = (text: string) => readCitation(text, places);
  assert.deepEqual(read(" https://b.test/projects?work=ABC-0042 "), {
    place: places[0],
    name: "ABC-0042",
  });
  for (const text of [
    "ABC-0042",
    "https://c.test/projects?work=ABC-0042",
    "https://b.test.evil.test/projects?work=ABC-0042",
    "https://b.test/notes?work=ABC-0042",
    "https://b.test/projects",
    "https://b.test/projects?work=%22%3E",
    "javascript:alert(1)",
  ])
    assert.equal(read(text), null, text);
});

test("a question has a few names and nothing else", () => {
  const asks = (body: unknown) => workQuestion.safeParse(body).success;
  assert.ok(asks({ packages: ["ABC-0042", crypto.randomUUID()] }));
  assert.ok(!asks({ packages: [] }));
  assert.ok(!asks({ packages: Array.from({ length: 21 }, () => "A-1") }));
  assert.ok(!asks({ packages: ["a'b"] }));
  assert.ok(!asks({ packages: ["A-1"], person: "root" }));
});
