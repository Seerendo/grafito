import type { jsPDF } from "jspdf";
import bold from "pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf?url";
import regular from "pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf?url";
import { t } from "@/app/i18n";
import { blocksOf } from "@/domain/projects/paper";
import type { Paper } from "@/domain/projects/query";
import { drawGantt, type GanttOnPaper } from "./gantt-pdf";
import type { Grid, GridRow } from "./report";

/**
 * Reports on paper: a text stays text, a table has its head on every sheet and loses no column,
 * and a Gantt is drawn with lines, not with a picture of it. What it says comes ready, in the
 * order it goes; here it only finds its place.
 */

export type Drawn =
  | { kind: "cover"; lines: string[] }
  | { kind: "text"; text: string }
  | { kind: "facts"; pairs: [string, string][] }
  | {
      kind: "progress";
      percent: number | null;
      figure: string;
      lines: string[];
      states: { name: string; count: number }[];
    }
  | { kind: "gantt"; gantt: GanttOnPaper; lines: string[] }
  | { kind: "table"; grid: Grid }
  /** There is nothing of it, or it could not be read: said where it would go. */
  | { kind: "nothing"; text: string };
export type Piece = { id: string; title: string; fresh: boolean; landscape: boolean; body: Drawn };
/** Where each piece begins, from 1, and in how many sheets. */
export type OnPaper = { blob: Blob; at: Map<string, number>; pages: number };

const MARGIN = 36;
const [SIZE, LINE, PAD] = [8.5, 11, 4];
/** A column of text goes in several lines before it takes more than this. */
const [LEAST, TIGHT, WIDEST] = [38, 96, 190];
const [INK, MUTED] = ["#1f2937", "#5a5a5a"];

let fonts: Promise<[string, string]> | null = null;
async function fontOf(url: string): Promise<string> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error("no font");
  const bytes = new Uint8Array(await answer.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 32_768)
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(text);
}

/** A document that knows how far down its sheet it is. */
export class Sheets {
  y = MARGIN;
  readonly pdf: jsPDF;
  private readonly format: Paper["size"];
  constructor(pdf: jsPDF, format: Paper["size"]) {
    this.pdf = pdf;
    this.format = format;
  }
  get left() {
    return MARGIN;
  }
  /** Where a sheet begins. */
  get start() {
    return MARGIN;
  }
  get width() {
    return this.pdf.internal.pageSize.getWidth() - MARGIN * 2;
  }
  /** Where the last line may go: the number of the sheet is under it. */
  get bottom() {
    return this.pdf.internal.pageSize.getHeight() - MARGIN - 12;
  }
  get landscape() {
    return this.pdf.internal.pageSize.getWidth() > this.pdf.internal.pageSize.getHeight();
  }
  get page() {
    return this.pdf.getNumberOfPages();
  }
  /** Nothing is on this sheet yet. */
  get clean() {
    return this.y <= MARGIN;
  }
  next(landscape = this.landscape) {
    this.pdf.addPage(this.format, landscape ? "landscape" : "portrait");
    this.y = MARGIN;
  }
  /** Another sheet, if what comes does not fit in what is left of this one. */
  need(high: number): boolean {
    if (this.y + high <= this.bottom || this.clean) return false;
    this.next();
    return true;
  }
  font(size: number, strong = false, color = INK) {
    this.pdf
      .setFont("Liberation", strong ? "bold" : "normal")
      .setFontSize(size)
      .setTextColor(color);
  }
  /** A text in the lines it needs, going on in the next sheet. */
  lines(text: string, size: number, { strong = false, color = INK, space = 1.3 } = {}) {
    this.font(size, strong, color);
    for (const line of this.pdf.splitTextToSize(text, this.width) as string[]) {
      if (this.need(size * space)) this.font(size, strong, color);
      this.y += size * space;
      this.pdf.text(line, this.left, this.y - size * (space - 1));
    }
  }
}

async function begin(size: Paper["size"], landscape: boolean, title: string): Promise<Sheets> {
  fonts ??= Promise.all([fontOf(regular), fontOf(bold)]);
  // What failed is asked for again the next time.
  fonts.catch(() => (fonts = null));
  const [{ jsPDF }, [plain, strong]] = await Promise.all([import("jspdf"), fonts]);
  const pdf = new jsPDF({
    unit: "pt",
    format: size,
    orientation: landscape ? "landscape" : "portrait",
    compress: true,
  });
  pdf.addFileToVFS("plain.ttf", plain);
  pdf.addFont("plain.ttf", "Liberation", "normal");
  pdf.addFileToVFS("strong.ttf", strong);
  pdf.addFont("strong.ttf", "Liberation", "bold");
  pdf.setProperties({ title });
  return new Sheets(pdf, size);
}

/** The number of each sheet, and from the second one, of what report it is. */
function finish(sheets: Sheets, title: string): Blob {
  const { pdf } = sheets;
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    sheets.font(7.5, false, "#6e6e6e");
    const [right, y] = [
      pdf.internal.pageSize.getWidth() - MARGIN,
      pdf.internal.pageSize.getHeight() - MARGIN + 8,
    ];
    pdf.text(t("Página {0} de {1}", { 0: page, 1: pages }), right, y, { align: "right" });
    if (page > 1) pdf.text(cutTo(pdf, title, sheets.width - 90), MARGIN, y);
  }
  return pdf.output("blob");
}

/** In one line: what does not fit is not there, and it says so. */
export function cutTo(pdf: jsPDF, text: string, room: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (pdf.getTextWidth(one) <= room) return one;
  const chars = Array.from(one);
  let [low, high] = [0, chars.length];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (pdf.getTextWidth(`${chars.slice(0, middle).join("").trimEnd()}…`) <= room) low = middle;
    else high = middle - 1;
  }
  return `${chars.slice(0, low).join("").trimEnd()}…`;
}

const naturalsOf = (sheets: Sheets, grid: Grid) => {
  sheets.font(SIZE, true);
  const wide = (text: string | undefined) => sheets.pdf.getTextWidth(text ?? "");
  return grid.numbers.map((_, at) => {
    let most = LEAST;
    for (const row of grid.head) most = Math.max(most, wide(row[at]));
    for (const row of grid.rows) most = Math.max(most, wide(row.cells[at]?.text));
    return most;
  });
};
const widthsOf = (naturals: readonly number[], grid: Grid, most: number) =>
  naturals.map((one, at) => Math.min(one, grid.numbers[at] ? 90 : most) + PAD * 2);
const total = (widths: readonly number[]) => widths.reduce((sum, one) => sum + one, 0);

function table(sheets: Sheets, grid: Grid) {
  const { pdf } = sheets;
  const naturals = naturalsOf(sheets, grid);
  let widths = widthsOf(naturals, grid, WIDEST);
  if (total(widths) > sheets.width) widths = widthsOf(naturals, grid, TIGHT);
  blocksOf(widths, grid.labels, sheets.width).forEach((columns, block) => {
    if (block) sheets.next();
    const across = columns.reduce((sum, at) => sum + widths[at]!, 0);
    const indentOf = (at: number, depth: number) => (at === 0 && grid.labels === 1 ? depth * 8 : 0);
    const measured = (texts: readonly string[], strong: boolean, depth: number) => {
      sheets.font(SIZE, strong);
      const lines = columns.map(
        (at) =>
          pdf.splitTextToSize(
            texts[at] ?? "",
            widths[at]! - PAD * 2 - indentOf(at, depth) + 0.5,
          ) as string[],
      );
      return { lines, high: Math.max(1, ...lines.map((one) => one.length)) * LINE + PAD };
    };
    const headsHigh = grid.head.reduce((sum, row) => sum + measured(row, true, 0).high, 0);
    const draw = (texts: readonly string[], look: GridRow["kind"] | "head", depth = 0) => {
      const strong = look !== "data";
      const { lines, high } = measured(texts, strong, depth);
      if (look !== "head" && sheets.need(high)) heads();
      sheets.font(SIZE, strong);
      const { y } = sheets;
      const fill = { head: 225, total: 232, group: 243, data: 0 }[look];
      if (fill) pdf.setFillColor(fill, fill, fill).rect(MARGIN, y, across, high, "F");
      let x = MARGIN;
      columns.forEach((at, index) => {
        const right = grid.numbers[at];
        lines[index]!.forEach((line, row) =>
          pdf.text(
            line,
            right ? x + widths[at]! - PAD : x + PAD + indentOf(at, depth),
            y + LINE * (row + 1) - 2 + PAD / 2,
            right ? { align: "right" } : undefined,
          ),
        );
        x += widths[at]!;
      });
      sheets.y += high;
      pdf
        .setDrawColor(205)
        .setLineWidth(0.4)
        .line(MARGIN, sheets.y, MARGIN + across, sheets.y);
    };
    const heads = () => {
      for (const row of grid.head) draw(row, "head");
    };
    // The head is never left alone at the foot of a sheet.
    sheets.need(headsHigh + LINE + PAD);
    heads();
    for (const row of grid.rows)
      draw(
        row.cells.map((cell) => cell.text),
        row.kind,
        row.depth,
      );
  });
}

function facts(sheets: Sheets, pairs: readonly [string, string][]) {
  const { pdf } = sheets;
  sheets.font(9, true);
  const label = Math.min(160, Math.max(...pairs.map(([name]) => pdf.getTextWidth(name))) + 14);
  for (const [name, text] of pairs) {
    sheets.font(9);
    const lines = pdf.splitTextToSize(text, sheets.width - label) as string[];
    lines.forEach((line, at) => {
      sheets.need(13);
      sheets.y += 13;
      if (!at) {
        sheets.font(9, true, MUTED);
        pdf.text(cutTo(pdf, name, label - 6), sheets.left, sheets.y - 3);
      }
      sheets.font(9);
      pdf.text(line, sheets.left + label, sheets.y - 3);
    });
    sheets.y += 2;
  }
}

function progress(sheets: Sheets, body: Extract<Drawn, { kind: "progress" }>) {
  const { pdf } = sheets;
  sheets.need(60);
  sheets.font(20, true);
  sheets.y += 20;
  pdf.text(body.figure, sheets.left, sheets.y);
  sheets.y += 8;
  if (body.percent !== null) {
    const full = Math.min(sheets.width, 340);
    pdf.setFillColor("#e5e7eb").roundedRect(sheets.left, sheets.y, full, 7, 3, 3, "F");
    const part = (full * Math.max(0, Math.min(100, body.percent))) / 100;
    if (part > 0)
      pdf
        .setFillColor("#2563eb")
        .roundedRect(sheets.left, sheets.y, Math.max(6, part), 7, 3, 3, "F");
    sheets.y += 12;
  }
  for (const line of body.lines) sheets.lines(line, 9, { color: MUTED });
  if (!body.states.length) return;
  sheets.y += 8;
  sheets.font(9);
  const label = Math.min(
    150,
    Math.max(...body.states.map((one) => pdf.getTextWidth(one.name))) + 10,
  );
  const most = Math.max(1, ...body.states.map((one) => one.count));
  const room = Math.min(sheets.width - label - 40, 300);
  for (const { name, count } of body.states) {
    sheets.need(16);
    sheets.font(9);
    pdf.text(cutTo(pdf, name, label - 8), sheets.left, sheets.y + 10);
    const wide = (room * count) / most;
    if (wide > 0) pdf.setFillColor("#2563eb").rect(sheets.left + label, sheets.y + 3, wide, 9, "F");
    pdf.text(String(count), sheets.left + label + wide + 5, sheets.y + 10);
    sheets.y += 16;
  }
}

function draw(sheets: Sheets, title: string, { body }: Piece) {
  if (body.kind === "text") return sheets.lines(body.text, 10, { space: 1.45 });
  if (body.kind === "facts") return facts(sheets, body.pairs);
  if (body.kind === "progress") return progress(sheets, body);
  if (body.kind === "nothing") return sheets.lines(body.text, 9, { color: MUTED });
  if (body.kind === "cover") {
    sheets.lines(title, 20, { strong: true });
    sheets.y += 2;
    for (const line of body.lines) sheets.lines(line, 9, { color: MUTED });
    return;
  }
  if (body.kind === "gantt") {
    for (const line of body.lines) sheets.lines(line, 8, { color: MUTED });
    return drawGantt(sheets, body.gantt);
  }
  for (const line of body.grid.about) sheets.lines(line, 8, { color: MUTED });
  sheets.y += 4;
  table(sheets, body.grid);
}

/** All of a report, piece after piece. */
export async function paperPdf(
  title: string,
  size: Paper["size"],
  pieces: readonly Piece[],
): Promise<OnPaper> {
  const sheets = await begin(size, pieces[0]?.landscape ?? false, title);
  const at = new Map<string, number>();
  for (const piece of pieces) {
    if (!sheets.clean) {
      if (piece.fresh || piece.landscape !== sheets.landscape) sheets.next(piece.landscape);
      else sheets.y += 16;
    }
    const { kind } = piece.body;
    const heading = kind === "cover" ? "" : piece.title;
    // A heading goes with something under it.
    sheets.need({ gantt: 110, table: 90, progress: 90 }[kind as "gantt"] ?? 40);
    at.set(piece.id, sheets.page);
    if (heading) {
      sheets.lines(heading, 13, { strong: true });
      sheets.y += 4;
    }
    draw(sheets, piece.title || title, piece);
  }
  const pages = sheets.page;
  return { blob: finish(sheets, title), at, pages };
}

/** A table alone, on the sheets that suit how wide it is. */
export async function reportPdf(grid: Grid): Promise<Blob> {
  const measure = await begin("a4", false, grid.title);
  const landscape = total(widthsOf(naturalsOf(measure, grid), grid, WIDEST)) > measure.width;
  const body: Drawn = { kind: "table", grid };
  const { blob } = await paperPdf(grid.title, "a4", [
    { id: "table", title: grid.title, fresh: false, landscape, body },
  ]);
  return blob;
}
