import assert from "node:assert/strict";
import { test } from "node:test";
import { placed } from "../../src/domain/vault/order.ts";
import { cleanWidgets } from "../../src/domain/vault/pivot.ts";

const list = ["a", "b", "c", "d"].map((id) => ({ id }));
const names = (items: { id: string }[]) => items.map((item) => item.id).join("");

test("lo que se mueve queda antes o después de otro, y lo demás no se toca", () => {
  assert.equal(names(placed(list, "a", { id: "c", after: true })), "bcad");
  assert.equal(names(placed(list, "a", { id: "c", after: false })), "bacd");
  assert.equal(names(placed(list, "d", { id: "a", after: false })), "dabc");
  // Nothing to change gives the same list, so nothing is saved.
  assert.equal(placed(list, "b", { id: "a", after: true }), list);
  assert.equal(placed(list, "b", { id: "b", after: true }), list);
  assert.equal(placed(list, "b", { id: "x", after: true }), list);
  assert.equal(placed(list, "x", { id: "b", after: true }), list);
});

test("el tamaño de un gráfico queda dentro de sus límites", () => {
  const size = (wide: unknown, tall: unknown) => {
    const [widget] = cleanWidgets([{ id: "a", wide, tall }]);
    return [widget!.wide, widget!.tall];
  };
  assert.deepEqual(size(undefined, null), [null, null]);
  assert.deepEqual(size(9, 1), [4, 2]);
  assert.deepEqual(size(2.4, 99), [2, 14]);
  assert.deepEqual(size("3", Number.NaN), [null, null]);
});
