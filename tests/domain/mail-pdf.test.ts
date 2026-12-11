import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { drawable, messagePdf, wrapText } from "../../src/domain/mail/pdf.ts";

/** An email as a PDF: drawable text, wrapped lines, pages and metadata. */

const latin = new Set([...Array(256).keys()].filter((code) => code >= 32));

test("characters the standard font cannot draw lose their accent or become ?", () => {
  assert.equal(drawable("Señal: año, café", latin), "Señal: año, café");
  // Ł has no accent to drop: it cannot be drawn.
  assert.equal(drawable("Łódź", latin), "?ódz");
  assert.equal(drawable("日本 🙂", latin), "?? ?");
  assert.equal(drawable("a\tb\u0007c", latin), "a    bc");
});

test("lines wrap at the width; a word too long is cut", () => {
  const measure = (value: string) => value.length;
  assert.deepEqual(wrapText("uno dos tres cuatro", measure, 8), ["uno dos", "tres", "cuatro"]);
  assert.deepEqual(wrapText("abcdefghijkl", measure, 5), ["abcde", "fghij", "kl"]);
  assert.deepEqual(wrapText("", measure, 5), [""]);
  for (const line of wrapText("palabra ".repeat(40), measure, 20))
    assert.ok(line.length <= 20, line);
});

test("a long message becomes a numbered multi-page PDF with its subject as title", async () => {
  const bytes = await messagePdf({
    subject: "Informe trimestral — versión final",
    from: { name: "Ana Pérez", address: "ana@prueba.test" },
    to: [{ name: "", address: "beto@prueba.test" }],
    cc: [{ name: "Carla", address: "carla@prueba.test" }],
    date: Date.UTC(2026, 11, 11, 9, 30),
    account: "ana@prueba.test",
    messageId: "<informe@prueba.test>",
    text: Array.from({ length: 200 }, (_, index) => `Línea ${index + 1} del informe.`).join("\n"),
    attachments: [{ name: "datos.xlsx", size: 5000 }],
    archivedAt: Date.UTC(2026, 11, 11, 10, 0),
  });
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString("latin1"), "%PDF-");
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 3, `pages: ${pdf.getPageCount()}`);
  assert.equal(pdf.getTitle(), "Informe trimestral — versión final");
  assert.equal(pdf.getCreator(), "Grafito");
});

test("a message without text or subject still makes a PDF", async () => {
  const pdf = await PDFDocument.load(
    await messagePdf({
      subject: "",
      from: { name: "", address: "x@prueba.test" },
      to: [],
      cc: [],
      date: 0,
      account: "x@prueba.test",
      messageId: "",
      text: "",
      attachments: [],
      archivedAt: 0,
    }),
  );
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(pdf.getTitle(), "(sin asunto)");
});
