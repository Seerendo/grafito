import assert from "node:assert/strict";
import test from "node:test";
import {
  droppedNothing,
  walkEntries,
  type DroppedEntry,
} from "../../../src/domain/vault/dropped-entries.ts";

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
  assert.deepEqual(out.unreadable, ["Obra/b.pdf", "Obra/…"]);
});

test("un archivo suelto ilegible no cuenta como soltar nada", async () => {
  const out = await walkEntries([file("x.txt", false)]);
  assert.equal(droppedNothing(out), false);
  assert.equal(droppedNothing({ files: [], folders: [] }), true);
});
