import assert from "node:assert/strict";
import { test } from "node:test";
import { rowsText } from "../../src/domain/count.ts";
import { translate } from "../../src/domain/i18n.ts";

test("las filas concuerdan con cuántas hay", () => {
  const says = (shown: number, total: number) => translate("es", ...rowsText(shown, total));
  assert.equal(says(0, 1), "0 de 1 fila");
  assert.equal(says(1, 1), "1 fila");
  assert.equal(says(0, 0), "0 filas");
  assert.equal(says(1, 3), "1 de 3 filas");
  assert.equal(translate("en", ...rowsText(0, 1)), "0 of 1 row");
});
