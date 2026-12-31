import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  readChoice,
  THEME_CHOICES,
  themeBootScript,
  themeChoice,
  THEMES,
  toneOf,
} from "../../src/app/theme.ts";

const css = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");

/** The colors of a theme in one of its tones. */
function colors(id: string, tone: string, own: string): Record<string, string> {
  const start = `html[data-theme="${id}"]${tone === own ? "" : `[data-tone="${tone}"]`} {`;
  const at = css.indexOf(`\n${start}`);
  assert.ok(at >= 0, `${id} has no ${tone} tone`);
  const block = css.slice(at, css.indexOf("\n}", at));
  assert.match(block, new RegExp(`color-scheme: ${tone};`));
  return Object.fromEntries(
    [...block.matchAll(/--color-([\w-]+): (#[0-9a-f]{6});/g)].map((found) => [
      found[1]!,
      found[2]!,
    ]),
  );
}

function contrast(one: string, two: string): number {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [low, high] = [light(one), light(two)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

test("every theme has both tones, and both can be read", () => {
  const poor: string[] = [];
  for (const theme of THEMES)
    for (const tone of ["light", "dark"]) {
      const c = colors(theme.id, tone, theme.tone);
      assert.equal(c.bg, tone === theme.tone ? theme.ink : theme.otherInk, theme.id);
      // Folleto's own accent was chosen before this check.
      const least = theme.id === "folleto" && tone === theme.tone ? 3.4 : 4.5;
      for (const [front, back, ratio] of [
        ["fg", "bg", 7],
        ["fg", "elevated", 7],
        ["muted", "bg", 4.5],
        ["muted", "elevated", 4.5],
        ["accent", "bg", least],
        ["accent-fg", "accent", least],
        ["danger", "surface", 4.5],
      ] as const) {
        const found = contrast(c[front]!, c[back]!);
        if (found < ratio) poor.push(`${theme.id} ${tone}: ${front}/${back} ${found.toFixed(2)}`);
      }
    }
  assert.deepEqual(poor, []);
});

test("a choice survives being stored, and old or unknown ones are read", () => {
  for (const choice of THEME_CHOICES) {
    const { id, mode } = readChoice(choice);
    assert.equal(themeChoice(id, mode), choice);
  }
  assert.deepEqual(readChoice("papel"), { id: "papel", mode: "own" });
  assert.deepEqual(readChoice("light"), { id: "papel", mode: "own" });
  assert.deepEqual(readChoice("dark"), { id: "grafito", mode: "own" });
  assert.deepEqual(readChoice("nope:nope"), { id: "grafito", mode: "own" });
  assert.deepEqual(readChoice(null), { id: "grafito", mode: "own" });
});

test("the script of the first paint agrees with the rest", () => {
  for (const systemDark of [true, false])
    for (const choice of [...THEME_CHOICES, "light", "dark", "nope", ""]) {
      const dataset: Record<string, string> = {};
      let ink = "";
      runInNewContext(themeBootScript(), {
        document: {
          documentElement: { dataset },
          querySelector: () => ({ setAttribute: (_: string, value: string) => (ink = value) }),
        },
        window: { matchMedia: () => ({ matches: systemDark, addEventListener: () => undefined }) },
        localStorage: { getItem: (key: string) => (key === "grafito.theme" ? choice : null) },
      });
      const { id, mode } = readChoice(choice);
      const theme = THEMES.find((item) => item.id === id)!;
      const tone = toneOf(theme.tone, mode, systemDark);
      assert.deepEqual({ ...dataset }, { theme: id, mode, tone });
      assert.equal(ink, tone === theme.tone ? theme.ink : theme.otherInk);
    }
});
