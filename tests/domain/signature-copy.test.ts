import assert from "node:assert/strict";
import { test } from "node:test";
import { signingName } from "../../src/domain/signature-copy.ts";

test("la copia para firmar lleva su nombre, con la extensión al final", () => {
  assert.equal(signingName("Contrato.pdf", []), "Contrato (firmas).pdf");
  assert.equal(signingName("Contrato", []), "Contrato (firmas)");
  assert.equal(signingName("v1.2 final.PDF", []), "v1.2 final (firmas).PDF");
});

test("si ya hay una con ese nombre, se numera", () => {
  assert.equal(signingName("A", ["a (firmas)", "A (firmas 2)"]), "A (firmas 3)");
});
