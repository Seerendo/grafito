import { outline } from "./markdown.ts";
import type { Document } from "./types";

const WIKI = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g;

export function extractWikiLinks(content: string): string[] {
  const stripped = content.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of stripped.matchAll(WIKI)) {
    const title = match[1]?.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(title);
  }
  return out;
}

export function extractTags(content: string): string[] {
  // Not tags: code, link targets ([x](#section)), HTML (style="color:#e11d48") and URLs.
  const stripped = content
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/\]\([^)\n]*\)/g, "]")
    .replace(/<[^>\n]*>/g, " ");
  const tags: string[] = [];
  const seen = new Set<string>();
  // As the view draws them: a # at the start or after a space or an opening mark.
  const re = /(^|[\s([{"'])#([\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu;
  for (const match of stripped.matchAll(re)) {
    const tag = match[2];
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

/** Headings for the outline panels; ids are the anchors MarkdownView gives them (md-slug). */
export function extractHeadings(content: string): { level: number; text: string; id: string }[] {
  return outline(content).map((heading) => ({
    level: heading.level,
    text: heading.text,
    id: `md-${heading.slug}`,
  }));
}

/** A file of the vault by the name a note gives it: its title or its file name, any case. */
export function fileByName(documents: readonly Document[], name: string): Document | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const bare = key.replace(/\.[a-z0-9]{1,5}$/, "");
  return (
    documents.find(
      (document) =>
        document.kind === "file" &&
        (document.title.toLowerCase() === key ||
          document.file?.name.toLowerCase() === key ||
          document.title.toLowerCase() === bare),
    ) ?? null
  );
}

export function findByTitle(documents: Document[], title: string): Document | undefined {
  const key = title.trim().toLowerCase();
  return documents.find((document) => document.title.toLowerCase() === key);
}

export function replaceWikiTitle(content: string, from: string, to: string): string {
  if (from === to) return content;
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content.replace(
    new RegExp(`\\[\\[(\\s*)${esc}(\\s*(?:#[^\\]|]*)?(?:\\|[^\\]]*)?)\\]\\]`, "gi"),
    (_match, space: string, rest: string) => `[[${space}${to}${rest}]]`,
  );
}

export function unclosedWiki(
  text: string,
  cursor: number,
): { query: string; start: number } | null {
  const before = text.slice(0, cursor);
  const open = before.lastIndexOf("[[");
  if (open < 0) return null;
  const slice = before.slice(open + 2);
  if (slice.includes("]]") || slice.includes("\n") || slice.includes("|")) return null;
  return { query: slice, start: open };
}

export function wordCount(content: string): number {
  const text = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`[\]|]/g, " ")
    .trim();
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

export function readingLabel(words: number): string {
  if (words < 40) return "menos de 1 min";
  const minutes = Math.max(1, Math.round(words / 200));
  return minutes === 1 ? "1 min" : `${minutes} min`;
}

export function backlinkLine(content: string, title: string): string {
  const key = title.toLowerCase();
  const line = content
    .split("\n")
    .find((row) => extractWikiLinks(row).some((item) => item.toLowerCase() === key));
  return (line ?? "").replace(/^>\s?/, "").trim();
}
