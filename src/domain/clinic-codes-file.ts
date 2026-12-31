import { diagnosesIn, testsIn, type ClinicCode, type CodeSystem } from "./clinic-codes.ts";
import { parseCsv } from "./vault/table.ts";

/**
 * Reads the official file of a list in the browser, as it is downloaded: a table, a workbook, or a
 * zip with them inside. Only what is needed of it is unpacked, and nothing of it is kept.
 */

type Packed = { name: string; read: () => Promise<Uint8Array<ArrayBuffer>> };
type Rows = string[][];

/** Said to whoever chose the file. */
export class CodesFileError extends Error {}

/** What is taken as too much, whatever the file says of itself. */
const MOST_BYTES = 400_000_000;
const HEAD = 0x02014b50;
const END = 0x06054b50;

async function inflate(
  data: Uint8Array<ArrayBuffer>,
  size: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (size > MOST_BYTES) throw new CodesFileError("Ese archivo es demasiado grande.");
  const out = new Uint8Array(size);
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      await reader.cancel();
      throw new CodesFileError("No se pudo leer ese archivo.");
    }
    out.set(value, at);
    at += value.length;
  }
  return out.subarray(0, at);
}

/** What is in a zip, each to be unpacked when it is asked for. */
export function packedIn(data: Uint8Array<ArrayBuffer>): Packed[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  const last = Math.max(0, end - 65_535);
  while (end >= last && view.getUint32(end, true) !== END) end -= 1;
  if (end < last || end < 0) throw new CodesFileError("No se pudo leer ese archivo.");
  const found: Packed[] = [];
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    if (at + 46 > data.length || view.getUint32(at, true) !== HEAD) break;
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const long = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + long));
    at += 46 + long + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    found.push({
      name,
      read: async () => {
        const from =
          start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
        const body = data.subarray(from, from + packed);
        if (method === 0) return body;
        if (method !== 8) throw new CodesFileError("No se pudo leer ese archivo.");
        return inflate(body, size);
      },
    });
  }
  return found;
}

/** Text of a file of data: whoever does not write UTF-8 writes what Windows had before it. */
function textOf(data: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}

const MARKS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, decimal, name) => {
    if (name) return MARKS[name] ?? all;
    const point = hex ? parseInt(hex, 16) : Number(decimal);
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });
/** What is written in a cell, which may be in pieces. */
const written = (xml: string): string =>
  [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g)]
    .map(([, text]) => plain(text!))
    .join("");
const columnOf = (reference: string): number =>
  [...reference].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
/** A sheet has no more columns than these. */
const MOST_COLUMNS = 16_384;

/** The sheets of a workbook. */
async function sheetsIn(data: Uint8Array<ArrayBuffer>): Promise<Rows[]> {
  const files = packedIn(data);
  const strings = files.find(({ name }) => name === "xl/sharedStrings.xml");
  const shared = strings
    ? [
        ...textOf(await strings.read()).matchAll(
          /<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g,
        ),
      ].map(([, inside]) => written(inside ?? ""))
    : [];
  const sheets: Rows[] = [];
  for (const file of files) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(file.name)) continue;
    const xml = textOf(await file.read());
    const rows: Rows = [];
    for (const [, inside] of xml.matchAll(
      /<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g,
    )) {
      const row: string[] = [];
      for (const [, attributes, cell] of inside!.matchAll(
        /<(?:\w+:)?c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g,
      )) {
        const place = /\sr="([A-Z]{1,3})\d+"/.exec(attributes!)?.[1];
        const at = place ? columnOf(place) : row.length;
        if (at >= MOST_COLUMNS) continue;
        const type = /\st="(\w+)"/.exec(attributes!)?.[1];
        const value = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(cell ?? "")?.[1] ?? "";
        while (row.length < at) row.push("");
        row[at] =
          type === "s"
            ? (shared[Number(value)] ?? "")
            : type === "inlineStr"
              ? written(cell ?? "")
              : plain(value);
      }
      rows.push(row);
    }
    sheets.push(rows);
  }
  return sheets;
}

const isTable = (name: string) => /\.(csv|txt)$/i.test(name);
const isBook = (name: string) => /\.xlsx$/i.test(name);
const isZip = (name: string) => /\.zip$/i.test(name);

async function tablesIn(file: Packed): Promise<Rows[]> {
  if (isTable(file.name)) return [parseCsv(textOf(await file.read()))];
  if (isBook(file.name)) return sheetsIn(await file.read());
  if (!isZip(file.name)) throw new CodesFileError("Elige un archivo .zip, .xlsx o .csv.");
  const tables: Rows[] = [];
  for (const inside of packedIn(await file.read()))
    if (isTable(inside.name) || isBook(inside.name)) tables.push(...(await tablesIn(inside)));
  return tables;
}

/** Of what LOINC publishes, the table with everything and what it is called in Spanish. */
const LOINC_TABLES = [/(^|\/)LoincTableCore\.csv$/i, /(^|\/)Loinc\.csv$/i];
/** Who is closest first. */
const LOINC_SPANISH = ["MX", "AR", "ES", ""].map(
  (land) => new RegExp(`(^|/)es${land}\\w*LinguisticVariant\\.csv$`, "i"),
);

async function loincIn(file: Packed): Promise<ClinicCode[]> {
  if (!isZip(file.name))
    return (await tablesIn(file)).map((rows) => testsIn(rows)).find((found) => found.length) ?? [];
  const files = packedIn(await file.read());
  const first = (shapes: RegExp[]) =>
    shapes.map((shape) => files.find(({ name }) => shape.test(name))).find(Boolean);
  const table = first(LOINC_TABLES);
  if (!table) return [];
  const spanish = first(LOINC_SPANISH);
  return testsIn(
    parseCsv(textOf(await table.read())),
    spanish && parseCsv(textOf(await spanish.read())),
  );
}

/** The codes of an official file, each one once. */
export async function codesIn(
  system: CodeSystem,
  file: { name: string; data: Uint8Array<ArrayBuffer> },
): Promise<ClinicCode[]> {
  const packed: Packed = { name: file.name, read: async () => file.data };
  let codes: ClinicCode[] = [];
  if (system === "loinc") codes = await loincIn(packed);
  else
    // Among the sheets there is one with the list, and the others may name some of its codes.
    for (const rows of await tablesIn(packed)) {
      const found = diagnosesIn(rows);
      if (found.length > codes.length) codes = found;
    }
  const once = [...new Map(codes.map((one) => [one.code, one])).values()];
  if (!once.length) throw new CodesFileError("Ese archivo no es de esa lista.");
  return once;
}
