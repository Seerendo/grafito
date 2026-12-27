import assert from "node:assert/strict";
import { test } from "node:test";
import type { FormField } from "../../../src/domain/projects/fields.ts";
import { riskOf } from "../../../src/domain/projects/risk.ts";

const list = (id: string, names: string[], multiple = false): FormField => ({
  field: {
    id,
    name: id,
    type: "select",
    multiple,
    archived: false,
    options: { choices: names.map((name, at) => ({ id: String(at + 1), name })) },
  },
  section: "",
  position: 0,
  required: false,
  shownWhen: null,
});
const form = [
  list("probability", ["Baja", "Media", "Alta"]),
  list("impact", ["Bajo", "Medio", "Alto"]),
];

test("the place of each choice, multiplied, in thirds of the most", () => {
  assert.deepEqual(riskOf(form, { probability: "1", impact: "1" }), {
    score: 1,
    max: 9,
    level: "low",
  });
  assert.deepEqual(riskOf(form, { probability: "1", impact: "3" })?.level, "low");
  assert.deepEqual(riskOf(form, { probability: "2", impact: "2" })?.level, "medium");
  assert.deepEqual(riskOf(form, { probability: "2", impact: "3" }), {
    score: 6,
    max: 9,
    level: "high",
  });
  assert.deepEqual(riskOf(form, { probability: "3", impact: "3" })?.level, "high");
});

test("without both, or with something else in them, there is none", () => {
  assert.equal(riskOf(form, { probability: "2" }), null);
  assert.equal(riskOf(form, { probability: "2", impact: "9" }), null);
  assert.equal(riskOf([form[0]!], { probability: "2", impact: "2" }), null);
  const many = [form[0]!, list("impact", ["Bajo", "Alto"], true)];
  assert.equal(riskOf(many, { probability: "2", impact: ["1"] }), null);
});

test("lists of other lengths", () => {
  const five = [list("probability", ["1", "2", "3", "4", "5"]), list("impact", ["a", "b"])];
  assert.deepEqual(riskOf(five, { probability: "5", impact: "2" }), {
    score: 10,
    max: 10,
    level: "high",
  });
});
