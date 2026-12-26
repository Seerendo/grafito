import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  decodeSignatureImage,
  imageKind,
  signaturePlacement,
  stampSignature,
} from "../../src/server/signature-stamp.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("una firma PNG se estampa y el PDF sigue teniendo su página", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 100]);
  const original = await pdf.save();
  const stamped = await stampSignature(original, new Uint8Array(PNG), {
    page: 1,
    x: 0.1,
    y: 0.2,
    w: 0.3,
    h: 0.4,
  });
  const again = await PDFDocument.load(stamped);
  assert.equal(again.getPageCount(), 1);
  assert.notEqual(
    Buffer.from(stamped).toString("base64"),
    Buffer.from(original).toString("base64"),
  );
  assert.equal(imageKind(new Uint8Array(PNG)), "png");
});

test("una imagen del todo transparente no se estampa", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const clear = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==",
    "base64",
  );
  const bytes = await pdf.save();
  await assert.rejects(
    () => stampSignature(bytes, new Uint8Array(clear), { page: 1, x: 0, y: 0, w: 0.2, h: 0.2 }),
    /en blanco/,
  );
});

test("lo que no es una imagen no se estampa", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = await pdf.save();
  await assert.rejects(
    () =>
      stampSignature(bytes, new Uint8Array([1, 2, 3, 4]), { page: 1, x: 0, y: 0, w: 0.2, h: 0.2 }),
    /PNG o JPEG/,
  );
});

test("una imagen enorme no se acepta", () => {
  assert.equal(decodeSignatureImage("a".repeat(700_001)), "big");
  assert.equal(decodeSignatureImage(""), null);
});

test("la firma se estampa dentro de su recuadro, sin deformarse", () => {
  const placed = { x: 20, y: 30, width: 120, height: 40 };
  const wide = signaturePlacement(600, 100, { x: 5, y: 7 }, placed);
  assert.deepEqual(wide, { x: 25, y: 47, width: 120, height: 20 });
  const tall = signaturePlacement(100, 200, { x: 0, y: 0 }, placed);
  assert.deepEqual(tall, { x: 70, y: 30, width: 20, height: 40 });
});

test("el PDF estampado dibuja la imagen cuadrada centrada en un recuadro apaisado", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 100]);
  // Box of 60 x 40 points at (20, 20) from the top-left; the 1 x 1 image fits as 40 x 40.
  const stamped = await stampSignature(await pdf.save(), new Uint8Array(PNG), {
    page: 1,
    x: 0.1,
    y: 0.2,
    w: 0.3,
    h: 0.4,
  });
  const again = await PDFDocument.load(stamped);
  const contents = again.getPage(0).node.Contents();
  const streams = contents && "asArray" in contents ? contents.asArray() : [contents];
  const text = streams
    .map((ref) => again.context.lookup(ref))
    .map((stream) =>
      Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString("latin1"),
    )
    .join(" ");
  // Bottom-left origin: x = 20 + (60 - 40) / 2, y = 100 - 20 - 40.
  assert.match(text, /1 0 0 1 30 40 cm/);
  assert.match(text, /40 0 0 40 0 0 cm/);
});
