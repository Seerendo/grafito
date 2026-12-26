import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  inspectPreview,
  PREFIX,
  previewKey,
  readPrefix,
} from "../../../src/domain/vault/quick-preview.ts";

const bytes = await readFile(new URL("../../../src/app/quick-preview.wasm", import.meta.url));
const module = new WebAssembly.Module(Uint8Array.from(bytes));
const instance = new WebAssembly.Instance(module);
const encode = (s: string) => new TextEncoder().encode(s);

test("el módulo compilado de Rust reconoce firmas y no requiere funciones del sistema", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(inspectPreview(instance, encode("%PDF-1.7\n")).kind, "pdf");
  assert.equal(inspectPreview(instance, encode("GIF89a")).kind, "image");
  assert.equal(inspectPreview(instance, encode("RIFF....WAVE")).kind, "audio");
  assert.equal(inspectPreview(instance, encode("....ftypisom")).kind, "video");
  assert.equal(inspectPreview(instance, encode("PK\x03\x04")).kind, "unknown");
  assert.equal(inspectPreview(instance, new Uint8Array([0xfe, 0])).kind, "unknown");
  assert.equal((instance.exports.inspect as (size: number) => number)(PREFIX + 1), 0);
});

test("texto plano sin recortar UTF-8 ni interpretar HTML", () => {
  const text = "<script>hola</script>\nEcuador 🪶";
  assert.deepEqual(inspectPreview(instance, encode(text)), {
    kind: "text",
    text,
    truncated: false,
  });
  const limit = "a".repeat(PREFIX - 2);
  assert.deepEqual(inspectPreview(instance, encode(limit + "🪶")), {
    kind: "text",
    text: limit,
    truncated: true,
  });
  assert.deepEqual(inspectPreview(instance, encode("x\n".repeat(600))), {
    kind: "text",
    text: "x\n".repeat(400),
    truncated: true,
  });
});

test("si el servidor ignora Range se interrumpe la lectura al llegar a 64 KiB", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(PREFIX - 1).fill(65));
    },
    cancel() {
      cancelled = true;
    },
  });
  const data = await readPrefix(new Response(stream));
  assert.equal(cancelled, true);
  assert.equal(data.length, PREFIX);
  assert.equal(data[PREFIX - 1], 65);
  await assert.rejects(readPrefix(new Response("denegado", { status: 403 })));
});

test("Espacio en una selección simple y sin modificadores, nunca en grupos, carpetas o composición", () => {
  const space = {
    key: " ",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
  };
  assert.equal(previewKey(space, ["doc:1"]), "1");
  assert.equal(previewKey({ ...space, key: "Enter" }, ["doc:1"]), null);
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey", "isComposing"]) {
    assert.equal(previewKey({ ...space, [modifier]: true }, ["doc:1"]), null);
  }
  assert.equal(previewKey(space, ["port:1"]), null);
  assert.equal(previewKey(space, ["doc:1", "doc:2"]), null);
  assert.equal(previewKey(space, []), null);
});
