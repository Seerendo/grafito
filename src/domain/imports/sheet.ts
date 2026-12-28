/**
 * Tables that someone uploaded, read without trusting them: XLSX (over an already opened ZIP) and
 * text separated by commas, semicolons or tabs. What passes a limit stops the reading and says
 * where, so nothing is cut without the person knowing. Only values come out: a formula gives the
 * value Excel kept for it, never its text. Relative imports permit Node tests.
 */

/** A cell as the file kept it. Days and times go as ISO text. */
export type SheetValue = string | number | boolean | null;

export type SheetLimits = { rows: number; columns: number; cell: number };
export const SHEET_LIMITS: SheetLimits = { rows: 50_000, columns: 200, cell: 50_000 };

/** A table refused, or read only up to where it says; the message is for the person. */
export class SheetError extends Error {}

/** The parts of an opened ZIP, as server/imports/zip.ts gives them. */
type Parts = { read: (name: string) => Uint8Array | null };

const count = (value: number) => value.toLocaleString("es");

// ── XML ──────────────────────────────────────────────────────────────────────

/** A part as text. A DOCTYPE could declare entities that multiply, so it is never parsed. */
function xmlOf(parts: Parts, name: string): string | null {
  const bytes = parts.read(name);
  if (!bytes) return null;
  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new SheetError("El XLSX está dañado.");
  }
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml))
    throw new SheetError("El XLSX trae una declaración DOCTYPE, que no se admite.");
  return xml;
}

/** The five entities of XML and character references; any other is left as written. */
function decode(text: string): string {
  return text.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (whole, name: string) => {
    const named: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
    if (named[name]) return named[name];
    const code =
      name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const attr = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return match ? decode(match[1] ?? match[2] ?? "") : undefined;
};

/** Every element of a name, with or without a namespace prefix: its attributes and its inside. */
function* elements(xml: string, name: string): Generator<{ tag: string; inner: string }> {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${name}(\\s[^>]*?)?(?:\\/>|>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${name}>)`,
    "g",
  );
  for (const match of xml.matchAll(pattern)) yield { tag: match[1] ?? "", inner: match[2] ?? "" };
}

/** The text of a string item: its runs together, without the phonetic guides of Japanese. */
const runsText = (inner: string): string =>
  [...elements(inner.replace(/<(?:[\w.-]+:)?rPh\b[\s\S]*?<\/(?:[\w.-]+:)?rPh>/g, ""), "t")]
    .map((one) => decode(one.inner))
    .join("");

// ── Dates ────────────────────────────────────────────────────────────────────

type Shown = "date" | "datetime" | "time";

/** Built-in number formats that show a day or a time (ECMA-376 §18.8.30, and CJK ones). */
function builtIn(id: number): Shown | null {
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || (id >= 34 && id <= 36)) return "date";
  if (id >= 50 && id <= 58) return "date";
  if (id === 22) return "datetime";
  if ((id >= 18 && id <= 21) || id === 32 || id === 33 || id === 45 || id === 47) return "time";
  return null;
}

/** What a written format shows. Quoted text, escapes and [brackets] say nothing; [h] is a span. */
function written(code: string): Shown | null {
  const bare = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
  const day = /[dy]/i.test(bare) || /mmm/i.test(bare);
  const time = /[hs]/i.test(bare);
  return day ? (time ? "datetime" : "date") : time ? "time" : null;
}

const DAY_MS = 86_400_000;

/** A serial number as ISO text, in the 1900 system (with its 29 February 1900) or the 1904 one. */
function fromSerial(serial: number, shown: Shown, in1904: boolean): SheetValue {
  if (serial < 0) return serial;
  let days = Math.floor(serial);
  let seconds = Math.round((serial - days) * 86_400);
  if (seconds === 86_400) [days, seconds] = [days + 1, 0];
  const clock = new Date(seconds * 1000).toISOString().slice(11, 19);
  if (shown === "time") return clock;
  // That day never existed: Excel copied it from Lotus 1-2-3. Its number stays as it is.
  if (!in1904 && days === 60) return serial;
  const base = in1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  const day = new Date(base + days * DAY_MS).toISOString().slice(0, 10);
  return shown === "date" ? day : `${day}T${clock}`;
}

// ── XLSX ─────────────────────────────────────────────────────────────────────

/** Column number, from 1, of a reference like BC12. */
function columnOf(ref: string): number | null {
  const letters = /^([A-Z]{1,3})\d*$/i.exec(ref)?.[1]?.toUpperCase();
  if (!letters) return null;
  let number = 0;
  for (const letter of letters) number = number * 26 + letter.charCodeAt(0) - 64;
  return number;
}

type ReadSheet = { sheets: string[]; name: string; rows: SheetValue[][] };

/** One sheet of a workbook, the first unless another is named. */
export function readXlsx(
  parts: Parts,
  ask: { sheet?: string; limits?: SheetLimits } = {},
): ReadSheet {
  const limits = ask.limits ?? SHEET_LIMITS;
  const workbook = xmlOf(parts, "xl/workbook.xml");
  if (!workbook) throw new SheetError("No es un XLSX: le falta el libro.");
  const props = [...elements(workbook, "workbookPr")][0]?.tag ?? "";
  const in1904 = ["1", "true"].includes(attr(props, "date1904") ?? "");

  const targets = new Map<string, string>();
  for (const { tag } of elements(
    xmlOf(parts, "xl/_rels/workbook.xml.rels") ?? "",
    "Relationship",
  )) {
    const target = attr(tag, "Target") ?? "";
    targets.set(attr(tag, "Id") ?? "", target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const sheets = [...elements(workbook, "sheet")].map(({ tag }, index) => ({
    name: attr(tag, "name") ?? String(index + 1),
    path: targets.get(attr(tag, "r:id") ?? "") ?? `xl/worksheets/sheet${index + 1}.xml`,
  }));
  const chosen = ask.sheet === undefined ? sheets[0] : sheets.find((one) => one.name === ask.sheet);
  if (!chosen)
    throw new SheetError(ask.sheet ? `No hay una hoja «${ask.sheet}».` : "El XLSX no tiene hojas.");
  const xml = xmlOf(parts, chosen.path);
  if (xml === null) throw new SheetError(`Falta la hoja «${chosen.name}» dentro del XLSX.`);

  const shared = [...elements(xmlOf(parts, "xl/sharedStrings.xml") ?? "", "si")].map((one) =>
    runsText(one.inner),
  );
  const styles = xmlOf(parts, "xl/styles.xml") ?? "";
  const formats = new Map<number, string>();
  for (const { tag } of elements(styles, "numFmt"))
    formats.set(Number(attr(tag, "numFmtId")), attr(tag, "formatCode") ?? "");
  const cellXfs = [...elements(styles, "cellXfs")][0]?.inner ?? "";
  const shownBy = [...elements(cellXfs, "xf")].map(({ tag }) => {
    const id = Number(attr(tag, "numFmtId") ?? 0);
    const code = formats.get(id);
    return code === undefined ? builtIn(id) : written(code);
  });

  const where = `«${chosen.name}»`;
  const rows: SheetValue[][] = [];
  let rowNumber = 0;
  for (const row of elements(xml, "row")) {
    rowNumber = Number(attr(row.tag, "r") ?? rowNumber + 1);
    if (!Number.isInteger(rowNumber) || rowNumber < 1) throw new SheetError("El XLSX está dañado.");
    if (rowNumber > limits.rows)
      throw new SheetError(`La hoja ${where} tiene más de ${count(limits.rows)} filas.`);
    const cells: SheetValue[] = [];
    let column = 0;
    for (const cell of elements(row.inner, "c")) {
      const ref = attr(cell.tag, "r");
      column = (ref === undefined ? null : columnOf(ref)) ?? column + 1;
      if (column > limits.columns)
        throw new SheetError(`La hoja ${where} tiene más de ${count(limits.columns)} columnas.`);
      const type = attr(cell.tag, "t") ?? "n";
      // The kept result of a formula is in <v>; the formula itself, in <f>, is never read.
      const kept = [...elements(cell.inner, "v")][0]?.inner;
      let value: SheetValue = null;
      if (type === "inlineStr") value = runsText([...elements(cell.inner, "is")][0]?.inner ?? "");
      else if (kept === undefined) value = null;
      else if (type === "s") value = shared[Number(kept)] ?? null;
      else if (type === "b") value = kept.trim() === "1";
      else if (type === "str" || type === "e" || type === "d") value = decode(kept);
      else {
        const number = Number(kept);
        const shown = shownBy[Number(attr(cell.tag, "s") ?? 0)];
        value =
          !Number.isFinite(number) || kept.trim() === ""
            ? decode(kept)
            : shown
              ? fromSerial(number, shown, in1904)
              : number;
      }
      if (typeof value === "string" && value.length > limits.cell)
        throw new SheetError(
          `La celda ${ref ?? column} de la hoja ${where} pasa de ${count(limits.cell)} caracteres.`,
        );
      cells[column - 1] = value;
    }
    rows[rowNumber - 1] = Array.from(cells, (value) => value ?? null);
  }
  return {
    sheets: sheets.map((one) => one.name),
    name: chosen.name,
    rows: Array.from(rows, (row) => row ?? []),
  };
}

// ── Text separated by commas, semicolons or tabs ─────────────────────────────

/** UTF-16 by its byte order mark, otherwise UTF-8; bytes that are neither are refused. */
function textOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
    throw new SheetError(
      "Es un Excel antiguo (.xls), que no se puede leer: guárdalo como CSV o XLSX.",
    );
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new SheetError("El archivo no está en UTF-8 ni en UTF-16: guárdalo como CSV UTF-8.");
  }
}

/** The separator used most on the first line, outside quotes. */
function separatorOf(text: string): string {
  const first = text.replace(/"(?:[^"]|"")*"/g, "").split(/\r?\n/, 1)[0] ?? "";
  const used = (char: string) => first.split(char).length - 1;
  return [",", ";", "\t"].reduce((best, char) => (used(char) > used(best) ? char : best));
}

/** The rows of a CSV or TSV file, without the blank ones. */
export function readDelimited(bytes: Uint8Array, limits: SheetLimits = SHEET_LIMITS): string[][] {
  const text = textOf(bytes);
  const separator = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let opened = 0;
  const say = () => `fila ${count(rows.length + 1)}, columna ${count(row.length + 1)}`;
  const endCell = () => {
    if (row.length >= limits.columns)
      throw new SheetError(
        `La fila ${count(rows.length + 1)} tiene más de ${count(limits.columns)} columnas.`,
      );
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (row.some((value) => value.trim() !== "")) {
      if (rows.length >= limits.rows)
        throw new SheetError(`El archivo tiene más de ${count(limits.rows)} filas.`);
      rows.push(row);
    }
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") {
      quoted = true;
      opened = rows.length + 1;
    } else if (char === separator) endCell();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
    } else cell += char;
    if (cell.length > limits.cell)
      throw new SheetError(`La celda de la ${say()} pasa de ${count(limits.cell)} caracteres.`);
  }
  if (quoted) throw new SheetError(`Unas comillas de la fila ${count(opened)} no se cierran.`);
  if (cell !== "" || row.length) endRow();
  return rows;
}
