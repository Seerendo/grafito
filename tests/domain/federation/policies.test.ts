import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_POLICY } from "../../../src/domain/classification.ts";
import {
  asksNoMore,
  type Facts,
  floorOf,
  holds,
  overall,
  readRule,
  RULE_NAMES,
  RULES,
  underFloor,
} from "../../../src/domain/federation/policies.ts";

const facts: Facts = {
  session: 28800,
  audit: 365,
  classes: DEFAULT_POLICY,
  antivirus: false,
  documents: { days: 30 },
  encryption: "off",
  backup: 30,
  version: "1.4.10",
  passwordMin: 8,
  withoutSecondFactor: 2,
};

test("only what cannot delete or lock anybody out can be applied", () => {
  assert.deepEqual(
    RULE_NAMES.filter((name) => RULES[name].apply),
    ["session.max", "audit.keep", "classes.forbid", "antivirus.on"],
  );
});

test("a value out of its limits, or a rule nobody knows, is not read", () => {
  assert.equal(readRule("session.max", 3600), 3600);
  assert.deepEqual(readRule("classes.forbid", ["public.mcp", "internal.index", "public.mcp"]), [
    "internal.index",
    "public.mcp",
  ]);
  for (const [name, value] of [
    ["session.max", 61],
    ["session.max", "3600"],
    ["audit.keep", 6],
    ["audit.keep", 3651],
    ["antivirus.on", false],
    ["classes.forbid", []],
    ["classes.forbid", ["public.everything"]],
    ["version.min", "1.2"],
    ["toString", 1],
    ["new.rule", 1],
  ] as const)
    assert.equal(readRule(name, value), null, `${name} ${String(value)}`);
});

test("of several policies the strictest counts, and it only takes away", () => {
  const floor = floorOf([
    { "session.max": 28800, "audit.keep": 90, "classes.forbid": ["internal.mcp"] },
    { "session.max": 3600, "audit.keep": 700, "classes.forbid": ["confidential.index"] },
    { "backups.every": 24 },
  ]);
  assert.deepEqual(floor, {
    session: 3600,
    audit: 700,
    forbid: ["confidential.index", "internal.mcp"],
  });
  const under = underFloor(DEFAULT_POLICY, floor);
  assert.equal(under.internal.mcp, false);
  assert.equal(under.confidential.index, false);
  assert.equal(under.public.mcp, DEFAULT_POLICY.public.mcp);
  const closed = underFloor(under, { forbid: ["public.mcp"] });
  assert.equal(closed.internal.mcp, false, "what was closed stays closed");
});

test("what each rule finds: it holds, it does not, nobody knows or nothing can do it", () => {
  const cases = [
    ["session.max", 28800, true],
    ["session.max", 3600, false],
    ["audit.keep", 365, true],
    ["audit.keep", 366, false],
    ["classes.forbid", ["public.mcp"], !DEFAULT_POLICY.public.mcp],
    ["antivirus.on", true, false],
    ["documents.keep", 30, true],
    ["documents.keep", 31, false],
    ["files.encrypted", true, false],
    ["backups.every", 24, false],
    ["backups.every", 48, true],
    ["version.min", "1.4.9", true],
    ["version.min", "1.5.0", false],
    ["password.min", 8, true],
    ["password.min", 12, "none"],
    ["secondfactor.all", true, false],
    ["tokens.max", 30, "none"],
  ] as const;
  for (const [name, value, expected] of cases)
    assert.equal(holds(name, value as never, facts), expected, `${name} ${String(value)}`);
  const blind = {
    ...facts,
    documents: null,
    encryption: null,
    backup: null,
    withoutSecondFactor: null,
  };
  for (const [name, value] of [
    ["documents.keep", 1],
    ["files.encrypted", true],
    ["backups.every", 24],
    ["secondfactor.all", true],
  ] as const)
    assert.equal(holds(name, value, blind), null, name);
  assert.equal(holds("documents.keep", 3000, { ...facts, documents: { days: null } }), true);
});

test("a new version that asks for no more does not need another yes", () => {
  assert.equal(asksNoMore("session.max", 28800, 3600), true);
  assert.equal(asksNoMore("session.max", 900, 3600), false);
  assert.equal(asksNoMore("audit.keep", 30, 60), true);
  assert.equal(asksNoMore("audit.keep", 90, 60), false);
  assert.equal(asksNoMore("classes.forbid", ["public.mcp"], ["internal.mcp", "public.mcp"]), true);
  assert.equal(asksNoMore("classes.forbid", ["public.index"], ["public.mcp"]), false);
});

test("one word for a policy", () => {
  assert.equal(overall([]), "unknown");
  assert.equal(overall(["compliant", "excepted"]), "compliant");
  assert.equal(overall(["compliant", "pending"]), "pending");
  assert.equal(overall(["compliant", "not_supported"]), "partially_compliant");
  assert.equal(overall(["non_compliant", "not_supported"]), "non_compliant");
  assert.equal(overall(["not_supported"]), "not_supported");
  assert.equal(overall(["unknown", "not_supported"]), "unknown");
});
