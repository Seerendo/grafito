import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  completeSpanish,
  excalidrawSpanish,
  isExcalidrawSpanish,
} from "../../src/domain/i18n/excalidraw-es.ts";

/** Against the files of the installed version: updating Excalidraw may move them. */

type Words = { [key: string]: string | Words };
const folder = join(process.cwd(), "node_modules/@excalidraw/excalidraw/dist/prod");
const file = (language: string) =>
  join(
    folder,
    "locales",
    readdirSync(join(folder, "locales")).find((name) => name.startsWith(`${language}-`))!,
  );
const temporary = mkdtempSync(join(tmpdir(), "grafito-es-"));
after(() => rmSync(temporary, { recursive: true, force: true }));

async function load(code: string, name: string): Promise<Words> {
  const path = join(temporary, `${name}.mjs`);
  // Its shared pieces stay where they are.
  writeFileSync(path, code.replaceAll('"../', `"${pathToFileURL(folder).href}/`));
  return ((await import(pathToFileURL(path).href)) as { default: Words }).default;
}

const flat = (words: Words, before = ""): [string, string][] =>
  Object.entries(words).flatMap(([key, value]): [string, string][] =>
    typeof value === "string" ? [[before + key, value]] : flat(value, `${before}${key}.`),
  );

test("el español de Excalidraw se completa sin cambiar lo que ya dice", async () => {
  assert.equal(isExcalidrawSpanish(file("es-ES")), true);
  assert.equal(isExcalidrawSpanish(file("en")), false);
  const code = readFileSync(file("es-ES"), "utf8");
  const before = new Map(flat(await load(code, "before")));
  const now = new Map(flat(await load(completeSpanish(code), "now")));
  const ours = new Map(flat(excalidrawSpanish));
  assert.equal(now.get("labels.arrowtypes"), "Tipo de flecha");
  for (const [key, value] of now) assert.equal(value, before.get(key) || ours.get(key) || "", key);
});

test("cada texto nuestro existe en Excalidraw, con sus mismas variables", async () => {
  const english = new Map(flat(await load(readFileSync(file("en"), "utf8"), "en")));
  const marks = (text: string) => (text.match(/\{\{\w+\}\}|<\/?\w+>/g) ?? []).sort();
  for (const [key, value] of flat(excalidrawSpanish)) {
    assert.ok(english.has(key), `Excalidraw no tiene ${key}`);
    assert.deepEqual(marks(value), marks(english.get(key)!), key);
  }
});
