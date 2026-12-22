import assert from "node:assert/strict";
import { test } from "node:test";
import { copyName } from "../../src/domain/vault/copy-name.ts";

test("una copia conserva su nombre si está libre y si no lleva «copia» y un número", () => {
  const taken = new Set(["acta.pdf", "fotos"]);
  assert.equal(copyName("Plano.pdf", taken), "Plano.pdf");
  assert.equal(copyName("Acta.pdf", taken), "Acta copia.pdf");
  assert.equal(copyName("Acta.pdf", taken), "Acta copia 2.pdf");
  assert.equal(copyName("Acta copia.pdf", taken), "Acta copia 3.pdf");
  assert.equal(copyName("Fotos", taken), "Fotos copia");
  assert.equal(copyName("Plano.pdf", taken), "Plano copia.pdf");
});
