import { storedZip } from "../vault/office-blank.ts";

/**
 * A list as an Excel workbook of one sheet. Every text goes as an inline string, which no
 * spreadsheet runs as a formula, so nothing needs the apostrophe a CSV puts in front. Numbers and
 * days go as such, so they can be added up and sorted. Relative imports permit Node tests.
 */

/** A day goes as `{ day: "2026-06-17" }`, so that a title that looks like one stays text. */
export type XlsxCell = string | number | { day: string } | null;

/** XML 1.0 has no place for most control characters, lone surrogates, U+FFFE or U+FFFF. */
const FORBIDDEN = /[^\t\n\r -퟿-�\u{10000}-\u{10ffff}]/gu;

const escape = (text: string) =>
  text
    .replace(FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Excel's own number of a day, in the 1900 system; null before 1 March 1900 or when it is none. */
function serialOf(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const serial = at / 86_400_000 + 25_569;
  return Number.isFinite(serial) && serial >= 61 ? serial : null;
}

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** What a row is, when it is not one of the data. */
export type XlsxRow = "title" | "head" | "group" | "total";
/** The place of each one in `cellXfs`, below. */
const STYLE: Record<XlsxRow, number> = { title: 2, head: 3, group: 4, total: 5 };

/** As wide as what is in it, in letters: the longest go in several lines. */
const [NARROWEST, WIDEST] = [8, 60];
function widthsOf(rows: readonly (readonly XlsxCell[])[], kinds: Kinds): number[] {
  const widths: number[] = [];
  for (const [index, row] of rows.entries()) {
    const kind = kinds.get(index);
    // What is said over the table goes over its columns.
    if (kind === "title") continue;
    for (const [column, value] of row.entries()) {
      const text = value === null ? "" : typeof value === "object" ? "00/00/0000" : String(value);
      const longest = Math.max(0, ...text.split("\n").map((line) => line.length));
      // A group is wider than its column only if there is nothing beside it.
      const wide = kind === "group" || kind === "total" ? Math.min(longest, 24) : longest;
      widths[column] = Math.max(widths[column] ?? NARROWEST, wide + (kind === "head" ? 4 : 2));
    }
  }
  return widths.map((width) => Math.min(width, WIDEST));
}
type Kinds = ReadonlyMap<number, XlsxRow>;

function cellXml(value: XlsxCell, ref: string, style: number): string {
  const look = style ? ` s="${style}"` : "";
  // A row of its own is coloured from side to side.
  if (value === null || value === "") return style ? `<c r="${ref}"${look}/>` : "";
  if (typeof value === "number")
    return Number.isFinite(value) ? `<c r="${ref}"${look}><v>${value}</v></c>` : "";
  if (typeof value === "object") {
    const serial = serialOf(value.day);
    if (serial !== null) return `<c r="${ref}" s="1"><v>${serial}</v></c>`;
    value = value.day;
  }
  return `<c r="${ref}"${look} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
}

/** Excel refuses a sheet name longer than 31 or with any of []:*?/\. */
const sheetName = (name: string) =>
  name
    .replace(FORBIDDEN, "")
    .replace(/[[\]:*?/\\]/g, " ")
    .trim()
    .slice(0, 31) || "Hoja 1";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const font = (more: string, size = 11) =>
  `<font>${more}<sz val="${size}"/><name val="Calibri"/></font>`;
const fill = (color: string) =>
  `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
const border = (lines: string) =>
  `<border><left/><right/>${lines.includes("<top") ? lines : `<top/>${lines || "<bottom/>"}`}<diagonal/></border>`;
const xf = ({ format = 0, font = 0, fill = 0, border = 0, wrap = false }) =>
  `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"${wrap ? ' wrapText="1"' : ""}/></xf>`;

export function toXlsx(
  rows: readonly (readonly XlsxCell[])[],
  name: string,
  /** Which rows are not data. With a heading, it stays in sight and the list can be filtered. */
  kinds: Kinds = new Map(),
): Uint8Array<ArrayBuffer> {
  const sheet = rows
    .map((row, index) => {
      const kind = kinds.get(index);
      const style = kind ? STYLE[kind] : 0;
      const cells = row.map((value, column) =>
        cellXml(value, `${columnName(column)}${index + 1}`, style),
      );
      return `<row r="${index + 1}">${cells.join("")}</row>`;
    })
    .join("");
  const widths = widthsOf(rows, kinds);
  const cols = widths
    .map((width, at) => `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`)
    .join("");
  const head = [...kinds].find(([, kind]) => kind === "head")?.[0];
  const pane =
    head === undefined
      ? ""
      : `<pane ySplit="${head + 1}" topLeftCell="A${head + 2}" activePane="bottomLeft" state="frozen"/>`;
  // With groups between the rows, a filter or a sort would take them apart.
  const mixed = [...kinds.values()].some((kind) => kind === "group" || kind === "total");
  const filter =
    head === undefined || mixed || !widths.length
      ? ""
      : `<autoFilter ref="A${head + 1}:${columnName(widths.length - 1)}${Math.max(rows.length, head + 1)}"/>`;
  const encoder = new TextEncoder();
  const parts: [string, string][] = [
    [
      "[Content_Types].xml",
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ],
    [
      "_rels/.rels",
      `${XML}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><bookViews><workbookView/></bookViews><sheets><sheet name="${escape(sheetName(name))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${XML}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      // Format 14 is a short day in the reader's own language. The order is that of `STYLE`.
      "xl/styles.xml",
      `${XML}<styleSheet xmlns="${MAIN}"><fonts count="3">${font("")}${font("<b/>")}${font("<b/>", 14)}</fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill("FFE2E8F0")}${fill("FFF1F5F9")}</fills><borders count="3">${border("")}${border('<bottom style="thin"><color auto="1"/></bottom>')}${border('<top style="thin"><color auto="1"/></top><bottom/>')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6">${xf({ wrap: true })}${xf({ format: 14 })}${xf({ font: 2 })}${xf({ font: 1, fill: 2, border: 1, wrap: true })}${xf({ font: 1, fill: 3 })}${xf({ font: 1, border: 2 })}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      // On paper, lying down and as wide as the page.
      `${XML}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${sheet}</sheetData>${filter}<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`,
    ],
  ];
  // storedZip writes into a buffer of its own, never a shared one, so a Blob can take it.
  return storedZip(
    parts.map(([path, text]) => [path, encoder.encode(text)] as const),
  ) as Uint8Array<ArrayBuffer>;
}
