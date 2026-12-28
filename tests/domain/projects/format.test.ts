import assert from "node:assert/strict";
import { test } from "node:test";
import { formatted, type Format } from "../../../src/domain/projects/format.ts";

/** The text after it, with what stays selected between «‹» and «›». */
function after(marked: string, format: Format): string {
  const start = marked.indexOf("‹");
  const end = marked.indexOf("›") - 1;
  const text = marked.replace(/[‹›]/g, "");
  const { from, to, words, select } = formatted(text, start, end, format);
  const done = text.slice(0, from) + words + text.slice(to);
  return `${done.slice(0, select[0])}‹${done.slice(select[0], select[1])}›${done.slice(select[1])}`;
}

test("a sign goes around what is chosen, and given again it is taken away", () => {
  assert.equal(after("ver ‹esto› ya", "bold"), "ver **‹esto›** ya");
  assert.equal(after("ver **‹esto›** ya", "bold"), "ver ‹esto› ya");
  assert.equal(after("ver **‹esto›** ya", "italic"), "ver ***‹esto›*** ya");
  assert.equal(after("‹›", "code"), "`‹›`");
});

test("lists and quotes take whole lines", () => {
  assert.equal(after("a\nu‹no\nd›os\nb", "numbers"), "a\n‹1. uno\n2. dos›\nb");
  assert.equal(after("a\n‹1. uno\n2. dos›\nb", "numbers"), "a\n‹uno\ndos›\nb");
  assert.equal(after("‹›", "tasks"), "- [ ] ‹›");
  assert.equal(after("di‹›jo", "quote"), "> dijo‹›");
  assert.equal(after("‹let a;›", "block"), "```\n‹let a;›\n```");
});

test("a link leaves its address chosen, to write it", () => {
  assert.equal(after("‹Acta›", "link"), "[Acta](‹https://›)");
});
