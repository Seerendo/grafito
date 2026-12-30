import { test } from "node:test";
import assert from "node:assert/strict";
import { joinPages, type PageRange } from "../../../src/domain/vault/pdf-text.ts";
import { excerpt, passageWindows, WINDOW, MAX_SPANS } from "../../../src/domain/vault/passages.ts";

test("la paginación respeta hojas vacías y no asigna a un PDF sus datos adjuntos", () => {
  const pages: PageRange[] = [];
  const text =
    joinPages(["   🦟\u0000 portada   ", "", "  \n  ", "EpideMiología rural"], pages, true) +
    "\nMetadatos";
  const windows = passageWindows(text, pages);
  assert.deepEqual(
    windows.map((w) => w.page),
    [1, 4, undefined],
  );
  for (const w of windows)
    assert.equal([...text].slice(w.pos - 1, w.pos - 1 + w.span).join(""), w.text);
  assert.deepEqual(excerpt(windows[1]!.text, ["epidemiologia"], 4, true), {
    before: "",
    match: "EpideMiología",
    after: " rural",
    page: 4,
    ocr: true,
  });
});

test("cada posición recupera literalmente el pasaje, incluso con emoji y sin espacios", () => {
  for (const text of [
    "🦟a".repeat(678),
    ("Estudio de campo. ".repeat(72) + "\n\n").repeat(4) + "Final",
    "á   palabra ".repeat(150),
  ]) {
    const rows = passageWindows(text, null);
    assert.ok(rows.length > 1);
    const points = [...text];
    let previous = 0;
    for (const r of rows) {
      assert.ok(r.span > 0 && r.span <= WINDOW);
      assert.equal(points.slice(r.pos - 1, r.pos - 1 + r.span).join(""), r.text);
      assert.equal(
        points
          .slice(previous, r.pos - 1)
          .join("")
          .trim(),
        "",
      );
      previous = r.pos - 1 + r.span;
    }
    assert.equal(points.slice(previous).join("").trim(), "");
  }
  assert.deepEqual(passageWindows("  ", null), []);
});

test("las páginas muy cortas conservan el final y los recortes no inventan páginas", () => {
  const pages: PageRange[] = [];
  const text = joinPages(
    Array.from({ length: MAX_SPANS + 60 }, (_, i) => "página " + i),
    pages,
  );
  const rows = passageWindows(text, pages);
  assert.equal(rows.length, MAX_SPANS);
  assert.equal(rows.at(-1)?.page, pages.length);
  assert.equal(passageWindows(text.slice(0, 5), pages).length, 1);
  const hit = excerpt("terapia en edad pediátrica", []);
  assert.equal(hit?.match, "terapia en edad pediátrica");
  assert.ok(!hit?.page);
});

test("la cita conserva el tramo más preciso sin inventar una coincidencia", () => {
  const quote = excerpt("Vigilancia. Seguimiento y control. Vigilancia epidemiológica de Loja.", [
    "vigilancia",
    "epidemiologica",
  ]);
  assert.equal(quote?.match, "Vigilancia epidemiológica");
  assert.equal(excerpt("Portada", ["epidemiologia"]), undefined);
});
