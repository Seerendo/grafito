/**
 * Files larger than clamd's own 100 MB, against the local test stack (project grafito-e2e) with
 * its antivirus: they are stored once checked whole, one with a threat past those 100 MB is
 * refused, and what clamd cannot check is refused before it is sent. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/antivirus-limit.e2e.mjs
 *
 * E2E_BIG_MB: the size of the large clean file (150 by default).
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { crc32 } from "node:zlib";
import { base, engines, member, playwright, query, signIn } from "./vault-harness.mjs";

const MB = 1024 * 1024;
const BIG = Number(process.env.E2E_BIG_MB ?? 150) * MB;
/** The EICAR test string, which every antivirus reports; kept encoded so no tool flags it. */
const EICAR = Buffer.from(
  "WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo=",
  "base64",
);

/** A ZIP that stores its files without compressing them. */
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const label = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(label.length, 22);
    local.push(Buffer.from("PK\x03\x04", "latin1"), common, label, data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, label);
    offset += 30 + label.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

for (const engine of engines) {
  describe(`límite del antivirus (${engine})`, () => {
    let browser;
    let admin;
    let session;
    let previous;

    const call = async (path, options) => {
      const response = await fetch(`${base}${path}`, {
        ...options,
        headers: { authorization: `Bearer ${session.token}`, ...options.headers },
      });
      return { status: response.status, body: await response.json() };
    };
    const json = (value) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      admin = await member("e2eav");
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [admin.userId]);
      session = await signIn(browser, admin);
      previous = (await query(`select value from app_setting where key = 'max_upload_bytes'`))[0];
    });
    after(async () => {
      if (previous)
        await query(`update app_setting set value = $1 where key = 'max_upload_bytes'`, [
          previous.value,
        ]);
      else await query(`delete from app_setting where key = 'max_upload_bytes'`);
      await browser?.close();
    });

    /** Upload as the browser does, in parts, and store it as a document. */
    async function upload(name, size, part) {
      const start = await call(
        "/api/files/uploads",
        json({ name, mime: "application/octet-stream", size, portfolioId: admin.dest }),
      );
      assert.equal(start.status, 200, JSON.stringify(start.body));
      const { key, uploadId, partSize } = start.body;
      const parts = [];
      for (let at = 0, number = 1; at < size; at += partSize, number += 1) {
        const address = new URLSearchParams({ key, uploadId, part: String(number) });
        const sent = await call(`/api/files/uploads/part?${address}`, {
          method: "PUT",
          body: part(at, Math.min(at + partSize, size)),
        });
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        parts.push({ part: number, etag: sent.body.etag });
      }
      const id = randomUUID();
      const done = await call(
        "/api/files/uploads/complete",
        json({
          key,
          uploadId,
          parts,
          portfolioId: admin.dest,
          doc: {
            id,
            title: name,
            name,
            mime: "application/octet-stream",
            createdAt: Date.now(),
            actor: "e2e",
          },
        }),
      );
      return { ...done, id };
    }

    test("el tope de subida no pasa de lo que el antivirus analiza", async () => {
      const { page } = session;
      await page.goto(`${base}/admin`);
      const win = page.locator('[data-ui="window"][data-kind="admin"]');
      await win.getByRole("button", { name: "Seguridad" }).first().click();
      await win.getByRole("button", { name: "Subida de archivos", exact: true }).first().click();
      const field = win.locator('[data-ui="upload-limit"]');
      await field.waitFor();
      await field.getByLabel("Unidad").selectOption("GB");
      const amount = field.getByLabel("Tamaño máximo por archivo").last();
      await amount.fill("5");
      await amount.press("Enter");
      await field.getByText("El antivirus puede analizar archivos de hasta 2000 MB.").waitFor();
      await amount.fill("1.9");
      await amount.press("Enter");
      for (let tries = 0; ; tries += 1) {
        const [row] = await query(`select value from app_setting where key = 'max_upload_bytes'`);
        if (Number(row?.value) > 1900 * MB) break;
        assert.ok(tries < 40, `saved: ${row?.value}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    });

    test("un archivo mayor de 100 MB se analiza y se guarda", async () => {
      const piece = randomBytes(8 * MB);
      const started = Date.now();
      const done = await upload("grande.bin", BIG, (from, to) => piece.subarray(0, to - from));
      assert.equal(done.status, 200, JSON.stringify(done.body));
      console.log(`${BIG / MB} MB: ${Math.round((Date.now() - started) / 1000)} s`);
      const [row] = await query(`select file_size from vault_doc where id = $1`, [done.id]);
      assert.equal(Number(row.file_size), BIG);
    });

    test("una amenaza más allá de los primeros 100 MB se detecta", async () => {
      const bytes = zip([
        ["relleno.bin", randomBytes(120 * MB)],
        ["eicar.com", EICAR],
      ]);
      const done = await upload("con-amenaza.zip", bytes.length, (from, to) =>
        bytes.subarray(from, to),
      );
      assert.equal(done.status, 422, JSON.stringify(done.body));
      assert.match(JSON.stringify(done.body), /Eicar/i);
      assert.equal((await query(`select 1 from vault_doc where id = $1`, [done.id])).length, 0);
    });

    test("lo que el antivirus no puede analizar se rechaza antes de subirlo", async () => {
      await query(`update app_setting set value = $1 where key = 'max_upload_bytes'`, [
        String(5 * 1024 * MB),
      ]);
      // The limit is read again every ten seconds.
      await new Promise((resolve) => setTimeout(resolve, 10_500));
      const start = await call(
        "/api/files/uploads",
        json({ name: "enorme.iso", mime: "", size: 3 * 1024 * MB, portfolioId: admin.dest }),
      );
      assert.equal(start.status, 413);
      assert.match(JSON.stringify(start.body), /enorme\.iso.*2000 MB/);
    });
  });
}
