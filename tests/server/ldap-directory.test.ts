import assert from "node:assert/strict";
import test from "node:test";
import { directoryFilter } from "../../src/lib/auth/ldap.server.ts";

/** Searching the directory to add people before their first sign-in. */

const config = { userFilter: "(uid={{username}})", nameAttr: "cn", emailAttr: "mail" };

const inNames = (word: string) =>
  `(cn=*${word}*)(displayName=*${word}*)(givenName=*${word}*)(sn=*${word}*)(mail=*${word}*)`;

test("busca por usuario, nombres o correo dentro del filtro del proveedor", () => {
  assert.equal(directoryFilter(config, " carla "), `(&(uid=*)(|(uid=*carla*)${inNames("carla")}))`);
  const active = "(&(objectClass=user)(sAMAccountName={{username}}))";
  assert.equal(
    directoryFilter({ ...config, userFilter: active }, "ana"),
    `(&${active.replace("{{username}}", "*")}(|${active.replace("{{username}}", "*ana*")}${inNames("ana")}))`,
  );
});

test("nombre y apellido se buscan por separado, en cualquier orden", () => {
  assert.equal(
    directoryFilter(config, "Pérez, Juan"),
    `(&(uid=*)(|(uid=*Pérez*)${inNames("Pérez")})(|(uid=*Juan*)${inNames("Juan")}))`,
  );
});

test("lo escrito no puede cambiar el filtro", () => {
  const filter = directoryFilter(config, "*)(uid=*");
  assert.ok(!filter.includes("*)(uid=*"));
  assert.ok(filter.includes("\\2a\\29\\28uid=\\2a"));
});
