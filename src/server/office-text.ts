import { openZip, type Zip, type ZipLimits } from "./imports/zip.ts";

/**
 * Dependency-free Office/OpenDocument text extraction from ZIP/XML using a minimal reader.
 * Supports Word, Excel and PowerPoint; relative imports permit Node tests.
 */

/**
 * Each part is held to 24 MB unpacked, as a guard against ZIP bombs; the whole and the ratio are
 * not, since a document is read once and its text is cut afterwards.
 */
const OFFICE_LIMITS: ZipLimits = {
  entries: 0xffff,
  unpacked: Infinity,
  entry: 24 * 1024 * 1024,
  ratio: Infinity,
};

/** The text of a part, or null when it is missing or cannot be read. */
function read(zip: Zip, name: string): string | null {
  try {
    const bytes = zip.read(name);
    return bytes ? new TextDecoder().decode(bytes) : null;
  } catch {
    return null;
  }
}

function decode(xml: string): string {
  return xml
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&");
}

/** Strip XML tags while retaining paragraph/row line breaks. */
function plain(xml: string, breaks: RegExp, tabs?: RegExp): string {
  let text = xml.replace(breaks, "\n");
  if (tabs) text = text.replace(tabs, "\t");
  text = decode(text.replace(/<[^>]+>/g, ""));
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function numbered(names: readonly string[], pattern: RegExp): string[] {
  return names
    .map((name) => ({ name, number: Number(pattern.exec(name)?.[1]) }))
    .filter((item) => Number.isFinite(item.number) && pattern.test(item.name))
    .sort((a, b) => a.number - b.number)
    .map((item) => item.name);
}

function word(zip: Zip): string | null {
  const xml = read(zip, "word/document.xml");
  return xml ? plain(xml, /<\/w:p>|<w:br\/>/g, /<w:tab\/>/g) : null;
}

function slides(zip: Zip): string | null {
  const names = numbered(zip.names, /^ppt\/slides\/slide(\d+)\.xml$/);
  if (names.length === 0) return null;
  return names
    .map((name, index) => {
      const xml = read(zip, name);
      return `— Diapositiva ${index + 1} —\n${xml ? plain(xml, /<\/a:p>/g) : ""}`;
    })
    .join("\n\n");
}

function sheets(zip: Zip): string | null {
  const shared: string[] = [];
  const stringsXml = read(zip, "xl/sharedStrings.xml");
  if (stringsXml) {
    for (const item of stringsXml.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
      shared.push(
        decode(
          (item.match(/<t[^>]*>[\s\S]*?<\/t>/g) ?? [])
            .map((t) => t.replace(/<[^>]+>/g, ""))
            .join(""),
        ),
      );
    }
  }
  const workbookXml = read(zip, "xl/workbook.xml");
  const titles = [...(workbookXml?.matchAll(/<sheet[^>]*name="([^"]*)"/g) ?? [])].map((match) =>
    decode(match[1] ?? ""),
  );
  const names = numbered(zip.names, /^xl\/worksheets\/sheet(\d+)\.xml$/);
  if (names.length === 0) return null;
  return names
    .map((name, index) => {
      const xml = read(zip, name) ?? "";
      const rows = (xml.match(/<row[\s\S]*?<\/row>/g) ?? []).map((row) =>
        (row.match(/<c\b[\s\S]*?(?:\/>|<\/c>)/g) ?? [])
          .map((cell) => {
            const type = /\bt="([^"]+)"/.exec(cell)?.[1];
            const value = /<v>([\s\S]*?)<\/v>/.exec(cell)?.[1];
            if (type === "s" && value !== undefined) return shared[Number(value)] ?? "";
            if (type === "inlineStr")
              return decode((cell.match(/<t[^>]*>([\s\S]*?)<\/t>/) ?? [])[1] ?? "");
            return value === undefined ? "" : decode(value);
          })
          .join("\t")
          .replace(/\t+$/, ""),
      );
      return `— Hoja «${titles[index] ?? index + 1}» —\n${rows.filter((row) => row.trim()).join("\n")}`;
    })
    .join("\n\n");
}

function openDocument(zip: Zip): string | null {
  const xml = read(zip, "content.xml");
  return xml
    ? plain(
        xml,
        /<\/text:p>|<\/text:h>|<\/table:table-row>|<text:line-break\/>/g,
        /<\/table:table-cell>|<text:tab\/>/g,
      )
    : null;
}

/** Extract Office/OpenDocument text, or null for unsupported/unreadable content. */
export function officeText(name: string, bytes: Uint8Array): string | null {
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (!["docx", "docm", "pptx", "xlsx", "xlsm", "odt", "ods", "odp"].includes(extension))
    return null;
  let zip: Zip;
  try {
    zip = openZip(bytes, OFFICE_LIMITS);
  } catch {
    return null;
  }
  if (zip.names.length === 0) return null;
  if (extension.startsWith("doc")) return word(zip);
  if (extension === "pptx") return slides(zip);
  if (extension.startsWith("xls")) return sheets(zip);
  return openDocument(zip);
}
