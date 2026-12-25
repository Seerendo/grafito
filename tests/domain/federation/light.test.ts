import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  hubProfile,
  isLightHub,
  lightFunction,
  lightPath,
} from "../../../src/domain/federation/light.ts";

test("the profile: full unless it says light, only in a Hub, and never guessed", () => {
  assert.equal(hubProfile(undefined), "full");
  assert.equal(hubProfile(" light "), "light");
  assert.throws(() => hubProfile("ligth"), /FEDERATION_HUB_PROFILE=ligth .*full, light/);
  const light = (mode?: string) =>
    isLightHub({ FEDERATION_MODE: mode, FEDERATION_HUB_PROFILE: "light" });
  assert.deepEqual(
    [light("hub"), light("node"), light("standalone"), light()],
    [true, false, false, false],
  );
  assert.equal(isLightHub({ FEDERATION_MODE: "hub" }), false);
});

test("a light Hub answers no address that leads to a document", () => {
  for (const path of ["/", "/admin", "/account", "/access", "/_serverFn/abc", "/api/health"])
    assert.ok(lightPath(path), path);
  for (const path of ["/api/auth/sign-in/email", "/api/federation/v1/poll", "/api/account/data"])
    assert.ok(lightPath(path), path);
  for (const path of ["/api/files/uploads", "/api/v1/notes", "/api/mcp", "/api", "//api/files/x"])
    assert.ok(!lightPath(path), path);
  for (const path of ["/dav/x", "/wopi/files/1", "/p/token", "/f/token", "/a/token", "/shared/x"])
    assert.ok(!lightPath(path), path);
});

test("a light Hub answers the server functions of its list, and those exist", () => {
  const files = readdirSync("src/server").filter((name) => name.endsWith(".functions.ts"));
  const answered = files.filter((name) => lightFunction(`src/server/${name}`, "x"));
  assert.equal(answered.length, 10);
  for (const name of ["files", "vault", "share", "chat", "workspace", "transfer", "table"])
    assert.ok(!lightFunction(`src/server/${name}.functions.ts`, "x"), name);
  assert.ok(lightFunction("src\\server\\admin.functions.ts", "adminState"));
  assert.ok(!lightFunction("src/components/other.ts", "adminState"));
  const admin = readFileSync("src/server/admin.functions.ts", "utf8");
  for (const name of ["syncDocuments", "searchDocuments", "setSourceEnabled", "probeSources"]) {
    assert.ok(admin.includes(`export const ${name} =`), name);
    assert.ok(!lightFunction("src/server/admin.functions.ts", name), name);
  }
});
