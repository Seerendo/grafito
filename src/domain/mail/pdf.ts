import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { messageHeader, type ArchiveInput } from "./message.ts";

/**
 * An email as a PDF, for the vault: its header (subject, people, date, account, Message-ID,
 * attachments) and its text, on A4 pages numbered at the foot. Built with pdf-lib's standard
 * fonts, so it needs no browser or office server; characters those fonts cannot draw lose their
 * accent or become "?". The text is the message's own text part, or its HTML as text.
 */

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const WIDTH = PAGE.width - MARGIN * 2;
const BODY_SIZE = 10.5;
const BODY_LEADING = 14.5;
const HEAD_SIZE = 9.5;
const HEAD_LEADING = 13;
const LABEL_WIDTH = 78;

/** Text a standard font can draw: unknown characters lose their accent, else become "?". */
export function drawable(text: string, supported: Set<number>): string {
  let out = "";
  for (const char of text.normalize("NFC")) {
    const code = char.codePointAt(0)!;
    if (char === "\t") out += "    ";
    else if (code < 32 || (code >= 0x7f && code < 0xa0)) continue;
    else if (supported.has(code)) out += char;
    else {
      const plain = char.normalize("NFD").replace(/\p{M}/gu, "");
      out += [...plain].every((item) => supported.has(item.codePointAt(0)!)) && plain ? plain : "?";
    }
  }
  return out;
}

/** One paragraph broken into lines no wider than `width`; a word too long is cut. */
export function wrapText(
  text: string,
  measure: (value: string) => number,
  width: number,
): string[] {
  if (!text.trim()) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/(\s+)/)) {
    if (!word) continue;
    const next = line + word;
    if (measure(next.trimEnd()) <= width) {
      line = next;
      continue;
    }
    if (line.trim()) lines.push(line.trimEnd());
    line = /^\s+$/.test(word) ? "" : word;
    // A word wider than the line (a long link): cut it where it fits.
    while (measure(line) > width) {
      let cut = line.length - 1;
      while (cut > 1 && measure(line.slice(0, cut)) > width) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line.trim() || !lines.length) lines.push(line.trimEnd());
  return lines;
}

export async function messagePdf(input: ArchiveInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  const clean = (value: string) => drawable(value, supported);
  const subject = input.subject.trim() || "(sin asunto)";
  pdf.setTitle(clean(subject));
  pdf.setAuthor(clean(input.from.name || input.from.address));
  pdf.setSubject("Correo electrónico");
  pdf.setCreator("Grafito");
  pdf.setProducer("Grafito");
  pdf.setCreationDate(new Date(input.archivedAt));

  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;
  const room = (needed: number) => {
    if (y - needed >= MARGIN + 18) return;
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - MARGIN;
  };
  const write = (
    value: string,
    x: number,
    size: number,
    font: PDFFont,
    color = rgb(0.1, 0.1, 0.1),
  ) => page.drawText(value, { x, y, size, font, color });

  // The subject as the title.
  for (const line of wrapText(clean(subject), (v) => bold.widthOfTextAtSize(v, 15), WIDTH)) {
    room(20);
    y -= 15;
    write(line, MARGIN, 15, bold);
    y -= 5;
  }
  y -= 8;

  // The header: a label column and its value, wrapped.
  for (const [label, value] of messageHeader(input).slice(1)) {
    const lines = wrapText(
      clean(value),
      (v) => regular.widthOfTextAtSize(v, HEAD_SIZE),
      WIDTH - LABEL_WIDTH,
    );
    lines.forEach((line, index) => {
      room(HEAD_LEADING);
      y -= HEAD_LEADING;
      if (index === 0) write(clean(label), MARGIN, HEAD_SIZE, bold, rgb(0.35, 0.35, 0.35));
      write(line, MARGIN + LABEL_WIDTH, HEAD_SIZE, regular);
    });
  }
  y -= 10;
  room(12);
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE.width - MARGIN, y },
    thickness: 0.6,
    color: rgb(0.75, 0.75, 0.75),
  });
  y -= 8;

  // The text, paragraph by paragraph.
  const body = input.text.replace(/\r\n?/g, "\n").trim() || "(sin texto)";
  for (const paragraph of body.split("\n")) {
    for (const line of wrapText(
      clean(paragraph),
      (v) => regular.widthOfTextAtSize(v, BODY_SIZE),
      WIDTH,
    )) {
      room(BODY_LEADING);
      y -= BODY_LEADING;
      if (line) write(line, MARGIN, BODY_SIZE, regular);
    }
  }

  // Page numbers at the foot.
  const pages = pdf.getPages();
  pages.forEach((item, index) => {
    const label = `${index + 1} / ${pages.length}`;
    item.drawText(label, {
      x: PAGE.width - MARGIN - regular.widthOfTextAtSize(label, 8),
      y: MARGIN / 2,
      size: 8,
      font: regular,
      color: rgb(0.5, 0.5, 0.5),
    });
  });
  return pdf.save();
}
