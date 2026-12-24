import assert from "node:assert/strict";
import { test } from "node:test";
import { federationMode, InvalidFederationMode } from "../../../src/domain/federation/mode.ts";
import {
  canMove,
  connectivity,
  type Side,
  TRUST_STATES,
} from "../../../src/domain/federation/trust.ts";

test("without a value Grafito is standalone, and a mistake is never guessed", () => {
  for (const value of [undefined, "", "  ", "standalone"])
    assert.equal(federationMode(value), "standalone");
  assert.equal(federationMode(" hub "), "hub");
  assert.equal(federationMode("node"), "node");
  for (const value of ["HUB", "true", "1", "hub,node"])
    assert.throws(() => federationMode(value), InvalidFederationMode);
});

test("every pair of trust states, for each side", () => {
  const allowed: string[] = [];
  for (const from of TRUST_STATES)
    for (const to of TRUST_STATES)
      for (const by of ["hub", "node"] as Side[])
        if (canMove(from, to, by, by)) allowed.push(`${from}>${to} ${by}`);
  assert.deepEqual(allowed, [
    "pending>enrolling node",
    "pending>revoked hub",
    "enrolling>active hub",
    "enrolling>revoked hub",
    "enrolling>disconnected node",
    "active>suspended hub",
    "active>suspended node",
    "active>revoked hub",
    "active>disconnected node",
    "suspended>active hub",
    "suspended>active node",
    "suspended>revoked hub",
    "suspended>disconnected node",
  ]);
});

test("only whoever suspended the trust resumes it", () => {
  assert.equal(canMove("suspended", "active", "hub", "node"), false);
  assert.equal(canMove("suspended", "active", "node", "hub"), false);
  assert.equal(canMove("suspended", "active", "hub"), false);
  assert.equal(canMove("suspended", "revoked", "hub", "node"), true);
});

test("connectivity follows from the last contact", () => {
  const limits = { heartbeatSeconds: 60, offlineSeconds: 180 };
  const at = (seconds: number, failing = false) => connectivity(0, seconds * 1000, limits, failing);
  assert.equal(connectivity(null, 0, limits), "unknown");
  assert.equal(at(60), "online");
  assert.equal(at(60, true), "degraded");
  assert.equal(at(121), "degraded");
  assert.equal(at(180), "degraded");
  assert.equal(at(181, true), "offline");
});
