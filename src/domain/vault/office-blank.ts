/**
 * Blank Office files for "New document / spreadsheet / presentation". Each one is the smallest
 * complete OOXML package Word, Excel, PowerPoint and Collabora open without repair, written here
 * (no template files from other products). The vault stores it like an upload and the Office
 * editor opens it; see docs/OFFICE.md.
 */

export type OfficeKind = "document" | "spreadsheet" | "presentation";
export type OfficeLang = "es" | "en";

export const OFFICE_KINDS: Record<
  OfficeKind,
  { extension: string; mime: string; title: Record<OfficeLang, string> }
> = {
  document: {
    extension: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    title: { es: "Documento", en: "Document" },
  },
  spreadsheet: {
    extension: ".xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    title: { es: "Hoja de cálculo", en: "Spreadsheet" },
  },
  presentation: {
    extension: ".pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    title: { es: "Presentación", en: "Presentation" },
  },
};

/** The package parts of a blank file, in ZIP order ([Content_Types].xml first). */
export function blankOfficeParts(kind: OfficeKind, lang: OfficeLang): [string, string][] {
  if (kind === "document") return documentParts(lang);
  if (kind === "spreadsheet") return spreadsheetParts(lang);
  return presentationParts(lang);
}

/** A blank .docx, .xlsx or .pptx as bytes. */
export function blankOfficeFile(kind: OfficeKind, lang: OfficeLang): Uint8Array {
  const encoder = new TextEncoder();
  return storedZip(
    blankOfficeParts(kind, lang).map(([path, xml]) => [path, encoder.encode(xml)] as const),
  );
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";
const NS_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument";

function locale(lang: OfficeLang): string {
  return lang === "es" ? "es-ES" : "en-US";
}

function contentTypes(overrides: [string, string][]): string {
  return `${XML}<Types xmlns="${NS_TYPES}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides
    .map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`)
    .join("")}</Types>`;
}

function relationships(items: [string, string, string][]): string {
  return `${XML}<Relationships xmlns="${NS_RELS}">${items
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;
}

function documentParts(lang: OfficeLang): [string, string][] {
  // A4 with 3 cm side margins in Spanish; US Letter with 1-inch margins in English.
  const page =
    lang === "es"
      ? '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1701" w:bottom="1417" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>'
      : '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
  return [
    [
      "[Content_Types].xml",
      contentTypes([
        ["/word/document.xml", `${CT}.wordprocessingml.document.main+xml`],
        ["/word/styles.xml", `${CT}.wordprocessingml.styles+xml`],
      ]),
    ],
    ["_rels/.rels", relationships([["rId1", "officeDocument", "word/document.xml"]])],
    ["word/_rels/document.xml.rels", relationships([["rId1", "styles", "styles.xml"]])],
    [
      "word/document.xml",
      `${XML}<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}"><w:body><w:p/><w:sectPr>${page}<w:cols w:space="708"/></w:sectPr></w:body></w:document>`,
    ],
    [
      "word/styles.xml",
      `${XML}<w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="${locale(lang)}" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="0"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="40" w:after="0"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`,
    ],
  ];
}

function spreadsheetParts(lang: OfficeLang): [string, string][] {
  const sheet = lang === "es" ? "Hoja1" : "Sheet1";
  return [
    [
      "[Content_Types].xml",
      contentTypes([
        ["/xl/workbook.xml", `${CT}.spreadsheetml.sheet.main+xml`],
        ["/xl/worksheets/sheet1.xml", `${CT}.spreadsheetml.worksheet+xml`],
        ["/xl/styles.xml", `${CT}.spreadsheetml.styles+xml`],
      ]),
    ],
    ["_rels/.rels", relationships([["rId1", "officeDocument", "xl/workbook.xml"]])],
    [
      "xl/_rels/workbook.xml.rels",
      relationships([
        ["rId1", "worksheet", "worksheets/sheet1.xml"],
        ["rId2", "styles", "styles.xml"],
      ]),
    ],
    [
      "xl/workbook.xml",
      `${XML}<workbook xmlns="${NS_S}" xmlns:r="${NS_R}"><bookViews><workbookView/></bookViews><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      `${XML}<worksheet xmlns="${NS_S}" xmlns:r="${NS_R}"><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`,
    ],
    [
      "xl/styles.xml",
      `${XML}<styleSheet xmlns="${NS_S}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ],
  ];
}

const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** A placeholder shape; `box` and `list` are given on the master and layouts, empty on slides. */
function placeholder(
  id: number,
  name: string,
  ph: string,
  lang: OfficeLang,
  box = "",
  body = "<a:bodyPr/>",
  list = "<a:lstStyle/>",
): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr>${
    box ? `<p:spPr>${box}</p:spPr>` : "<p:spPr/>"
  }<p:txBody>${body}${list}<a:p><a:endParaRPr lang="${locale(lang)}"/></a:p></p:txBody></p:sp>`;
}

function rect(x: number, y: number, cx: number, cy: number): string {
  return `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
}

function level(n: number, size: number, bullet: boolean): string {
  const indent = bullet ? ` marL="${228600 + (n - 1) * 457200}" indent="-228600"` : "";
  const mark = bullet ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : "<a:buNone/>";
  return `<a:lvl${n}pPr${indent} algn="l"><a:spcBef><a:spcPts val="${bullet ? 1000 : 0}"/></a:spcBef>${mark}<a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
}

function presentationParts(lang: OfficeLang): [string, string][] {
  const ns = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
  const clrMap =
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
  const master = `${XML}<p:sldMaster ${ns}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}${placeholder(
    2,
    "Title Placeholder 1",
    '<p:ph type="title"/>',
    lang,
    rect(838200, 365125, 10515600, 1325563),
    '<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="ctr"><a:normAutofit/></a:bodyPr>',
  )}${placeholder(
    3,
    "Text Placeholder 2",
    '<p:ph type="body" idx="1"/>',
    lang,
    rect(838200, 1825625, 10515600, 4351338),
    '<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"><a:normAutofit/></a:bodyPr>',
  )}</p:spTree></p:cSld>${clrMap}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="4400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 2800, true)}${level(2, 2400, true)}${level(3, 2000, true)}</p:bodyStyle><p:otherStyle>${level(1, 1800, false)}</p:otherStyle></p:txStyles></p:sldMaster>`;
  const titleLayout = `${XML}<p:sldLayout ${ns} type="title" preserve="1"><p:cSld name="Title Slide"><p:spTree>${GROUP}${placeholder(
    2,
    "Title 1",
    '<p:ph type="ctrTitle"/>',
    lang,
    rect(1524000, 1122363, 9144000, 2387600),
    '<a:bodyPr anchor="b"/>',
    '<a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="6000"/></a:lvl1pPr></a:lstStyle>',
  )}${placeholder(
    3,
    "Subtitle 2",
    '<p:ph type="subTitle" idx="1"/>',
    lang,
    rect(1524000, 3602038, 9144000, 1655762),
    "<a:bodyPr/>",
    '<a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle>',
  )}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const contentLayout = `${XML}<p:sldLayout ${ns} type="obj" preserve="1"><p:cSld name="Title and Content"><p:spTree>${GROUP}${placeholder(
    2,
    "Title 1",
    '<p:ph type="title"/>',
    lang,
  )}${placeholder(3, "Content Placeholder 2", '<p:ph idx="1"/>', lang)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const slide = `${XML}<p:sld ${ns}><p:cSld><p:spTree>${GROUP}${placeholder(
    2,
    "Title 1",
    '<p:ph type="ctrTitle"/>',
    lang,
  )}${placeholder(3, "Subtitle 2", '<p:ph type="subTitle" idx="1"/>', lang)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const presentation = `${XML}<p:presentation ${ns} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${level(1, 1800, false)}</p:defaultTextStyle></p:presentation>`;
  return [
    [
      "[Content_Types].xml",
      contentTypes([
        ["/ppt/presentation.xml", `${CT}.presentationml.presentation.main+xml`],
        ["/ppt/slideMasters/slideMaster1.xml", `${CT}.presentationml.slideMaster+xml`],
        ["/ppt/slideLayouts/slideLayout1.xml", `${CT}.presentationml.slideLayout+xml`],
        ["/ppt/slideLayouts/slideLayout2.xml", `${CT}.presentationml.slideLayout+xml`],
        ["/ppt/slides/slide1.xml", `${CT}.presentationml.slide+xml`],
        ["/ppt/theme/theme1.xml", `${CT}.theme+xml`],
      ]),
    ],
    ["_rels/.rels", relationships([["rId1", "officeDocument", "ppt/presentation.xml"]])],
    [
      "ppt/_rels/presentation.xml.rels",
      relationships([
        ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
        ["rId2", "slide", "slides/slide1.xml"],
        ["rId3", "theme", "theme/theme1.xml"],
      ]),
    ],
    ["ppt/presentation.xml", presentation],
    [
      "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      relationships([
        ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
        ["rId2", "slideLayout", "../slideLayouts/slideLayout2.xml"],
        ["rId3", "theme", "../theme/theme1.xml"],
      ]),
    ],
    ["ppt/slideMasters/slideMaster1.xml", master],
    [
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      relationships([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    ],
    ["ppt/slideLayouts/slideLayout1.xml", titleLayout],
    [
      "ppt/slideLayouts/_rels/slideLayout2.xml.rels",
      relationships([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    ],
    ["ppt/slideLayouts/slideLayout2.xml", contentLayout],
    [
      "ppt/slides/_rels/slide1.xml.rels",
      relationships([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    ],
    ["ppt/slides/slide1.xml", slide],
    ["ppt/theme/theme1.xml", theme()],
  ];
}

function theme(): string {
  const colors: [string, string][] = [
    ["dk1", "000000"],
    ["lt1", "FFFFFF"],
    ["dk2", "1F2937"],
    ["lt2", "E5E7EB"],
    ["accent1", "2563EB"],
    ["accent2", "EA580C"],
    ["accent3", "16A34A"],
    ["accent4", "CA8A04"],
    ["accent5", "7C3AED"],
    ["accent6", "0891B2"],
    ["hlink", "1D4ED8"],
    ["folHlink", "7E22CE"],
  ];
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w: number) =>
    `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  const font = (latin: string) =>
    `<a:latin typeface="${latin}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return `${XML}<a:theme xmlns:a="${NS_A}" name="Grafito"><a:themeElements><a:clrScheme name="Grafito">${colors
    .map(([name, rgb]) => `<a:${name}><a:srgbClr val="${rgb}"/></a:${name}>`)
    .join("")}</a:clrScheme><a:fontScheme name="Grafito"><a:majorFont>${font(
    "Calibri Light",
  )}</a:majorFont><a:minorFont>${font("Calibri")}</a:minorFont></a:fontScheme><a:fmtScheme name="Grafito"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1)
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

/**
 * An in-memory ZIP of stored (uncompressed) entries with sizes in the local headers, which every
 * OOXML reader accepts. Fixed 1980-01-01 timestamps keep the bytes the same on every call.
 */
export function storedZip(files: readonly (readonly [string, Uint8Array])[]): Uint8Array {
  const encoder = new TextEncoder();
  const DOS_DATE = (0 << 9) | (1 << 5) | 1;
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [path, data] of files) {
    const name = encoder.encode(path);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
