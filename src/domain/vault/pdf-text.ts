/**
 * Plain text of one PDF.js page. Item strings are concatenated and a newline is added where the
 * extractor marks the end of a line, matching the text the viewer searches. The DOM text layer
 * omits those newlines, so a phrase that stays on one line still matches either source.
 */

export function pagePlainText(items: readonly unknown[]): string {
  let text = "";
  for (const item of items) {
    if (!item || typeof item !== "object" || !("str" in item)) continue;
    const piece = item as { str?: unknown; hasEOL?: unknown };
    if (typeof piece.str !== "string") continue;
    text += piece.str;
    if (piece.hasEOL) text += "\n";
  }
  return text;
}

/** UTF-16 offsets in the cleaned index body. Blank pages still count in the viewer. */
export type PageRange = { page: number; start: number; end: number; ocr?: boolean };

export function joinPages(pages: string[], ranges?: PageRange[], ocr = false) {
  if (!ranges) return pages.join("\n\n").trim();
  let body = "";
  for (const [i, value] of pages.entries()) {
    const text = (value ?? "").replaceAll(String.fromCharCode(0), "").trim();
    if (!text) continue;
    if (body) body += "\n\n";
    const start = body.length;
    body += text;
    ranges.push({ page: i + 1, start, end: body.length, ...(ocr ? { ocr: true } : {}) });
  }
  return body;
}
