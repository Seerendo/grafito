import assert from "node:assert/strict";
import { test } from "node:test";
import { extractWikiLinks, replaceWikiTitle } from "../../../src/domain/vault/links.ts";

test("a renamed note keeps every link to it, also those written with spaces inside", () => {
  const content = "[[Nota]] [[ nota ]] [[Nota#Uno|así]] [[ Nota | otra]] [[Nota larga]]";
  const next = replaceWikiTitle(content, "Nota", "Acta");
  assert.equal(next, "[[Acta]] [[ Acta ]] [[Acta#Uno|así]] [[ Acta | otra]] [[Nota larga]]");
  assert.deepEqual(extractWikiLinks(next), ["Acta", "Nota larga"]);
});
