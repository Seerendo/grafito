import assert from "node:assert/strict";
import { test } from "node:test";
import { tsQuery } from "../../../src/domain/mail/search.ts";

test("each word is there, the last one maybe unfinished", () => {
  assert.equal(tsQuery("  Factura de MARZO "), "'factura' & 'de' & 'marzo':*");
  assert.equal(tsQuery("¡¿?! '' & |"), "");
});

test("an address or a file name is looked for whole and in pieces", () => {
  assert.equal(
    tsQuery("de ana@empresa.com"),
    "'de' & ('ana@empresa.com':* | 'ana' & 'empresa' & 'com':*)",
  );
  assert.equal(tsQuery("informe.pdf ya"), "('informe.pdf' | 'informe' & 'pdf') & 'ya':*");
  assert.equal(tsQuery("ana@"), "'ana':*");
});
