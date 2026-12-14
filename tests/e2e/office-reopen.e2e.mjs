/**
 * Reopening an Office file right after closing it, in a real browser against the local test
 * stack (project grafito-e2e) with the collabora service. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/office-reopen.e2e.mjs
 *
 * A spreadsheet with two form-control checkboxes (linked to C1 and C2) is uploaded. Each round
 * ticks or unticks the first box, closes the document and opens it again at once. Closing must
 * end the editor's view there and then (before, Collabora kept it five seconds more, the reopened
 * editor joined that live document and the first click on the box was often lost), the change
 * must reach the server, and the box must toggle on the first click after reopening. A word typed
 * in a cell before closing is changed again after reopening.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { crc32, inflateRawSync } from "node:zlib";
import { dropTree, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A zip with stored (uncompressed) entries: enough for Office to open. */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const path = Buffer.from(name);
    const data = Buffer.from(text);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, path, data);
    centrals.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The text entries of a zip, through its central directory (what LibreOffice writes). */
function unzip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "a zip file");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries = {};
  for (let i = 0; i < count; i += 1) {
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString();
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const raw = bytes.subarray(start, start + size);
    entries[name] = (method === 8 ? inflateRawSync(raw) : raw).toString();
    at += 46 + nameLength + extra;
  }
  return entries;
}

/** A sheet «Tareas» with two Excel form-control checkboxes in B1 and B2, linked to C1 and C2. */
function checkboxes() {
  const xdr = (col, row, colOff, rowOff) =>
    `<xdr:col>${col}</xdr:col><xdr:colOff>${colOff}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${rowOff}</xdr:rowOff>`;
  const control = (n) =>
    `<mc:AlternateContent><mc:Choice Requires="x14"><control shapeId="${1024 + n}" r:id="rId${n + 1}" name="Check Box ${n}"><controlPr defaultSize="0" autoFill="0" autoLine="0" autoPict="0"><anchor moveWithCells="1"><from>${xdr(1, n - 1, 0, 0)}</from><to>${xdr(1, n - 1, 400000, 180000)}</to></anchor></controlPr></control></mc:Choice></mc:AlternateContent>`;
  const shape = (n) =>
    `<v:shape id="Check_x0020_Box_x0020_${n}" o:spid="_x0000_s${1024 + n}" type="#_x0000_t201" style="position:absolute;margin-left:48pt;margin-top:${(n - 1) * 15}pt;width:30pt;height:14pt;z-index:${n}" filled="f" stroked="f"><x:ClientData ObjectType="Checkbox"><x:SizeWithCells/><x:Anchor>1, 0, ${n - 1}, 0, 1, 40, ${n - 1}, 18</x:Anchor><x:AutoFill>False</x:AutoFill><x:AutoLine>False</x:AutoLine><x:TextVAlign>Center</x:TextVAlign><x:FmlaLink>$C$${n}</x:FmlaLink><x:NoThreeD/></x:ClientData></v:shape>`;
  const row = (n, label) =>
    `<row r="${n}"><c r="A${n}" t="inlineStr"><is><t>${label}</t></is></c><c r="C${n}" t="b"><v>0</v></c></row>`;
  const relationship = (id, type, target) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const rels = (inner) =>
    `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;
  const ctrl = (n) =>
    `${head}<formControlPr xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" objectType="CheckBox" fmlaLink="$C$${n}" lockText="1" noThreeD="1"/>`;
  return zip({
    "[Content_Types].xml": `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/ctrlProps/ctrlProp1.xml" ContentType="application/vnd.ms-excel.controlproperties+xml"/><Override PartName="/xl/ctrlProps/ctrlProp2.xml" ContentType="application/vnd.ms-excel.controlproperties+xml"/></Types>`,
    "_rels/.rels": rels(relationship("rId1", "officeDocument", "xl/workbook.xml")),
    "xl/workbook.xml": `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Tareas" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels(relationship("rId1", "worksheet", "worksheets/sheet1.xml")),
    "xl/worksheets/sheet1.xml": `${head}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" mc:Ignorable="x14"><sheetData>${row(1, "Tarea uno")}${row(2, "Tarea dos")}</sheetData><legacyDrawing r:id="rId1"/><mc:AlternateContent><mc:Choice Requires="x14"><controls>${control(1)}${control(2)}</controls></mc:Choice></mc:AlternateContent></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": rels(
      relationship("rId1", "vmlDrawing", "../drawings/vmlDrawing1.vml") +
        relationship("rId2", "ctrlProp", "../ctrlProps/ctrlProp1.xml") +
        relationship("rId3", "ctrlProp", "../ctrlProps/ctrlProp2.xml"),
    ),
    "xl/ctrlProps/ctrlProp1.xml": ctrl(1),
    "xl/ctrlProps/ctrlProp2.xml": ctrl(2),
    "xl/drawings/vmlDrawing1.vml": `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t201" coordsize="21600,21600" o:spt="201" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path shadowok="f" o:extrusionok="f" strokeok="f" fillok="f" o:connecttype="rect"/><o:lock v:ext="edit" shapetype="t"/></v:shapetype>${shape(1)}${shape(2)}</xml>`,
  });
}

/** Whether the saved file has the first box ticked (its linked cell C1 is TRUE). */
function firstTicked(bytes) {
  const sheet = unzip(bytes)["xl/worksheets/sheet1.xml"];
  const c1 = /<c r="C1"[^>]*>(.*?)<\/c>/.exec(sheet)?.[1] ?? "";
  return /<v>1<\/v>/.test(c1);
}

/** The text of cell A4 in the saved file (LibreOffice keeps it in sharedStrings). */
function cellA4(bytes) {
  const entries = unzip(bytes);
  const cell = /<c r="A4"([^>]*)>(.*?)<\/c>/.exec(entries["xl/worksheets/sheet1.xml"]);
  if (!cell) return "";
  const value = /<v>(.*?)<\/v>/.exec(cell[2])?.[1] ?? "";
  if (!/t="s"/.test(cell[1])) return /<t[^>]*>(.*?)<\/t>/.exec(cell[2])?.[1] ?? value;
  const strings = [...entries["xl/sharedStrings.xml"].matchAll(/<si>(.*?)<\/si>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, ""),
  );
  return strings[Number(value)] ?? "";
}

for (const engine of engines) {
  describe(`reabrir un archivo de Office (${engine})`, () => {
    let browser;
    let who;
    let page;
    let doc;
    /** The views Collabora reports in this page, newest list last. */
    const views = [];

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2eor");
      ({ page } = await signIn(browser, who));
      await page.exposeFunction("__officeViews", (list) => views.push(list));
      await page.evaluate(() =>
        window.addEventListener("message", (event) => {
          try {
            const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
            if (data?.MessageId === "Views_List") window.__officeViews(data.Values ?? []);
          } catch {
            // Not one of the editor's messages.
          }
        }),
      );
      await dropTree(page, who.dest, {
        "casillas.xlsx": { file: [0, checkboxes().toString("base64"), XLSX_MIME] },
      });
      doc = await until(
        async () =>
          (
            await query(
              `select id, file_key from vault_doc
               where user_id = $1 and file_name = 'casillas.xlsx' and file_key is not null`,
              [who.userId],
            )
          )[0],
        "the spreadsheet on the server",
      );
    });

    after(async () => {
      await browser?.close();
    });

    const frame = () => page.frameLocator('iframe[name^="office-"]');

    /**
     * Opens the spreadsheet from the tree: the grid's top-left corner and the first list of views
     * the editor reports.
     */
    async function open() {
      const listed = views.length;
      await page.locator('[data-ui="sidebar"]').getByText("casillas", { exact: true }).click();
      const canvas = frame().locator("#document-canvas").first();
      await canvas.waitFor({ timeout: 120_000 });
      await until(async () => views.length > listed, "the editor's views", 60_000);
      // Let the sheet settle (controls are drawn after the cells); a new member's first editor
      // also brings Collabora's welcome tour a moment later, over the grid.
      await page.waitForTimeout(3000);
      const skip = frame().getByRole("button", { name: /Omitir|Skip/ });
      if (await skip.isVisible().catch(() => false)) {
        await skip.click();
        await page.waitForTimeout(500);
      }
      return { grid: await canvas.boundingBox(), views: views[listed] };
    }

    /** The bytes the server holds now. */
    async function saved() {
      const b64 = await page.evaluate(async (id) => {
        const token = localStorage.getItem("grafito-auth.bearer-token");
        // The link answers for the current version; the browser must not keep an older one.
        const response = await fetch(`/api/files/${id}`, {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        let text = "";
        for (const byte of bytes) text += String.fromCharCode(byte);
        return btoa(text);
      }, doc.id);
      return Buffer.from(b64, "base64");
    }

    async function fileKey() {
      return (await query(`select file_key from vault_doc where id = $1`, [doc.id]))[0].file_key;
    }

    /** Closes the document and waits for the save the close starts. */
    async function closeAndSave() {
      const before = await fileKey();
      await page.getByRole("button", { name: "Cerrar documento" }).click();
      // The view ends with the close, so the save follows within seconds.
      await until(async () => (await fileKey()) !== before, "the save on close", 30_000);
    }

    test("una casilla marcada se desmarca con el primer clic al reabrir enseguida", async () => {
      let { grid } = await open();
      // The first box sits in B1: one column (A, ~64 px) and a bit into the first row.
      const box = () => ({ x: grid.x + 121, y: grid.y + 29 });
      // A word in A4, to change again after reopening.
      await page.mouse.click(grid.x + 80, grid.y + 80);
      await page.keyboard.type("primero", { delay: 30 });
      await page.keyboard.press("Enter");

      let ticked = false;
      for (let round = 1; round <= 3; round += 1) {
        const before = await fileKey();
        await page.mouse.click(box().x, box().y);
        ticked = !ticked;
        await page.waitForTimeout(1500);
        // Close and open again a second later, the way a person does.
        await page.getByRole("button", { name: "Cerrar documento" }).click();
        await page.waitForTimeout(1000);
        const reopened = await open();
        grid = reopened.grid;
        // Only the reopened view: the closed one left the document when it was closed, so the
        // file was loaded afresh instead of joining the old, still live document.
        assert.equal(
          reopened.views.length,
          1,
          `round ${round}: one view, got ${JSON.stringify(reopened.views)}`,
        );
        // And the close saved the change before the file opened again.
        assert.notEqual(await fileKey(), before, `round ${round}: saved on close`);
        assert.equal(firstTicked(await saved()), ticked, `round ${round}: the box as left`);
      }

      // One click after reopening toggles the box.
      await page.mouse.click(box().x, box().y);
      ticked = !ticked;
      await page.waitForTimeout(1500);
      // And the word typed before closing can be changed.
      await page.mouse.click(grid.x + 80, grid.y + 80);
      await page.keyboard.type("segundo", { delay: 30 });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1000);
      await closeAndSave();
      const bytes = await saved();
      assert.equal(firstTicked(bytes), ticked, "the first click after reopening counted");
      assert.equal(cellA4(bytes), "segundo");
    });
  });
}
