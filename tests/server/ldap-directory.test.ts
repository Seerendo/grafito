import assert from "node:assert/strict";
import test from "node:test";
import { directoryFilter } from "../../src/lib/auth/ldap.server.ts";

/** Searching the directory to add people before their first sign-in. */

const config = { userFilter: "(uid={{username}})", nameAttr: "cn", emailAttr: "mail" };

test("busca por usuario, nombre o correo dentro del filtro del proveedor", () => {
  assert.equal(
    directoryFilter(config, " carla "),
    "(|(uid=*carla*)(&(uid=*)(cn=*carla*))(&(uid=*)(mail=*carla*)))",
  );
  assert.equal(
    directoryFilter(
      { ...config, userFilter: "(&(objectClass=user)(sAMAccountName={{username}}))" },
      "ana",
    ),
    "(|(&(objectClass=user)(sAMAccountName=*ana*))(&(&(objectClass=user)(sAMAccountName=*))(cn=*ana*))(&(&(objectClass=user)(sAMAccountName=*))(mail=*ana*)))",
  );
});

test("lo escrito no puede cambiar el filtro", () => {
  const filter = directoryFilter(config, "*)(uid=*");
  assert.ok(!filter.includes("*)(uid=*"));
  assert.ok(filter.includes("\\2a\\29\\28uid=\\2a"));
});
