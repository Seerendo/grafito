import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGNATURE_LABEL, signatureLayout, wrapText } from "../../src/domain/signature-layout.ts";

/** A monospace stand-in: every character is 0.6 of the size wide (bold 0.65). */
const measure = {
  regular: (text: string, size: number) => text.length * size * 0.6,
  bold: (text: string, size: number) => text.length * size * 0.65,
};

function inside(width: number, height: number, name: string) {
  const layout = signatureLayout(width, height, name, measure);
  for (const line of layout.lines) {
    const lineWidth = (line.bold ? measure.bold : measure.regular)(line.text, line.size);
    assert.ok(line.x + lineWidth <= width + 0.01, `"${line.text}" fits across ${width}`);
    assert.ok(line.y >= 0 && line.y + line.size <= height + 0.01, `"${line.text}" fits down`);
  }
  assert.ok(layout.qr.x + layout.qr.size <= layout.lines[0]!.x, "the QR is left of the text");
  assert.ok(layout.qr.y >= 0 && layout.qr.y + layout.qr.size <= height + 0.01);
  return layout;
}

test("la etiqueta y el nombre completos caben, en mayúsculas y sin cortarse", () => {
  const layout = inside(170, 55, "Roddy Andres Andrade Molina");
  const label = layout.lines.filter((line) => !line.bold).map((line) => line.text);
  const name = layout.lines.filter((line) => line.bold).map((line) => line.text);
  assert.equal(label.join(" "), SIGNATURE_LABEL);
  assert.equal(name.join(" "), "RODDY ANDRES ANDRADE MOLINA");
  assert.ok(name.length >= 2, "a long name wraps over lines");
});

test("el nombre va en negrita y más grande que la etiqueta", () => {
  const layout = inside(200, 60, "Ana Pérez");
  const label = layout.lines.find((line) => !line.bold)!;
  const name = layout.lines.find((line) => line.bold)!;
  assert.ok(name.size > label.size);
  assert.ok(name.y < label.y, "the name is under the label");
  assert.equal(name.text, "ANA PÉREZ");
});

test("en un recuadro pequeño o alargado todo sigue dentro", () => {
  inside(60, 20, "Roddy Andres Andrade Molina");
  inside(400, 30, "Roddy Andres Andrade Molina");
  inside(90, 120, "Roddy Andres Andrade Molina");
});

test("una palabra más ancha que la línea se parte en vez de salirse", () => {
  const lines = wrapText("SUPERCALIFRAGILISTICO", 30, 10, measure.regular);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(measure.regular(line, 10) <= 30);
  assert.equal(lines.join(""), "SUPERCALIFRAGILISTICO");
});
