import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSurfaces, tokenRefusal, TOKEN_SURFACES } from "../../src/domain/token-scope.ts";

test("un valor dañado concede menos, nunca más", () => {
  assert.deepEqual(parseSurfaces("rest,mcp,webdav"), [...TOKEN_SURFACES]);
  assert.deepEqual(parseSurfaces(" mcp ,otro"), ["mcp"]);
  assert.deepEqual(parseSurfaces(""), []);
});

test("cada token sirve solo donde se le dio", () => {
  const token = { surfaces: parseSurfaces("webdav"), readOnly: false };
  assert.equal(tokenRefusal(token, "webdav", "PUT"), null);
  assert.ok(tokenRefusal(token, "rest", "GET"));
  assert.ok(tokenRefusal(token, "mcp", "POST"));
});

test("de solo lectura: lee y lista, pero no escribe", () => {
  const token = { surfaces: [...TOKEN_SURFACES], readOnly: true };
  for (const method of ["GET", "HEAD", "PROPFIND"])
    assert.equal(tokenRefusal(token, "webdav", method), null, method);
  for (const method of ["PUT", "DELETE", "MOVE", "LOCK", "MKCOL", "PROPPATCH"])
    assert.ok(tokenRefusal(token, "webdav", method), method);
  assert.ok(tokenRefusal(token, "rest", "POST"));
  // MCP leaves the writing tools out instead.
  assert.equal(tokenRefusal(token, "mcp", "POST"), null);
});
