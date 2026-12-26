import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingText, rowsText, signedText } from "../../src/domain/count.ts";
import { translate } from "../../src/domain/i18n.ts";

test("las filas concuerdan con cuántas hay", () => {
  const says = (shown: number, total: number) => translate("es", ...rowsText(shown, total));
  assert.equal(says(0, 1), "0 de 1 fila");
  assert.equal(says(1, 1), "1 fila");
  assert.equal(says(0, 0), "0 filas");
  assert.equal(says(1, 3), "1 de 3 filas");
  assert.equal(translate("en", ...rowsText(0, 1)), "0 of 1 row");
});

test("las firmas concuerdan con cuántas hay", () => {
  assert.equal(translate("es", ...signedText(0)), "Sin firmas");
  assert.equal(translate("es", ...signedText(1)), "1 firmada");
  assert.equal(translate("es", ...signedText(2)), "2 firmadas");
  assert.equal(translate("es", ...pendingText(1)), "1 pendiente");
  assert.equal(translate("es", ...pendingText(3)), "3 pendientes");
  assert.equal(translate("en", ...pendingText(1)), "1 pending");
});
