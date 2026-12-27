import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { test } from "node:test";
import { Grafeno } from "@grafenodb/client";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { OCR_BYTES, ocrEnabled, scanFormat, scanText } from "../../src/server/index/ocr.ts";

test("el reconocimiento es opcional y limita los formatos, idiomas y bytes", async () => {
  const old = process.env.GRAFITO_OCR;
  try {
    delete process.env.GRAFITO_OCR;
    assert.equal(ocrEnabled(), false);
    const png = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
    assert.equal(await scanText(png), null);
    assert.equal(scanFormat(png), "image");
    assert.equal(scanFormat(Buffer.from([255, 216, 255])), "image");
    assert.equal(scanFormat(Buffer.from("%PDF-1.7")), "pdf");
    process.env.GRAFITO_OCR = "spa --help";
    assert.equal(ocrEnabled(), false);
    process.env.GRAFITO_OCR = "spa";
    assert.equal(ocrEnabled(), true);
    assert.equal(await scanText(Buffer.from("<svg/>")), null);
    const large = Buffer.alloc(OCR_BYTES + 1);
    png.copy(large);
    assert.equal(await scanText(large), null);
  } finally {
    if (old === undefined) delete process.env.GRAFITO_OCR;
    else process.env.GRAFITO_OCR = old;
  }
});

async function paper(text: string, format: "-png" | "-jpeg" = "-png") {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([520, 230]).drawText(text, { x: 23, y: 145, size: 22, font });
  return execFileSync("/usr/bin/pdftoppm", ["-singlefile", format, "-scale-to", "1250", "-"], {
    input: await pdf.save(),
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object" ? resolve(address.port) : reject(new Error("port")),
      );
    });
  });
}

test(
  "OCR local → índice → búsquedas y red → reindexación sin OCR",
  {
    skip: process.env.GRAFITO_TEST_OCR !== "1",
  },
  async (t) => {
    const binary = process.env.GRAFENO_BIN;
    assert.ok(binary, "GRAFENO_BIN must point to the test engine");
    const addr = `127.0.0.1:${await freePort()}`;
    const token = randomUUID();
    const child = spawn(binary, ["serve", "--memory", "--addr", addr, "--token", token], {
      stdio: "ignore",
    });
    t.after(() => {
      child.kill();
    });
    process.env.GRAFENO_URL = `http://${addr}`;
    process.env.GRAFENO_TOKEN = token;
    process.env.GRAFITO_OCR = "spa+eng";
    for (const key of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"])
      delete process.env[key];
    const { closeDatabase, loadFunctions, sql, person } = await import("./server-functions.ts");
    t.after(closeDatabase);
    await new Grafeno({ url: process.env.GRAFENO_URL, token }).health();
    const load = async <T>(name: string) => (await loadFunctions(name)) as unknown as T;
    const { indexStep, requestReindex } =
      await load<typeof import("../../src/server/index/run.ts")>("index/run.ts");
    const { queryContent } =
      await load<typeof import("../../src/server/index/query.ts")>("index/query.ts");
    const { searchTopics } = await loadFunctions("topics.functions.ts");
    await person("owner", "miembro");
    const first = await paper("Vigilancia epidemiológica de Loja");
    const pdf = await PDFDocument.create();
    for (const image of [
      first,
      await paper("Hospital de Loja"),
      await paper("Provincia de Zamora"),
      await paper("Cuarta provincia invisible"),
    ]) {
      pdf
        .addPage([520, 230])
        .drawImage(await pdf.embedPng(image), { x: 0, y: 0, width: 520, height: 230 });
    }
    const mixed = await PDFDocument.create();
    const page = mixed.addPage([520, 300]);
    page.drawImage(await mixed.embedPng(first), { x: 0, y: 0, width: 520, height: 230 });
    page.drawText("Texto seleccionable", { x: 20, y: 255 });
    const files = [
      ["imagen.png", "image/png", first],
      ["escaneo.pdf", "application/pdf", await pdf.save()],
      ["mixto.pdf", "application/pdf", await mixed.save()],
    ] as const;
    for (const [id, mime, bytes] of files) {
      const data = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      await sql`insert into vault_doc (user_id,id,title,kind,content,file_name,file_mime,file_data,created_at,updated_at,rev)
      values ('owner',${id},${id},'file','',${id},${mime},${data},1,1,1)`;
    }
    // A current upload goes through the blob store rather than the legacy inline column.
    const { putBlob, readBlob } =
      await load<typeof import("../../src/server/blobs.ts")>("blobs.ts");
    const jpeg = await paper("Fotografía de Cuenca", "-jpeg");
    const key = "vault/owner/photo";
    await putBlob(sql, key, jpeg, "image/jpeg");
    await sql`insert into vault_doc (user_id,id,title,kind,content,file_name,file_mime,file_key,file_size,created_at,updated_at,rev)
      values ('owner','foto','Foto','file','','foto.jpg','image/jpeg',${key},${jpeg.length},1,1,1)`;
    await sql`insert into vault_state(user_id,revision) values('owner',1)`;
    const rebuild = async () => {
      await requestReindex(sql);
      for (let i = 0; i < files.length + 1; i++) await indexStep(sql);
    };
    await rebuild();
    const find = async (query: string) =>
      (await queryContent(sql, "owner", query))?.map((hit) => hit.id).sort();
    assert.deepEqual(await find("epidemiologica"), ["escaneo.pdf", "imagen.png"]);
    assert.deepEqual(await find("Cuenca"), ["foto"]);
    assert.deepEqual(await find("seleccionable"), ["mixto.pdf"]);
    assert.deepEqual(await find("hospital"), ["escaneo.pdf"]);
    assert.deepEqual(await find("Zamora"), ["escaneo.pdf"]);
    assert.deepEqual(await find("invisible"), []);
    const topics = await searchTopics!({ as: "owner", data: { query: "epidemiologica" } });
    assert.equal(topics.matches.length, 2);
    const scan = await searchTopics!({ as: "owner", data: { query: "Zamora" } });
    assert.equal(scan.matches[0]?.id, "escaneo.pdf");
    assert.equal(scan.matches[0]?.passage?.page, 3);
    assert.equal(scan.matches[0]?.passage?.ocr, true);
    const related = await searchTopics!({ as: "owner", data: { source: "imagen.png" } });
    assert.equal(related.matches[0]?.id, "escaneo.pdf");
    assert.equal(related.matches[0]?.pair?.to.quote.page, 1);
    assert.equal(related.matches[0]?.pair?.to.quote.ocr, true);
    delete process.env.GRAFITO_OCR;
    await rebuild();
    assert.deepEqual(await find("epidemiologica"), []);
    assert.deepEqual(await find("Cuenca"), []);
    assert.deepEqual(await find("seleccionable"), ["mixto.pdf"]);
    const saved = await readBlob(sql, key);
    assert.ok(saved && jpeg.equals(saved));
    const originals = await sql<{
      id: string;
      file_data: string;
    }>`select id,file_data from vault_doc where user_id='owner'`;
    for (const [id, mime, bytes] of files) {
      assert.equal(
        originals.find((row) => row.id === id)?.file_data,
        `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
      );
    }
  },
);
