/**
 * The text of an application: paragraphs, headings and lists of pieces with their format, as an
 * editor with buttons makes them. Agents write and read it with signs (# heading, **bold**), and
 * so was it kept before. Relative imports permit direct Node tests.
 */

import { parseMessage, type Node } from "../chat-format.ts";

export const TEXT_STYLES = ["p", "h1", "h2", "h3", "quote", "ul", "ol"] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];
export type TextAlign = "left" | "center" | "right";
export const TEXT_MARKS = ["bold", "italic", "underline", "strike"] as const;
export type TextMark = (typeof TEXT_MARKS)[number];
/** `color` is one of those of the charts, from 1 to 8. */
export type TextRun = { text: string; color?: number } & Partial<Record<TextMark, true>>;
export type TextBlock = { style: TextStyle; align?: "center" | "right"; runs: TextRun[] };

export const MAX_TEXT = 4000;
export const TEXT_COLORS = 8;
const MAX_BLOCKS = 200;
const MAX_RUNS = 400;

const sameLook = (a: TextRun, b: TextRun) =>
  a.color === b.color && TEXT_MARKS.every((mark) => a[mark] === b[mark]);

/** Pieces one after another that look the same are one. */
export function joined(runs: readonly TextRun[]): TextRun[] {
  const made: TextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = made.at(-1);
    if (last && sameLook(last, run)) last.text += run.text;
    else made.push({ ...run });
  }
  return made;
}

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];

export function cleanBlocks(value: unknown): TextBlock[] {
  let left = MAX_TEXT;
  return trimmed(
    list(value)
      .slice(0, MAX_BLOCKS)
      .map((raw): TextBlock => {
        const runs = list(raw.runs)
          .slice(0, MAX_RUNS)
          .map((piece): TextRun => {
            const text =
              typeof piece.text === "string"
                ? piece.text
                    .replaceAll("\u0000", "")
                    .replace(/[\r\n]+/g, " ")
                    .slice(0, left)
                : "";
            left -= text.length;
            const run: TextRun = { text };
            for (const mark of TEXT_MARKS) if (piece[mark] === true) run[mark] = true;
            const color = piece.color;
            if (Number.isInteger(color) && Number(color) >= 1 && Number(color) <= TEXT_COLORS)
              run.color = Number(color);
            return run;
          });
        return {
          style: TEXT_STYLES.includes(raw.style as TextStyle) ? (raw.style as TextStyle) : "p",
          ...(raw.align === "center" || raw.align === "right" ? { align: raw.align } : {}),
          runs: joined(runs),
        };
      }),
  );
}

/** Without the empty lines before and after it. */
function trimmed(blocks: TextBlock[]): TextBlock[] {
  const said = (block: TextBlock) => block.runs.some((run) => run.text.trim());
  const first = blocks.findIndex(said);
  let end = blocks.length;
  while (end > 0 && !said(blocks[end - 1]!)) end -= 1;
  return first < 0 ? [] : blocks.slice(first, end);
}

const lineOf = (block: TextBlock) => block.runs.map((run) => run.text).join("");

export const plainText = (blocks: readonly TextBlock[]): string => blocks.map(lineOf).join("\n");

// A sign after \ is only itself: it goes where no sign is looked for, and comes back.
const HIDDEN = 0xe000;
const hide = (text: string) =>
  text.replace(/\\([\\*_~`#>.-])/g, (_, sign: string) =>
    String.fromCharCode(HIDDEN + sign.charCodeAt(0)),
  );
const show = (text: string) =>
  text.replace(/[\ue000-\ue07f]/g, (sign) => String.fromCharCode(sign.charCodeAt(0) - HIDDEN));

function runsOf(nodes: readonly Node[], look: Omit<TextRun, "text">): TextRun[] {
  return nodes.flatMap((node): TextRun[] =>
    "inside" in node
      ? runsOf(node.inside, node.type === "quote" ? look : { ...look, [node.type]: true })
      : [{ ...look, text: show(node.text) }],
  );
}

const STARTS: readonly [RegExp, TextStyle][] = [
  [/^### +/, "h3"],
  [/^## +/, "h2"],
  [/^# +/, "h1"],
  [/^> ?/, "quote"],
  [/^[-*•] +/, "ul"],
  [/^\d{1,3}[.)] +/, "ol"],
];

/** Text with signs, as agents write it. */
export function blocksFromText(text: string): TextBlock[] {
  return cleanBlocks(
    text.split(/\r?\n/).map((line) => {
      const hidden = hide(line);
      const [sign, style] = STARTS.find(([start]) => start.test(hidden)) ?? [/^/, "p" as const];
      return { style, runs: runsOf(parseMessage(hidden.replace(sign, "")), {}) };
    }),
  );
}

const SIGNS: Record<TextMark, string> = {
  bold: "**",
  italic: "*",
  underline: "__",
  strike: "~~",
};
const PREFIX: Record<TextStyle, string> = {
  p: "",
  h1: "# ",
  h2: "## ",
  h3: "### ",
  quote: "> ",
  ul: "- ",
  ol: "",
};

/** The same with signs. Colors and alignment have none. */
export function textFromBlocks(blocks: readonly TextBlock[]): string {
  let number = 0;
  return blocks
    .map((block) => {
      number = block.style === "ol" ? number + 1 : 0;
      const marked = block.runs.some((run) => TEXT_MARKS.some((mark) => run[mark]));
      const plain = parseMessage(lineOf(block)).every(
        (node) => node.type === "text" || node.type === "link",
      );
      const line = block.runs
        .map((run) => {
          let text = run.text.replace(/\\(?=[\\*_~`#>.-])/g, "\\\\");
          if (marked || !plain) text = text.replace(/[*_~`]/g, "\\$&");
          const [, before = "", inside = "", after = ""] = /^(\s*)(.*?)(\s*)$/.exec(text) ?? [];
          if (!inside) return text;
          // The one that opens last closes first.
          const signs = TEXT_MARKS.filter((mark) => run[mark]).map((mark) => SIGNS[mark]);
          return before + signs.join("") + inside + signs.reverse().join("") + after;
        })
        .join("");
      const start = block.style === "ol" ? `${number}. ` : PREFIX[block.style];
      const same = !start && STARTS.some(([sign]) => sign.test(line));
      return start + (same ? line.replace(/^(\d*)(\W)/, "$1\\$2") : line);
    })
    .join("\n");
}
