import assert from "node:assert/strict";
import { test } from "node:test";
import { createDeflateRaw, deflateRawSync } from "node:zlib";
import { IMPORT_LIMITS, openZip, ZipError } from "../../src/server/imports/zip.ts";

/** The ZIP reader of uploads: bombs, names, encryption and ZIP64 are refused before harm. */

type Part = {
  name: string;
  data: Uint8Array;
  /** What the headers say it unpacks to; the reader must not believe it. */
  size?: number;
  stored?: boolean;
  flags?: number;
};

function zip(parts: Part[], end: { count?: number; zip64?: boolean } = {}): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const data = Buffer.from(part.data);
    const name = Buffer.from(part.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(part.flags ?? 0, 6);
    local.writeUInt16LE(part.stored ? 0 : 8, 8);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(part.flags ?? 0, 8);
    central.writeUInt16LE(part.stored ? 0 : 8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(part.size ?? 0, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const locator = Buffer.alloc(end.zip64 ? 20 : 0);
  if (end.zip64) locator.writeUInt32LE(0x07064b50, 0);
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(end.count ?? parts.length, 8);
  tail.writeUInt16LE(end.count ?? parts.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, locator, tail]));
}

const text = (value: string) => new TextEncoder().encode(value);
const packed = (raw: Uint8Array, name = "a.txt"): Part => ({
  name,
  data: deflateRawSync(raw),
  size: raw.length,
});
const refused = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof ZipError && message.test(error.message));

test("reads stored and deflated entries, and keeps a ZIP inside as a file", () => {
  const inner = zip([packed(new Uint8Array(1_000_000))]);
  const opened = openZip(
    zip([
      { name: "plano.txt", data: text("hola"), size: 4, stored: true },
      packed(text("año ñandú"), "dir/texto.txt"),
      { name: "dentro.zip", data: inner, size: inner.length, stored: true },
    ]),
  );
  assert.deepEqual(opened.names, ["plano.txt", "dir/texto.txt", "dentro.zip"]);
  assert.equal(new TextDecoder().decode(opened.read("plano.txt")!), "hola");
  assert.equal(new TextDecoder().decode(opened.read("dir/texto.txt")!), "año ñandú");
  assert.deepEqual(opened.read("dentro.zip"), inner);
  assert.equal(opened.read("otro.txt"), null);
});

test("a gigabyte of zeros is refused while inflating, whatever its header says", async () => {
  // Compressed in steps, so the test itself never holds the gigabyte.
  const deflate = createDeflateRaw({ level: 1 });
  const chunks: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => chunks.push(chunk));
  const block = Buffer.alloc(1024 * 1024);
  for (let index = 0; index < 1024; index += 1)
    if (!deflate.write(block)) await new Promise((done) => deflate.once("drain", done));
  await new Promise((done) => deflate.end(done));
  const data = new Uint8Array(Buffer.concat(chunks));
  for (const size of [1000, 1024 * 1024 * 1024]) {
    const opened = openZip(zip([{ name: "ceros.bin", data, size }]));
    const before = process.memoryUsage().rss;
    refused(() => opened.read("ceros.bin"), /descomprime en más de lo permitido/);
    assert.ok(process.memoryUsage().rss - before < IMPORT_LIMITS.unpacked + 64 * 1024 * 1024);
  }
});

test("a part that grows past the ratio is refused, as 42.zip's layers would be", () => {
  const zeros = new Uint8Array(20 * 1024 * 1024);
  const layer = zip([packed(zeros, "0.bin")]);
  const outer = openZip(zip([packed(layer, "1.zip")]));
  // The outer layer is a file; the inner one, if someone opened it, would not unpack.
  const inner = openZip(outer.read("1.zip")!);
  refused(() => inner.read("0.bin"), /veces su tamaño/);
});

test("the whole is counted as it unpacks, and too many entries are refused", () => {
  const noise = new Uint8Array(400 * 1024).map((_, index) => (index * 2_654_435_761) >>> 24);
  const limits = { ...IMPORT_LIMITS, unpacked: 1024 * 1024 };
  const opened = openZip(
    zip(["a", "b", "c"].map((name) => ({ name, data: noise, size: noise.length, stored: true }))),
    limits,
  );
  opened.read("a");
  opened.read("b");
  refused(() => opened.read("c"), /más de lo permitido/);
  // The same part read twice counts twice: overlapping entries cannot multiply it for free.
  const again = openZip(
    zip([{ name: "a", data: noise, size: noise.length, stored: true }]),
    limits,
  );
  again.read("a");
  again.read("a");
  refused(() => again.read("a"), /más de lo permitido/);
  const many = Array.from({ length: 4 }, (_, index) => packed(text("x"), `${index}.txt`));
  refused(() => openZip(zip(many), { ...IMPORT_LIMITS, entries: 3 }), /más de 3 archivos/);
});

test("names that climb out, are absolute or repeat are refused", () => {
  for (const name of ["../x", "a/../../x", "/etc/x", "C:/x", "a\\..\\x", "a\u0000b"])
    refused(() => openZip(zip([packed(text("x"), name)])), /nombre no permitido/);
  refused(() => openZip(zip([packed(text("x"), "a"), packed(text("y"), "a")])), /dos veces/);
  // A dot inside a name is not a climb.
  assert.deepEqual(openZip(zip([packed(text("x"), "a/..b/c..txt")])).names, ["a/..b/c..txt"]);
});

test("encrypted entries and ZIP64 are refused", () => {
  refused(() => openZip(zip([{ ...packed(text("x")), flags: 1 }])), /cifrados/);
  refused(() => openZip(zip([{ ...packed(text("x")), flags: 0x40 }])), /cifrados/);
  refused(() => openZip(zip([packed(text("x"))], { zip64: true })), /ZIP64/);
  refused(() => openZip(zip([packed(text("x"))], { count: 0xffff })), /ZIP64/);
  refused(() => openZip(zip([{ ...packed(text("x")), size: 0xffff_ffff }])), /ZIP64/);
});

test("a header that lies about the size, or a broken file, is refused", () => {
  refused(() => openZip(zip([{ ...packed(text("hola mundo")), size: 3 }])).read("a.txt"), /dañado/);
  refused(() => openZip(zip([{ ...packed(text("hola")), size: 400 }])).read("a.txt"), /dañado/);
  refused(() => openZip(text("no es un zip")), /no es un ZIP/);
  const broken = { name: "a.txt", data: text("basura"), size: 6 };
  refused(() => openZip(zip([broken])).read("a.txt"), /dañado/);
  const bytes = zip([packed(text("x"))]);
  // Method 12 is bzip2, which the reader does not inflate.
  new DataView(bytes.buffer).setUint16(bytes.length - 22 - 46 - 5 + 10, 12, true);
  refused(() => openZip(bytes).read("a.txt"), /compresión que no se admite/);
});
