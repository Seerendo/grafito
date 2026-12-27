import type { FieldValues, FormField } from "./fields.ts";

/**
 * How big a risk is, from its probability and its impact: the place of the option chosen in each
 * list, multiplied. It is an estimate for sorting and seeing, not a measure.
 */

export type Risk = { score: number; max: number; level: "low" | "medium" | "high" };

/** The place, from 1, of the option chosen in a list field; null without one. */
function rankOf(form: readonly FormField[], fields: FieldValues, id: string) {
  const field = form.find((item) => item.field.id === id)?.field;
  const choices = field?.type === "select" && !field.multiple ? (field.options.choices ?? []) : [];
  const value = Object.hasOwn(fields, id) ? fields[id] : null;
  const at = choices.findIndex((choice) => choice.id === value);
  return at < 0 ? null : { rank: at + 1, of: choices.length };
}

export function riskOf(form: readonly FormField[], fields: FieldValues): Risk | null {
  const probability = rankOf(form, fields, "probability");
  const impact = rankOf(form, fields, "impact");
  if (!probability || !impact) return null;
  const score = probability.rank * impact.rank;
  const max = probability.of * impact.of;
  // In thirds of the most it can be: on 3 × 3, up to 3 is low and from 6 it is high.
  const level = score * 3 <= max ? "low" : score * 3 >= max * 2 ? "high" : "medium";
  return { score, max, level };
}
