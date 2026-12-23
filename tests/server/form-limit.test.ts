import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowPublicApp,
  allowPublicForm,
  clientAddress,
  LIMITS,
  resetFormLimits,
} from "../../src/server/form-limit.ts";

/** Public form submission limits. */

test("una misma dirección no puede enviar sin parar", () => {
  resetFormLimits();
  for (let index = 0; index < LIMITS.submitPerAddress; index += 1)
    assert.ok(allowPublicForm("submit", "t", "1.1.1.1", 1000));
  assert.equal(allowPublicForm("submit", "t", "1.1.1.1", 1000), false);
  // Another address is allowed; the first is allowed again after one minute.
  assert.ok(allowPublicForm("submit", "t", "2.2.2.2", 1000));
  assert.ok(allowPublicForm("submit", "t", "1.1.1.1", 62_000));
});

test("el formulario entero tiene su tope", () => {
  resetFormLimits();
  for (let index = 0; index < LIMITS.submitPerForm; index += 1)
    assert.ok(allowPublicForm("submit", "f", `10.0.0.${index}`, 1000));
  assert.equal(allowPublicForm("submit", "f", "10.0.1.1", 1000), false);
});

test("quien insiste desde una dirección no gasta los envíos de los demás", () => {
  resetFormLimits();
  for (let index = 0; index < LIMITS.submitPerForm * 2; index += 1)
    allowPublicForm("submit", "g", "1.1.1.1", 1000);
  assert.ok(allowPublicForm("submit", "g", "2.2.2.2", 1000));
});

test("la dirección es la que añade el gateway, no la que manda el cliente", () => {
  assert.equal(
    clientAddress(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" })),
    "203.0.113.9",
  );
  assert.equal(clientAddress(new Headers()), "desconocida");
});

test("una aplicación publicada aguanta una oficina, no un barrido", () => {
  resetFormLimits();
  for (let index = 0; index < LIMITS.appPerAddress; index += 1)
    assert.ok(allowPublicApp("1.1.1.1", 1000));
  assert.equal(allowPublicApp("1.1.1.1", 1000), false);
  assert.ok(allowPublicApp("2.2.2.2", 1000));
  assert.ok(allowPublicApp("1.1.1.1", 62_000));
});
