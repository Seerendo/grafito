import { en } from "./i18n/en.ts";
import { enFederation } from "./i18n/en-federation.ts";
import { enMcp } from "./i18n/en-mcp.ts";
import { enCare } from "./i18n/en-care.ts";
import { enNursing } from "./i18n/en-nursing.ts";
import { enProjects } from "./i18n/en-projects.ts";
import { MARKDOWN_GUIDE, MARKDOWN_GUIDE_EN } from "./vault/markdown-guide.ts";

/**
 * Stateless interface translation uses Spanish source text as keys and falls back to it when
 * untranslated. Named placeholders also identify already-interpolated server messages through
 * patterns.
 */

export type Locale = "es" | "en";

export const LOCALES: { id: Locale; label: string }[] = [
  { id: "es", label: "Español" },
  { id: "en", label: "English" },
];

export function isLocale(value: unknown): value is Locale {
  return value === "es" || value === "en";
}

// The interface, what the MCP server tells agents, and the Markdown guide for agents.
const catalogs: Record<Exclude<Locale, "es">, Record<string, string>> = {
  en: {
    ...en,
    ...enMcp,
    ...enFederation,
    ...enProjects,
    ...enNursing,
    ...enCare,
    [MARKDOWN_GUIDE]: MARKDOWN_GUIDE_EN,
  },
};

// What is left of «{0} de {1}» without its values fits almost any sentence: it says nothing of
// which message it is, and would change the «de» of another.
const TOO_COMMON = /^(?:\s|de|del|el|la|por|en|con|a|y)*$/i;

type Pattern = { regex: RegExp; names: string[]; target: string };
const patterns = new Map<Locale, Pattern[]>();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compile(locale: Exclude<Locale, "es">): Pattern[] {
  const cached = patterns.get(locale);
  if (cached) return cached;
  const list: Pattern[] = [];
  for (const [source, target] of Object.entries(catalogs[locale])) {
    if (!/\{\w+\}/.test(source)) continue;
    const names: string[] = [];
    const parts = source.split(/(\{\w+\})/);
    if (TOO_COMMON.test(source.replace(/\{\w+\}/g, " "))) continue;
    const body = parts
      .map((part) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        if (!name) return escapeRegex(part);
        names.push(name);
        return "([\\s\\S]+?)";
      })
      .join("");
    list.push({ regex: new RegExp(`^${body}$`), names, target });
  }
  // Try more specific patterns with more literal text first.
  list.sort((a, b) => b.regex.source.length - a.regex.source.length);
  patterns.set(locale, list);
  return list;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

export function translate(
  locale: Locale,
  text: string,
  vars?: Record<string, string | number>,
): string {
  if (locale === "es" || !text) return vars ? fill(text, vars) : text;
  const catalog = catalogs[locale];
  const direct = catalog[text];
  if (direct !== undefined) return vars ? fill(direct, vars) : direct;
  if (!vars) {
    for (const pattern of compile(locale)) {
      const match = pattern.regex.exec(text);
      if (!match) continue;
      const found: Record<string, string> = {};
      pattern.names.forEach((name, index) => {
        found[name] = match[index + 1] ?? "";
      });
      return fill(pattern.target, found);
    }
  }
  return vars ? fill(text, vars) : text;
}

/** Intl locale for dates and numbers. */
export function intlLocale(locale: Locale): string {
  return locale === "en" ? "en" : "es";
}
