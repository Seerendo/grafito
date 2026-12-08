/**
 * Layout of a certificate signature's appearance: a square QR on the left and, beside it, the
 * label and the signer's name in capitals, wrapped over as many lines as it takes and sized so
 * that every word fits inside the rectangle. Nothing is cut off. Pure, so the font is measured
 * by the caller.
 */

export const SIGNATURE_LABEL = "Firmado electrónicamente por:";

/** Width of text at a font size, in points. */
export type Measure = (text: string, size: number) => number;

export type AppearanceLine = {
  text: string;
  bold: boolean;
  size: number;
  /** Left edge and baseline, bottom-left origin. */
  x: number;
  y: number;
};

export type AppearanceLayout = {
  qr: { x: number; y: number; size: number };
  lines: AppearanceLine[];
};

/** The label is a little smaller than the name, as on printed signatures. */
const LABEL_RATIO = 0.8;
const LEADING = 1.15;
/**
 * The stamp has a fixed size, like a printed signature stamp: about 4.5 x 1.6 cm. A larger
 * rectangle does not make it larger; a smaller one shrinks it to fit.
 */
const MAX_QR = 45;
const MAX_TEXT = 110;
const MAX_NAME = 7.5;
const MIN_NAME = 2.5;

/** The rectangle placed with one click, in points: room for the stamp and a margin. */
export const STAMP_BOX = { width: 170, height: 52 };

/** The click-placed rectangle as fractions of a page of the given size in points. */
export function stampBox(pageWidth: number, pageHeight: number): { w: number; h: number } {
  if (!(pageWidth > 0) || !(pageHeight > 0)) return { w: 0.3, h: 0.07 };
  return {
    w: Math.min(1, STAMP_BOX.width / pageWidth),
    h: Math.min(1, STAMP_BOX.height / pageHeight),
  };
}

/**
 * Split text into lines no wider than width. A word wider than a whole line is broken between
 * characters rather than left to overflow.
 */
export function wrapText(text: string, width: number, size: number, measure: Measure): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (word: string) => {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined, size) <= width) {
      line = joined;
      return;
    }
    if (line) lines.push(line);
    line = "";
    if (measure(word, size) <= width) {
      line = word;
      return;
    }
    let piece = "";
    for (const character of word) {
      if (piece && measure(piece + character, size) > width) {
        lines.push(piece);
        piece = "";
      }
      piece += character;
    }
    line = piece;
  };
  for (const word of text.split(/\s+/).filter(Boolean)) push(word);
  if (line) lines.push(line);
  return lines;
}

export function signatureLayout(
  width: number,
  height: number,
  name: string,
  measure: { regular: Measure; bold: Measure },
): AppearanceLayout {
  const pad = Math.max(1.5, Math.min(4, Math.min(width, height) * 0.06));
  const qrSize = Math.max(6, Math.min(height - pad * 2, width * 0.4, MAX_QR));
  const qr = { x: pad, y: (height - qrSize) / 2, size: qrSize };
  const textX = pad + qrSize + pad * 1.5;
  const textWidth = Math.max(4, Math.min(width - textX - pad, MAX_TEXT));
  // The text stays about as tall as the QR beside it.
  const textHeight = Math.max(4, Math.min(height - pad * 2, Math.max(qrSize, 24)));
  const shown = (name.trim() || "Firma").toLocaleUpperCase("es");

  let size = Math.min(MAX_NAME, textHeight / 2);
  let label: string[] = [];
  let names: string[] = [];
  for (; ; size -= 0.25) {
    const labelSize = size * LABEL_RATIO;
    label = wrapText(SIGNATURE_LABEL, textWidth, labelSize, measure.regular);
    names = wrapText(shown, textWidth, size, measure.bold);
    const tall = (label.length * labelSize + names.length * size) * LEADING;
    const wide = [
      ...label.map((line) => measure.regular(line, labelSize)),
      ...names.map((line) => measure.bold(line, size)),
    ].every((lineWidth) => lineWidth <= textWidth + 0.01);
    if ((tall <= textHeight && wide) || size - 0.25 < MIN_NAME) break;
  }

  const labelSize = size * LABEL_RATIO;
  const block = (label.length * labelSize + names.length * size) * LEADING;
  // Centre the block; each baseline sits a line's height below the one above.
  let top = height - Math.max(pad, (height - block) / 2);
  const lines: AppearanceLine[] = [];
  for (const text of label) {
    top -= labelSize * LEADING;
    lines.push({ text, bold: false, size: labelSize, x: textX, y: top + labelSize * 0.2 });
  }
  for (const text of names) {
    top -= size * LEADING;
    lines.push({ text, bold: true, size, x: textX, y: top + size * 0.2 });
  }
  return { qr, lines };
}
