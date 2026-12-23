import assert from "node:assert/strict";
import { test } from "node:test";
import { copiedText, copyName } from "../../../src/domain/vault/copy-name.ts";

test("a copy takes the first free name", () => {
  const taken = new Set(["acta.pdf"]);
  assert.equal(copyName("Acta.pdf", taken), "Acta copia.pdf");
  assert.equal(copyName("Acta.pdf", taken), "Acta copia 2.pdf");
  assert.equal(copyName("Otra", taken), "Otra");
});

test("the heading of a copied note follows its title only when it was the title", () => {
  assert.equal(copiedText("# Plan\n\ntexto", "Plan", "Plan copia"), "# Plan copia\n\ntexto");
  assert.equal(copiedText("# Plan", "Plan", "Plan copia"), "# Plan copia");
  // Another heading that starts the same is left as it was written.
  assert.equal(copiedText("# Planta baja\n", "Plan", "Plan copia"), "# Planta baja\n");
  assert.equal(copiedText("# Plan de obra", "Plan", "Plan copia"), "# Plan de obra");
});
