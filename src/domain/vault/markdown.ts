/**
 * Grafito's Markdown: CommonMark and GitHub Flavored Markdown (tables, task lists,
 * strikethrough, autolinks, `_` and `*` emphasis, nested lists, every heading level, raw HTML)
 * plus what documentation needs:
 *
 * - [[wiki links]] and ![[embedded images]], #tags, ==highlight==
 * - callouts: > [!note] Title (GitHub and Obsidian kinds; `-` or `+` after it folds)
 * - captions: `: text` on its own line above or below an image (or after a table); an image's
 *   title ("…") is its caption too
 * - a table of contents where `[TOC]` or `[[_TOC_]]` stands alone on a line
 * - footnotes ([^1] and `[^1]: text`) and abbreviations (`*[HTML]: HyperText Markup Language`)
 * - front matter (--- key: value ---) shown as properties
 * - Mermaid fences, returned apart so the view draws them
 *
 * The HTML is not sanitized here: the view passes it through DOMPurify. Relative imports allow
 * direct Node tests.
 */

import { Marked, type Token, type Tokens } from "marked";

export type Heading = { level: number; text: string; slug: string };

export type RenderOptions = {
  /** The note's title: a first-level heading equal to it is not repeated. */
  title?: string;
  /** Whether a [[wiki link]] target exists (missing ones look different). */
  noteExists?: (title: string) => boolean;
  /** Images from other sites (off in shared views: they would tell those sites who reads). */
  externalImages?: boolean;
  /** Draw ```mermaid fences as diagrams (placeholders); otherwise they show as code. */
  mermaid?: boolean;
  /** The reader's language for Grafito's own words (callout titles, "Índice"): the view's t. */
  label?: (text: string) => string;
};

export type Rendered = {
  html: string;
  headings: Heading[];
  /** Sources of the Mermaid diagrams, in the order of their placeholders (data-mermaid="i"). */
  mermaid: string[];
  /** Source line (0-based) of each task checkbox, in the order of data-task="i". */
  tasks: number[];
};

const TOC_LINE = /^[ \t]{0,3}(?:\[TOC\]|\[\[_TOC_\]\]|\{\{toc\}\})[ \t]*$/i;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Plain text of inline Markdown, for heading anchors and the outline. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/(\*\*|__|\*|_|~~|==|`+)/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1")
    .trim();
}

/** A heading's anchor, like GitHub's: lowercase, words joined by hyphens, accents kept. */
export function slugify(text: string): string {
  return (
    plainText(text)
      .toLowerCase()
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s+/g, "-") || "seccion"
  );
}

/** Code fences and their contents, so line scans skip them. */
function outsideFences(lines: string[]): boolean[] {
  const outside: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const opener = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      outside.push(false);
      if (opener && opener[1]!.startsWith(fence) && /^\s*(`{3,}|~{3,})\s*$/.test(line))
        fence = null;
      continue;
    }
    if (opener) {
      fence = opener[1]!;
      outside.push(false);
      continue;
    }
    outside.push(true);
  }
  return outside;
}

/** Front matter at the very top: its lines and where the body starts. */
function frontMatter(source: string): { pairs: [string, string][]; body: string; offset: number } {
  const lines = source.split("\n");
  if (lines[0]?.trim() !== "---") return { pairs: [], body: source, offset: 0 };
  const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
  if (end < 0) return { pairs: [], body: source, offset: 0 };
  const pairs = lines
    .slice(1, end)
    .map((line): [string, string] | null => {
      const split = line.indexOf(":");
      if (split < 1) return null;
      return [line.slice(0, split).trim(), line.slice(split + 1).trim()];
    })
    .filter((pair): pair is [string, string] => Boolean(pair?.[0]));
  // Blank lines keep every later line number the same as in the source.
  return {
    pairs,
    body: `${"\n".repeat(end + 1)}${lines.slice(end + 1).join("\n")}`,
    offset: end + 1,
  };
}

/** Unique anchors in document order, as GitHub makes them (a repeated title gets -1, -2…). */
function anchors(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = slugify(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}-${count}` : base;
  };
}

/** Headings among parsed tokens, in order (also inside quotes and lists). */
function headingsOf(tokens: readonly Token[]): Heading[] {
  const anchor = anchors();
  const out: Heading[] = [];
  const walk = (list: readonly Token[]) => {
    for (const token of list) {
      if (token.type === "heading") {
        const heading = token as Tokens.Heading;
        out.push({
          level: heading.depth,
          text: plainText(heading.text),
          slug: anchor(heading.text),
        });
      }
      const children = (token as { tokens?: Token[] }).tokens;
      if (children && token.type !== "heading" && token.type !== "paragraph") walk(children);
      if (token.type === "list") for (const item of (token as Tokens.List).items) walk(item.tokens);
    }
  };
  walk(tokens);
  return out;
}

/** Headings of a note with their anchors: its table of contents (also for agents). */
export function outline(source: string): Heading[] {
  const { body } = frontMatter(source.replace(/\r\n?/g, "\n"));
  return headingsOf(new Marked({ gfm: true }).lexer(body));
}

export type Section = Heading & {
  /** Where the heading line starts in the note's text (line breaks as \n). */
  offset: number;
  /** Where its body starts: the line after the heading. */
  bodyOffset: number;
  /** Where the section ends: the next heading of the same or a higher level, or the end. */
  end: number;
};

/**
 * The note's sections: each heading outside quotes and lists with the span of text it governs,
 * so an agent can read or replace one part of a long document.
 */
export function sections(source: string): Section[] {
  const normalized = source.replace(/\r\n?/g, "\n");
  const { body, offset: matterLines } = frontMatter(normalized);
  // The body stands blank lines in for the front matter; offsets are counted in the note.
  const shift = matterLines
    ? normalized.split("\n").slice(0, matterLines).join("\n").length + 1 - matterLines
    : 0;
  const anchor = anchors();
  const found: Omit<Section, "end">[] = [];
  let at = 0;
  for (const token of new Marked({ gfm: true }).lexer(body)) {
    // Nested headings still take their anchor, so the numbering matches the view.
    for (const nested of headingsOf([token])) {
      const slug = anchor(nested.text);
      if (token.type !== "heading") continue;
      const heading = token as Tokens.Heading;
      const lead = token.raw.length - token.raw.trimStart().length;
      const start = at + lead;
      // The heading's own line (two for a setext heading), then its body.
      const own = heading.raw.trim().length;
      found.push({
        level: heading.depth,
        text: nested.text,
        slug,
        offset: start + shift,
        bodyOffset: Math.min(start + own + 1, at + token.raw.length) + shift,
      });
    }
    at += token.raw.length;
  }
  const total = normalized.length;
  return found.map((section, index) => {
    const next = found.slice(index + 1).find((later) => later.level <= section.level);
    return { ...section, end: next ? next.offset : total };
  });
}

/** A section by its anchor or its title (any case), or null. */
export function findSection(source: string, wanted: string): Section | null {
  const key = wanted
    .trim()
    .replace(/^#+\s*/, "")
    .toLowerCase();
  if (!key) return null;
  const list = sections(source);
  return (
    list.find((section) => section.slug === key) ??
    list.find((section) => section.text.toLowerCase() === key) ??
    list.find((section) => section.slug === slugify(key)) ??
    null
  );
}

/** Table of contents as nested lists of anchor links. */
function tocHtml(
  headings: Heading[],
  hiddenTitle: string | null,
  label: (text: string) => string,
): string {
  const shown = headings.filter((heading) => heading.slug !== hiddenTitle);
  if (!shown.length) return "";
  const top = Math.min(...shown.map((heading) => heading.level));
  const title = escapeHtml(label("Índice"));
  let html = `<nav class="md-toc" aria-label="${title}"><p class="md-toc-title">${title}</p><ol>`;
  let depth = 0;
  let open = false;
  for (const heading of shown) {
    const level = heading.level - top;
    if (level > depth) {
      for (; depth < level; depth += 1) html += "<ol>";
    } else {
      if (open) html += "</li>";
      for (; depth > level; depth -= 1) html += "</ol></li>";
    }
    html += `<li><a href="#${escapeHtml(heading.slug)}" data-goto="${escapeHtml(heading.slug)}">${escapeHtml(heading.text)}</a>`;
    open = true;
  }
  if (open) html += "</li>";
  for (; depth > 0; depth -= 1) html += "</ol></li>";
  return `${html}</ol></nav>`;
}

const CALLOUT_ICONS: Record<string, string> = {
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  tip: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  warning:
    '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
  danger: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
  success: '<path d="M20 6 9 17l-5-5"/>',
  question:
    '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  quote:
    '<path d="M3 21c3 0 7-1 7-8V5c0-1.2-.8-2-2-2H4c-1.2 0-2 .8-2 2v6c0 1.2.8 2 2 2h3c0 3-1 5-4 5M14 21c3 0 7-1 7-8V5c0-1.2-.8-2-2-2h-4c-1.2 0-2 .8-2 2v6c0 1.2.8 2 2 2h3c0 3-1 5-4 5"/>',
  note: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
};

/** Callout kinds (GitHub alerts and Obsidian) to the five looks Grafito draws. */
const CALLOUT_KIND: Record<string, string> = {
  note: "note",
  info: "info",
  todo: "info",
  abstract: "info",
  summary: "info",
  tldr: "info",
  example: "info",
  tip: "tip",
  hint: "tip",
  idea: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  danger: "danger",
  error: "danger",
  failure: "danger",
  fail: "danger",
  bug: "danger",
  quote: "quote",
  cite: "quote",
};

const CALLOUT_TITLE: Record<string, string> = {
  note: "Nota",
  info: "Información",
  todo: "Pendiente",
  abstract: "Resumen",
  summary: "Resumen",
  tldr: "Resumen",
  example: "Ejemplo",
  tip: "Consejo",
  hint: "Consejo",
  idea: "Idea",
  important: "Importante",
  success: "Hecho",
  check: "Hecho",
  done: "Hecho",
  question: "Pregunta",
  help: "Ayuda",
  faq: "Preguntas frecuentes",
  warning: "Advertencia",
  caution: "Precaución",
  attention: "Atención",
  danger: "Peligro",
  error: "Error",
  failure: "Fallo",
  fail: "Fallo",
  bug: "Error",
  quote: "Cita",
  cite: "Cita",
};

function icon(kind: string): string {
  return `<svg class="md-callout-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CALLOUT_ICONS[kind] ?? CALLOUT_ICONS.info}</svg>`;
}

/** A line that is only an image: Markdown, a wiki embed, or an <img> tag. */
const IMAGE_LINE =
  /^[ \t]*(?:!\[[^\]\n]*\]\((?:<[^>\n]*>|[^)\n]*)\)|!\[\[[^\]\n]+\]\]|<img\b[^>\n]*>)[ \t]*$/i;
const CAPTION_LINE = /^[ \t]*:[ \t]+\S/;

/** Wrap known abbreviations in <abbr>, in text only (not in tags, code or links' targets). */
function abbreviate(html: string, terms: Map<string, string>): string {
  if (!terms.size) return html;
  const names = [...terms.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}_])`,
    "gu",
  );
  let skip = 0;
  return html
    .split(/(<[^>]+>)/g)
    .map((part) => {
      if (part.startsWith("<")) {
        const tag = /^<(\/?)(code|pre|abbr|a|script|style|svg)\b/i.exec(part);
        if (tag) skip += tag[1] ? -1 : part.endsWith("/>") ? 0 : 1;
        return part;
      }
      if (skip > 0 || !part) return part;
      return part.replace(
        pattern,
        (term) => `<abbr title="${escapeHtml(terms.get(term) ?? "")}">${term}</abbr>`,
      );
    })
    .join("");
}

/** Whether a link target is another site (or mail), not a note or an anchor. */
function external(href: string): boolean {
  return /^(https?:|mailto:|tel:)/i.test(href);
}

function decode(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** A note named by a relative link: "Otra nota.md", "carpeta/Otra%20nota", "Nota.md#parte". */
function noteTarget(href: string): { name: string; anchor: string } | null {
  if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  const [path = "", anchor = ""] = decode(href).split("#");
  const name = (path.split("/").pop() ?? "").replace(/\.md$/i, "").trim();
  return name ? { name, anchor } : null;
}

export function renderMarkdown(source: string, options: RenderOptions = {}): Rendered {
  const normalized = source.replace(/\r\n?/g, "\n");
  const { pairs, body } = frontMatter(normalized);
  const lines = body.split("\n");
  const outside = outsideFences(lines);

  // Task checkboxes in source order (list markers followed by [ ] or [x], outside code).
  const tasks: number[] = [];
  lines.forEach((line, index) => {
    if (outside[index] && /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[[ xX]\](?:\s|$)/.test(line))
      tasks.push(index);
  });

  const titleKey = (options.title ?? "").trim().toLowerCase();
  const label = options.label ?? ((text: string) => text);

  const md = new Marked({ gfm: true, breaks: false });
  const inline = (text: string) => md.parseInline(text, { async: false }) as string;
  const mermaid: string[] = [];
  const abbreviations = new Map<string, string>();
  const footnotes = new Map<string, string>();
  const footnoteOrder: string[] = [];
  let taskIndex = 0;
  const headingAnchor = anchors();
  // Filled once the body is lexed, before it is rendered (the table of contents needs them).
  let headings: Heading[] = [];
  let hiddenTitle: string | null = null;

  md.use({
    extensions: [
      {
        name: "toc",
        level: "block",
        start: (src) => src.match(/^[ \t]{0,3}(?:\[TOC\]|\[\[_TOC_\]\]|\{\{toc\}\})/im)?.index,
        tokenizer(src) {
          const line = /^[^\n]*(?:\n|$)/.exec(src)?.[0] ?? "";
          if (TOC_LINE.test(line.replace(/\n$/, ""))) return { type: "toc", raw: line };
          return undefined;
        },
        renderer: () => tocHtml(headings, hiddenTitle, label),
      },
      {
        name: "abbreviation",
        level: "block",
        start: (src) => src.match(/^\*\[[^\]\n]+\]:/m)?.index,
        tokenizer(src) {
          const hit = /^\*\[([^\]\n]+)\]:[ \t]*([^\n]*)(?:\n|$)/.exec(src);
          if (!hit) return undefined;
          abbreviations.set(hit[1]!.trim(), hit[2]!.trim());
          return { type: "abbreviation", raw: hit[0] };
        },
        renderer: () => "",
      },
      {
        name: "footnoteDef",
        level: "block",
        start: (src) => src.match(/^\[\^[^\]\s]+\]:/m)?.index,
        tokenizer(src) {
          const hit = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?:[ \t]{2,}|\t)[^\n]*)*)(?:\n|$)/.exec(
            src,
          );
          if (!hit) return undefined;
          footnotes.set(hit[1]!, hit[2]!.replace(/\n[ \t]+/g, " ").trim());
          return { type: "footnoteDef", raw: hit[0] };
        },
        renderer: () => "",
      },
      {
        name: "footnoteRef",
        level: "inline",
        start: (src) => src.indexOf("[^"),
        tokenizer(src) {
          const hit = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
          if (!hit) return undefined;
          return { type: "footnoteRef", raw: hit[0], id: hit[1] };
        },
        renderer(token) {
          const id = String(token.id);
          if (!footnoteOrder.includes(id)) footnoteOrder.push(id);
          const number = footnoteOrder.indexOf(id) + 1;
          return `<sup class="md-fnref"><a href="#fn-${escapeHtml(id)}" data-goto="fn-${escapeHtml(id)}" id="md-fnref-${escapeHtml(id)}">${number}</a></sup>`;
        },
      },
      {
        name: "wiki",
        level: "inline",
        start: (src) => src.match(/!?\[\[/)?.index,
        tokenizer(src) {
          const hit = /^(!?)\[\[([^\]\n]+)\]\]/.exec(src);
          if (!hit) return undefined;
          return { type: "wiki", raw: hit[0], embed: hit[1] === "!", inner: hit[2] };
        },
        renderer(token) {
          const inner = String(token.inner);
          const pipe = inner.indexOf("|");
          const targetFull = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
          const label = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
          if (token.embed) {
            // ![[foto.png|Leyenda]]: a file of the vault, its caption after the bar.
            return `<img data-vault-src="${escapeHtml(targetFull)}" alt="${escapeHtml(label || targetFull)}"${label ? ` title="${escapeHtml(label)}"` : ""}>`;
          }
          const [target = "", anchor = ""] = targetFull.split("#");
          const name = target.trim();
          if (!name && anchor)
            return `<a href="#${escapeHtml(slugify(anchor))}" data-goto="${escapeHtml(slugify(anchor))}">${escapeHtml(label || anchor)}</a>`;
          const exists = options.noteExists ? options.noteExists(name) : true;
          return `<a href="#" class="md-wiki${exists ? "" : " md-wiki-missing"}" data-wiki="${escapeHtml(name)}"${anchor ? ` data-wiki-anchor="${escapeHtml(slugify(anchor))}"` : ""}>${escapeHtml(label || name)}</a>`;
        },
      },
      {
        name: "highlight",
        level: "inline",
        start: (src) => src.indexOf("=="),
        tokenizer(src) {
          const hit = /^==(?=\S)([^\n]*?\S)==(?!=)/.exec(src);
          if (!hit) return undefined;
          return {
            type: "highlight",
            raw: hit[0],
            tokens: this.lexer.inlineTokens(hit[1]!),
          };
        },
        renderer(token) {
          return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
        },
      },
      {
        name: "tag",
        level: "inline",
        // Only a # at the start or after a space or an opening mark begins a tag.
        start(src) {
          const hit = /(^|[\s([{"'])#[\p{L}\p{N}_]/u.exec(src);
          return hit ? hit.index + hit[1]!.length : undefined;
        },
        tokenizer(src) {
          const hit = /^#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/u.exec(src);
          if (!hit) return undefined;
          return { type: "tag", raw: hit[0], name: hit[1] };
        },
        renderer(token) {
          const name = escapeHtml(String(token.name));
          return `<a href="#" class="md-tag" data-tag="${name}">#${name}</a>`;
        },
      },
    ],
    renderer: {
      heading({ tokens, depth, text }) {
        const slug = headingAnchor(text);
        const level = Math.min(depth + 1, 6);
        const hidden = slug === hiddenTitle;
        // The title already shows above the note: only its anchor stays.
        if (hidden) return `<span id="md-${escapeHtml(slug)}" class="md-anchor"></span>\n`;
        return `<h${level} id="md-${escapeHtml(slug)}" class="md-h${depth}">${this.parser.parseInline(tokens)}</h${level}>\n`;
      },
      code({ text, lang }) {
        const info = (lang ?? "").trim();
        const language = info.split(/\s+/)[0] ?? "";
        if (language.toLowerCase() === "mermaid" && options.mermaid) {
          mermaid.push(text);
          return `<div class="md-mermaid" data-mermaid="${mermaid.length - 1}"></div>\n`;
        }
        // ```ts title="archivo.ts"
        const title = /title=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(info);
        const label = title ? (title[1] ?? title[2] ?? title[3] ?? "") : language;
        return `<figure class="md-code">${label ? `<figcaption>${escapeHtml(label)}</figcaption>` : ""}<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ""}>${escapeHtml(text)}</code></pre></figure>\n`;
      },
      blockquote({ tokens }) {
        const head = tokens[0];
        const call =
          head?.type === "paragraph"
            ? /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)(?:\n|$)/.exec((head as Tokens.Paragraph).text)
            : null;
        if (!call) return `<blockquote>${this.parser.parse(tokens)}</blockquote>\n`;
        const raw = call[1]!.toLowerCase();
        const kind = CALLOUT_KIND[raw] ?? "note";
        const title = call[3]!.trim()
          ? inline(call[3]!.trim())
          : escapeHtml(label(CALLOUT_TITLE[raw] ?? raw));
        const restText = (head as Tokens.Paragraph).text.slice(call[0].length);
        const rest = [
          ...(restText.trim() ? md.lexer(restText) : []),
          ...tokens.slice(1),
        ] as typeof tokens;
        const content = rest.length
          ? `<div class="md-callout-body">${this.parser.parse(rest)}</div>`
          : "";
        const titleHtml = `${icon(kind)}<span>${title}</span>`;
        if (call[2])
          return `<details class="md-callout md-callout-${kind}"${call[2] === "+" ? " open" : ""}><summary class="md-callout-title">${titleHtml}</summary>${content}</details>\n`;
        return `<aside class="md-callout md-callout-${kind}"><div class="md-callout-title">${titleHtml}</div>${content}</aside>\n`;
      },
      paragraph({ tokens, raw }) {
        const parts = raw.replace(/\n+$/, "").split("\n");
        const images = parts.filter((line) => IMAGE_LINE.test(line));
        // Images alone on their lines, with `: caption` lines above or below: a figure.
        if (
          images.length &&
          parts.every((line) => IMAGE_LINE.test(line) || CAPTION_LINE.test(line))
        ) {
          const firstImage = parts.findIndex((line) => IMAGE_LINE.test(line));
          const lastImage =
            parts.length - 1 - [...parts].reverse().findIndex((line) => IMAGE_LINE.test(line));
          const caption = (list: string[]) =>
            list.map((line) => inline(line.replace(/^[ \t]*:[ \t]+/, ""))).join("<br>");
          const above = parts.slice(0, firstImage).filter((line) => CAPTION_LINE.test(line));
          const below = parts.slice(lastImage + 1).filter((line) => CAPTION_LINE.test(line));
          const body = images.map((line) => inline(line.trim())).join("");
          // A single image with a title and no caption lines: the title is the caption.
          const titled =
            !above.length && !below.length && images.length === 1
              ? /^!\[[^\]]*\]\((?:<[^>]*>|[^)\s]*)\s+(?:"([^"]*)"|'([^']*)')\)$/.exec(
                  images[0]!.trim(),
                )
              : null;
          const titleCaption = titled ? escapeHtml(titled[1] ?? titled[2] ?? "") : "";
          return `<figure class="md-figure">${above.length ? `<figcaption class="md-caption-top">${caption(above)}</figcaption>` : ""}<div class="md-figure-images">${body}</div>${below.length ? `<figcaption>${caption(below)}</figcaption>` : titleCaption ? `<figcaption>${titleCaption}</figcaption>` : ""}</figure>\n`;
        }
        // `: text` alone: a caption (for a table or a diagram right above it).
        if (parts.every((line) => CAPTION_LINE.test(line)))
          return `<p class="md-caption">${parts.map((line) => inline(line.replace(/^[ \t]*:[ \t]+/, ""))).join("<br>")}</p>\n`;
        return `<p>${this.parser.parseInline(tokens)}</p>\n`;
      },
      image({ href, title, text }) {
        const alt = escapeHtml(text ?? "");
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        if (/^data:image\//i.test(href))
          return `<img src="${escapeHtml(href)}" alt="${alt}"${titleAttr}>`;
        if (/^https?:/i.test(href)) {
          if (options.externalImages === false)
            return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${alt || escapeHtml(href)}</a>`;
          return `<img src="${escapeHtml(href)}" alt="${alt}"${titleAttr} loading="lazy" referrerpolicy="no-referrer">`;
        }
        // A file of the vault, by its name.
        const name = (decode(href).split("/").pop() ?? "").trim();
        return `<img data-vault-src="${escapeHtml(name)}" alt="${alt}"${titleAttr}>`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        if (href.startsWith("#")) {
          const anchor = slugify(decode(href.slice(1)));
          return `<a href="#${escapeHtml(anchor)}" data-goto="${escapeHtml(anchor)}"${titleAttr}>${text}</a>`;
        }
        // A work package of Grafito itself (domain/projects/refs.ts), not a note.
        if (/^\/projects\?work=[\w-]+$/.test(href))
          return `<a href="${href}"${titleAttr} target="_blank" rel="noopener">${text}</a>`;
        const note = noteTarget(href);
        if (note) {
          const exists = options.noteExists ? options.noteExists(note.name) : true;
          return `<a href="#" class="md-wiki${exists ? "" : " md-wiki-missing"}" data-wiki="${escapeHtml(note.name)}"${note.anchor ? ` data-wiki-anchor="${escapeHtml(slugify(note.anchor))}"` : ""}${titleAttr}>${text}</a>`;
        }
        if (external(href))
          return `<a href="${escapeHtml(href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
        return text;
      },
      checkbox({ checked }) {
        const index = taskIndex++;
        return `<input type="checkbox" class="md-task" data-task="${index}"${checked ? " checked" : ""}> `;
      },
      table(token) {
        const align = (index: number) => {
          const value = token.align[index];
          return value ? ` style="text-align:${value}"` : "";
        };
        const head = token.header
          .map((cell, index) => `<th${align(index)}>${this.parser.parseInline(cell.tokens)}</th>`)
          .join("");
        const rows = token.rows
          .map(
            (row) =>
              `<tr>${row.map((cell, index) => `<td${align(index)}>${this.parser.parseInline(cell.tokens)}</td>`).join("")}</tr>`,
          )
          .join("");
        return `<div class="md-table"><table><thead><tr>${head}</tr></thead>${rows ? `<tbody>${rows}</tbody>` : ""}</table></div>\n`;
      },
    },
  });

  const tokens = md.lexer(body);
  headings = headingsOf(tokens);
  const first = headings[0];
  hiddenTitle =
    first && first.level === 1 && titleKey && first.text.toLowerCase() === titleKey
      ? first.slug
      : null;
  let html = md.parser(tokens);

  if (pairs.length)
    html =
      `<dl class="md-props">${pairs.map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>\n` +
      html;
  const used = footnoteOrder.filter((id) => footnotes.has(id));
  if (used.length)
    html += `<section class="md-footnotes"><ol>${used
      .map(
        (id) =>
          `<li id="md-fn-${escapeHtml(id)}">${inline(footnotes.get(id) ?? "")} <a href="#fnref-${escapeHtml(id)}" data-goto="fnref-${escapeHtml(id)}" aria-label="${escapeHtml(label("Volver"))}">↩</a></li>`,
      )
      .join("")}</ol></section>`;
  html = abbreviate(html, abbreviations);
  return { html, headings, mermaid, tasks };
}
