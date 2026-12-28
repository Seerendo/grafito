/** What the buttons of a comment write, in Markdown. */
export type Format = "bold" | "italic" | "strike" | "code" | "block" | "link" | FormatOfLines;
type FormatOfLines = "bullets" | "numbers" | "tasks" | "quote";

const AROUND: Partial<Record<Format, string>> = {
  bold: "**",
  italic: "*",
  strike: "~~",
  code: "`",
};
const LINES: Record<FormatOfLines, (at: number) => string> = {
  bullets: () => "- ",
  numbers: (at) => `${at + 1}. `,
  tasks: () => "- [ ] ",
  quote: () => "> ",
};
const isOfLines = (format: Format): format is FormatOfLines => format in LINES;

/**
 * What goes in place of the text from `from` to `to`, and what is selected after it: a format given
 * again is taken away.
 */
export function formatted(
  text: string,
  start: number,
  end: number,
  format: Format,
): { from: number; to: number; words: string; select: [number, number] } {
  const chosen = text.slice(start, end);
  const sign = AROUND[format];
  if (sign) {
    const size = sign.length;
    const before = text.slice(0, start);
    // One asterisk of two is bold, not italic.
    const single = sign === "*" && before.endsWith("**") && !before.endsWith("***");
    if (!single && before.endsWith(sign) && text.startsWith(sign, end))
      return {
        from: start - size,
        to: end + size,
        words: chosen,
        select: [start - size, end - size],
      };
    return {
      from: start,
      to: end,
      words: sign + chosen + sign,
      select: [start + size, end + size],
    };
  }
  if (format === "link") {
    const place = start + chosen.length + 3;
    return { from: start, to: end, words: `[${chosen}](https://)`, select: [place, place + 8] };
  }
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const next = text.indexOf("\n", end);
  const to = next < 0 ? text.length : next;
  const lines = text.slice(from, to).split("\n");
  if (isOfLines(format)) {
    const mark = LINES[format];
    const all = lines.every((line, at) => line.startsWith(mark(at)));
    const words = lines
      .map((line, at) => (all ? line.slice(mark(at).length) : mark(at) + line))
      .join("\n");
    const last = from + words.length;
    return { from, to, words, select: lines.length > 1 ? [from, last] : [last, last] };
  }
  const words = `\`\`\`\n${lines.join("\n")}\n\`\`\``;
  return { from, to, words, select: [from + 4, from + words.length - 4] };
}
