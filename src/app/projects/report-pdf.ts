import { t } from "@/app/i18n";
import bold from "pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf?url";
import regular from "pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf?url";
import { blocksOf } from "@/domain/projects/paper";
import type { Grid, GridRow } from "./report";

/** A report on paper: its text stays text, the head is on every page and no column is lost. */

const MARGIN = 36;
const [SIZE, LINE, PAD] = [8.5, 11, 4];
/** A column of text goes in several lines before it takes more than this. */
const [LEAST, TIGHT, WIDEST] = [38, 96, 190];

async function fontOf(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 32_768)
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(text);
}

export async function reportPdf(grid: Grid): Promise<Blob> {
  const [{ jsPDF }, plain, strong] = await Promise.all([
    import("jspdf"),
    fontOf(regular),
    fontOf(bold),
  ]);
  const measure = new jsPDF({ unit: "pt", format: "a4" });
  const dress = (pdf: InstanceType<typeof jsPDF>) => {
    pdf.addFileToVFS("plain.ttf", plain);
    pdf.addFont("plain.ttf", "Liberation", "normal");
    pdf.addFileToVFS("strong.ttf", strong);
    pdf.addFont("strong.ttf", "Liberation", "bold");
    pdf.setFont("Liberation", "normal");
    pdf.setFontSize(SIZE);
  };
  dress(measure);
  measure.setFont("Liberation", "bold");
  const naturals = grid.numbers.map((_, at) =>
    Math.max(
      LEAST,
      ...grid.head.map((row) => measure.getTextWidth(row[at] ?? "")),
      ...grid.rows.map((row) => measure.getTextWidth(row.cells[at]?.text ?? "")),
    ),
  );
  const wide = (most: number) =>
    naturals.map((one, at) => Math.min(one, grid.numbers[at] ? 90 : most) + PAD * 2);
  const total = (widths: number[]) => widths.reduce((sum, one) => sum + one, 0);
  const [short, long] = [595.28 - MARGIN * 2, 841.89 - MARGIN * 2];
  const landscape = total(wide(WIDEST)) > short;
  const room = landscape ? long : short;
  let widths = wide(WIDEST);
  if (total(widths) > room) widths = wide(TIGHT);
  // What is left over goes to the first column, which says what each row is.
  const pdf = new jsPDF({
    unit: "pt",
    format: "a4",
    orientation: landscape ? "landscape" : "portrait",
    compress: true,
  });
  dress(pdf);
  pdf.setProperties({ title: grid.title });
  const bottom = pdf.internal.pageSize.getHeight() - MARGIN - 12;
  let y = MARGIN + 10;
  pdf.setFont("Liberation", "bold").setFontSize(15);
  for (const line of pdf.splitTextToSize(grid.title, room) as string[]) {
    pdf.text(line, MARGIN, y);
    y += 18;
  }
  pdf.setFont("Liberation", "normal").setFontSize(SIZE).setTextColor("#5a5a5a");
  for (const line of grid.about.flatMap((one) => pdf.splitTextToSize(one, room) as string[])) {
    pdf.text(line, MARGIN, y);
    y += LINE;
  }
  y += 6;

  const blocks = blocksOf(widths, grid.labels, room);
  blocks.forEach((columns, block) => {
    if (block) {
      pdf.addPage();
      y = MARGIN + 6;
    }
    const across = columns.reduce((sum, at) => sum + widths[at]!, 0);
    const draw = (texts: readonly string[], look: GridRow["kind"] | "head", depth = 0) => {
      const isStrong = look !== "data";
      pdf.setFont("Liberation", isStrong ? "bold" : "normal").setFontSize(SIZE);
      const lines = columns.map((at) => {
        const indent = at === 0 && grid.labels === 1 ? depth * 8 : 0;
        return pdf.splitTextToSize(
          texts[at] ?? "",
          widths[at]! - PAD * 2 - indent + 0.5,
        ) as string[];
      });
      const high = Math.max(1, ...lines.map((one) => one.length)) * LINE + PAD;
      if (look !== "head" && y + high > bottom) {
        pdf.addPage();
        y = MARGIN + 6;
        heads();
        pdf.setFont("Liberation", isStrong ? "bold" : "normal").setFontSize(SIZE);
      }
      const fill = { head: 225, total: 232, group: 243, data: 0 }[look];
      if (fill) pdf.setFillColor(fill, fill, fill).rect(MARGIN, y, across, high, "F");
      pdf.setTextColor(20);
      let x = MARGIN;
      columns.forEach((at, index) => {
        const right = grid.numbers[at];
        const indent = at === 0 && grid.labels === 1 ? depth * 8 : 0;
        lines[index]!.forEach((line, row) =>
          pdf.text(
            line,
            right ? x + widths[at]! - PAD : x + PAD + indent,
            y + LINE * (row + 1) - 2 + PAD / 2,
            right ? { align: "right" } : undefined,
          ),
        );
        x += widths[at]!;
      });
      y += high;
      pdf
        .setDrawColor(205)
        .setLineWidth(0.4)
        .line(MARGIN, y, MARGIN + across, y);
    };
    const heads = () => {
      for (const row of grid.head) draw(row, "head");
    };
    heads();
    for (const row of grid.rows)
      draw(
        row.cells.map((cell) => cell.text),
        row.kind,
        row.depth,
      );
  });
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page).setFont("Liberation", "normal").setFontSize(7.5).setTextColor(110);
    pdf.text(
      t("Página {0} de {1}", { 0: page, 1: pages }),
      pdf.internal.pageSize.getWidth() - MARGIN,
      pdf.internal.pageSize.getHeight() - MARGIN + 8,
      { align: "right" },
    );
    if (page > 1) pdf.text(grid.title, MARGIN, pdf.internal.pageSize.getHeight() - MARGIN + 8);
  }
  return pdf.output("blob");
}
