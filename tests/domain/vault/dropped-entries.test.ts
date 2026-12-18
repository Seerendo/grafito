import assert from "node:assert/strict";
import test from "node:test";
import {
  droppedNothing,
  streamEntries,
  walkEntries,
  type DroppedEntry,
} from "../../../src/domain/vault/dropped-entries.ts";
import { NO_RULES } from "../../../src/domain/file-extensions.ts";
import { planBatch } from "../../../src/domain/vault/upload-batch.ts";

/** Reading a drop: unreadable parts are reported, the rest is kept. */

const file = (name: string, ok = true): DroppedEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (resolve, reject) => (ok ? resolve(new File(["x"], name)) : reject?.(new Error("no"))),
});

test("un fallo tardío al listar una carpeta conserva lo ya listado", async () => {
  let call = 0;
  const folder: DroppedEntry = {
    isFile: false,
    isDirectory: true,
    name: "Obra",
    createReader: () => ({
      readEntries: (ok, err) => {
        call += 1;
        if (call === 1) ok([file("a.pdf"), file("b.pdf", false)]);
        else err?.(new Error("listing failed"));
      },
    }),
  };
  const out = await walkEntries([folder]);
  assert.deepEqual(
    out.files.map((item) => item.relativePath),
    ["Obra/a.pdf"],
  );
  assert.deepEqual(out.unreadable, [
    { path: "Obra/b.pdf", kind: "file" },
    { path: "Obra", kind: "listing" },
  ]);
});

test("un archivo suelto ilegible no cuenta como soltar nada", async () => {
  const out = await walkEntries([file("x.txt", false)]);
  assert.equal(droppedNothing(out), false);
  assert.equal(droppedNothing({ files: [], folders: [] }), true);
});

test("un archivo ilegible llamado «…» y un listado fallido de su carpeta se informan los dos", async () => {
  let call = 0;
  const folder: DroppedEntry = {
    isFile: false,
    isDirectory: true,
    name: "Obra",
    createReader: () => ({
      readEntries: (ok, err) => {
        call += 1;
        if (call === 1) ok([file("…", false)]);
        else err?.(new Error("listing failed"));
      },
    }),
  };
  const out = await walkEntries([folder]);
  const entries = planBatch([], out.folders, NO_RULES, out.unreadable);
  const failed = entries.filter((entry) => entry.state === "failed");
  assert.equal(failed.length, 2);
  assert.ok(failed.some((entry) => /^No se pudo leer «…» del equipo/.test(entry.reason)));
  assert.ok(
    failed.some((entry) =>
      /^No se pudo leer todo el contenido de la carpeta «Obra»/.test(entry.reason),
    ),
  );
});

test("una carpeta grande se entrega por partes mientras se sigue leyendo", async () => {
  const names = ["a", "b", "c", "d", "e"].map((name) => `${name}.pdf`);
  let listed = false;
  const folder: DroppedEntry = {
    isFile: false,
    isDirectory: true,
    name: "Obra",
    createReader: () => ({
      readEntries: (ok) => {
        const batch = listed ? [] : names.map((name) => file(name));
        listed = true;
        ok(batch);
      },
    }),
  };
  const first = await streamEntries([folder], 2);
  assert.deepEqual(
    first.files.map((item) => item.relativePath),
    ["Obra/a.pdf", "Obra/b.pdf"],
  );
  assert.deepEqual(first.folders, ["Obra"]);
  assert.ok(first.more);
  const rest: string[] = [];
  for await (const piece of first.more) {
    assert.deepEqual(piece.folders, []);
    rest.push(...piece.files.map((item) => item.relativePath));
  }
  assert.deepEqual(rest, ["Obra/c.pdf", "Obra/d.pdf", "Obra/e.pdf"]);
  assert.equal(droppedNothing(first), false);
});

test("una carpeta pequeña llega entera, sin partes", async () => {
  const out = await streamEntries([file("x.pdf")], 2);
  assert.deepEqual(
    out.files.map((item) => item.relativePath),
    ["x.pdf"],
  );
  assert.equal(out.more, undefined);
});
