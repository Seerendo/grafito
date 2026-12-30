import { foldText } from "../search-text.ts";
import type { GraphKind } from "./types";
import type { TopicMatch } from "./topics";

export const categories = ["same", "version", "partial", "similar"] as const;
export type Category = (typeof categories)[number];
export type Finding = {
  kind: Category;
  // Fraction of the distinct five-word sequences of each text found in the other.
  from?: number;
  to?: number;
  common?: number;
  sample?: string;
  sampled?: boolean;
  declared?: boolean;
};
export type Alert = { source: string; target: string; kind: Category };
export type Inbox = { watches: string[]; alerts: Alert[]; pending: boolean; more: boolean };
export type DisplayEdge = { from: string; to: string; kind: GraphKind | Category };
export function inferred(kind: DisplayEdge["kind"]): kind is Category {
  return kind === "same" || kind === "version" || kind === "partial" || kind === "similar";
}

/** No byte comparisons here. A recurring header or a single common phrase is weak evidence. */
export function sequences(sections: string[], sampled = false) {
  const parts = sections.map((text) => text.replace(/\s+/gu, " ").trim());
  const grams = new Set<string>();
  for (const part of parts) {
    const words = foldText(part).match(/[\p{L}\p{N}]+/gu) ?? [];
    for (let i = 4; i < words.length; i++) grams.add(words.slice(i - 4, i + 1).join(" "));
  }
  return { parts, grams, sampled };
}
type TextSample = ReturnType<typeof sequences>;

export function compareText(a: TextSample, b: TextSample, declared = false): Finding | undefined {
  const sampled = a.sampled || b.sampled;
  if (!sampled && a.parts[0] && a.parts[0] === b.parts[0]) return { kind: "same", declared };
  if (Math.min(a.grams.size, b.grams.size) < 8) return;
  let common = 0;
  let first: string | undefined;
  for (const gram of b.grams)
    if (a.grams.has(gram)) {
      common++;
      first ??= gram;
    }
  if (common < 8) return;
  const left = common / a.grams.size;
  const right = common / b.grams.size;
  if (Math.max(left, right) < 0.2 && common < 30) return;
  // Report an actual contiguous excerpt, including the original spelling.
  let sample: string | undefined;
  for (const part of b.parts) {
    const tokens = [...part.matchAll(/[\p{L}\p{N}\p{M}]+/gu)];
    for (let i = 4; i < tokens.length; i++) {
      const text = part.slice(tokens[i - 4]!.index, tokens[i]!.index + tokens[i]![0].length);
      if (
        foldText(text)
          .match(/[\p{L}\p{N}]+/gu)
          ?.join(" ") === first
      ) {
        sample = text.slice(0, 120);
        break;
      }
    }
    if (sample) break;
  }
  const kind = !declared && !sampled && Math.min(left, right) >= 0.65 ? "version" : "partial";
  return {
    kind,
    common,
    from: Math.round(left * 100),
    to: Math.round(right * 100),
    sample,
    sampled,
    declared,
  };
}

/** Rendering only. Paths, orphan counts and graph writes use the original edge list. */
export function discoveryEdges(
  owned: Set<string>,
  source: string | null,
  matches: TopicMatch[],
  alerts: Alert[],
  visible: readonly Category[],
  explicit: DisplayEdge[],
) {
  const seen = new Set<string>();
  const key = (a: string, b: string) => JSON.stringify(a < b ? [a, b] : [b, a]);
  for (const e of explicit) seen.add(key(e.from, e.to));
  const result: DisplayEdge[] = [];
  function add(from: string, to: string, kind: Category) {
    if (from === to || !owned.has(from) || !owned.has(to) || !visible.includes(kind)) return;
    const token = key(from, to);
    if (seen.has(token)) return;
    seen.add(token);
    result.push({ from, to, kind });
  }
  if (source) for (const hit of matches) if (hit.finding) add(source, hit.id, hit.finding.kind);
  for (const a of alerts) add(a.source, a.target, a.kind);
  return result;
}
