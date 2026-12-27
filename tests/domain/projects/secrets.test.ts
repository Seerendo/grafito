import assert from "node:assert/strict";
import { test } from "node:test";
import { isSmallText, looksSecret } from "../../../src/domain/projects/secrets.ts";

// Made up, and cut in two so that no scanner of secrets takes them for real ones.
test("keys and tokens of the usual shapes are seen", () => {
  for (const text of [
    "-----BEGIN " + "RSA PRIVATE KEY-----\nMIIEow…",
    "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
    "la clave es AK" + "IAIOSFODNN7EXAMPLE, no la pierdas",
    "token gh" + "p_0123456789abcdefghijABCDEFGHIJ012345",
    "github_" + "pat_11ABCDEFG0123456789_abcdefghijklmnop",
    "xo" + "xb-123456789012-abcdefghijkl",
    "ey" +
      "JhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123",
  ])
    assert.equal(looksSecret(text), true, text);
});

test("a password written with its name and a value", () => {
  for (const text of [
    "password=secreto",
    "password: hunter22",
    "La contraseña: Mesa-2026 para entrar",
    '{"password": "abc123"}',
    "DB_PASSWORD = 'k9!xz7q'",
    "api_key: 8f14e45fceea167a",
    "postgres://grafito:s3cr3t@db:5432/grafito",
  ])
    assert.equal(looksSecret(text), true, text);
});

test("ordinary text, and passwords that are only named or hidden, are not", () => {
  for (const text of [
    "",
    "Cuando el usuario cambia la contraseña, la página se queda en blanco.",
    "contraseña: cámbiala mañana",
    "La contraseña: hay que pedirla.",
    "password: ****",
    "password: <la tuya>",
    "password=${DB_PASS}",
    "postgres://grafito:****@db:5432/grafito",
    "https://example.com:8080/ruta",
    "Escríbele a ana@example.com",
    "the bearer of this note",
    "Clave: Secreto",
  ])
    assert.equal(looksSecret(text), false, text);
});

test("small text files are looked at, the rest is not", () => {
  assert.equal(isSmallText({ name: "app.log", type: "", size: 2000 }), true);
  assert.equal(isSmallText({ name: ".env", type: "", size: 200 }), true);
  assert.equal(isSmallText({ name: "notas", type: "text/plain", size: 200 }), true);
  assert.equal(isSmallText({ name: "foto.png", type: "image/png", size: 200 }), false);
  assert.equal(isSmallText({ name: "big.log", type: "text/plain", size: 2 * 1024 * 1024 }), false);
});
