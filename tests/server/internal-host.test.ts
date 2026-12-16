import assert from "node:assert/strict";
import { test } from "node:test";
import { internalHostReason } from "../../src/server/internal-host.ts";

test("servicios de Compose y enlace local se rechazan (GRAF-15, GRAF-17)", () => {
  for (const host of [
    "postgres",
    "grafeno",
    "collabora",
    "clamav",
    "latex",
    "gateway",
    "backup",
    "169.254.169.254",
    "[::ffff:169.254.169.254]",
    "[fe80::1]",
  ])
    assert.ok(internalHostReason(host), host);
});

test("la red local, internet y los proveedores permitidos se aceptan", () => {
  for (const host of ["192.168.1.20", "10.0.0.5", "sso.example.com", "127.example.com"])
    assert.equal(internalHostReason(host), null, host);
  assert.equal(internalHostReason("keycloak", ["keycloak", "openldap"]), null);
  assert.ok(internalHostReason("keycloak"));
});

test("este mismo servidor se rechaza, salvo permiso expreso", () => {
  for (const url of [
    "ldap://localhost:389",
    "http://localhost./realm",
    "http://app.localhost",
    "http://127.0.0.1:7815",
    "http://127.1",
    "ldap://127.1:389",
    "ldap://2130706433",
    "http://2130706433",
    "http://0.0.0.0:5432",
    "http://[::1]:5432",
    "http://[::]:5432",
    "http://[::ffff:127.0.0.1]",
    "ldap://[::ffff:127.0.0.1]",
  ]) {
    const { hostname } = new URL(url);
    assert.ok(internalHostReason(hostname, [], false), url);
    assert.equal(internalHostReason(hostname, [], true), null, url);
  }
  assert.ok(internalHostReason("grafeno", [], true));
  assert.ok(internalHostReason("169.254.169.254", [], true));
});
