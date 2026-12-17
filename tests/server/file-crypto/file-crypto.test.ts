import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  type Manifest,
  openRange,
  plainSize,
  sealPart,
  storedSize,
} from "../../../src/server/file-crypto/file-format.ts";
import {
  localProvider,
  MasterKeyMissing,
  newFileKey,
  unwrapFileKey,
  wrapFileKey,
  WrongContext,
} from "../../../src/server/file-crypto/file-keys.ts";
import {
  createMasterKeys,
  InvalidRecoveryCode,
  readMasterKeys,
  readRecoveryCode,
  recoveryCode,
  rotateMasterKeys,
} from "../../../src/server/file-crypto/master-key-file.ts";
import {
  DamagedFile,
  HEADER,
  seal,
  SEGMENT,
  SegmentOpener,
  sealWith,
} from "../../../src/server/file-crypto/tink-stream.ts";

/** The encryption of files, before anything uses it (docs/adr/0001-file-encryption.md). */

const dir = mkdtempSync(join(tmpdir(), "grafito-file-crypto-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const pattern = (size: number) => Buffer.from(Uint8Array.from({ length: size }, (_, i) => i % 251));

type Vector = {
  segment: number;
  size: number;
  key: string;
  aad: string;
  header: string;
  sealedSize: number;
  sealedSha256: string;
};

const vectors = JSON.parse(
  readFileSync(new URL("./tink-vectors.json", import.meta.url), "utf8"),
) as Vector[];

test("cada byte coincide con el Tink oficial, y se vuelve a abrir", () => {
  assert.equal(vectors.length, 16);
  for (const item of vectors) {
    const key = Buffer.from(item.key, "hex");
    const aad = Buffer.from(item.aad, "hex");
    const header = Buffer.from(item.header, "hex");
    const plain = pattern(item.size);
    const sealed = sealWith(
      header.subarray(1, 33),
      header.subarray(33),
      key,
      aad,
      plain,
      item.segment,
    );
    const name = `${item.segment}/${item.size}`;
    assert.equal(sealed.byteLength, item.sealedSize, name);
    assert.equal(sha(sealed), item.sealedSha256, name);
    const opener = new SegmentOpener(key, aad, sealed.subarray(0, HEADER), item.size, item.segment);
    const pieces: Buffer[] = [];
    for (let at = HEADER, index = 0; at < sealed.byteLength; index += 1) {
      const next = Math.min((index + 1) * item.segment, sealed.byteLength);
      pieces.push(opener.open(index, sealed.subarray(at, next)));
      at = next;
    }
    assert.ok(Buffer.concat(pieces).equals(plain), name);
  }
});

/** A stored object; `reads` counts what is asked of the storage. */
function stored(object: Buffer, chunk = 10_000) {
  const reads: [number, number][] = [];
  return {
    reads,
    read: async function* (from: number, to: number) {
      reads.push([from, to]);
      for (let at = from; at < Math.min(to, object.byteLength); at += chunk)
        yield object.subarray(at, Math.min(at + chunk, to));
    },
  };
}

async function all(
  key: Uint8Array,
  manifest: Manifest,
  object: Buffer,
  start?: number,
  end?: number,
): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for await (const piece of openRange(key, manifest, stored(object).read, start, end))
    pieces.push(piece);
  return Buffer.concat(pieces);
}

const storageKey = "vault/ana/ñ 1";

function sample(parts: number[]) {
  const key = newFileKey();
  const plain = randomBytes(parts.reduce((a, b) => a + b, 0));
  let at = 0;
  const sealed = parts.map((size, index) => {
    const part = sealPart(key, storageKey, index, plain.subarray(at, at + size));
    at += size;
    return part;
  });
  const manifest: Manifest = { storageKey, parts };
  return { key, plain, sealed, object: Buffer.concat(sealed), manifest };
}

test("ida y vuelta con partes de cualquier tamaño, también vacío", async () => {
  for (const parts of [[0], [1], [65480], [65481], [200_000, 70_000, 5], [131_000, 131_001]]) {
    const { key, plain, object, manifest } = sample(parts);
    assert.equal(object.byteLength, storedSize(manifest));
    assert.equal(plainSize(manifest), plain.byteLength);
    assert.ok((await all(key, manifest, object)).equals(plain), String(parts));
  }
});

test("un rango devuelve lo mismo que cortar el archivo, sin leerlo entero", async () => {
  const { key, plain, object, manifest } = sample([300_000, 262_144, 99_999]);
  const size = plain.byteLength;
  const edges = [0, 1, 65_479, 65_480, 65_481, 299_999, 300_000, 300_001, 562_144, size - 1, size];
  for (const start of edges)
    for (const end of edges)
      if (start <= end)
        assert.ok(
          (await all(key, manifest, object, start, end)).equals(plain.subarray(start, end)),
          `${start}-${end}`,
        );
  for (let n = 0; n < 200; n += 1) {
    const [start, end] = [Math.random(), Math.random()]
      .map((x) => Math.floor(x * size))
      .sort((a, b) => a - b) as [number, number];
    assert.ok((await all(key, manifest, object, start, end)).equals(plain.subarray(start, end)));
  }
  const storage = stored(object);
  for await (const piece of openRange(key, manifest, storage.read, 200_000, 200_010))
    assert.ok(piece.equals(plain.subarray(200_000, 200_010)));
  const bytes = storage.reads.reduce((total, [from, to]) => total + to - from, 0);
  assert.equal(bytes, HEADER + SEGMENT);
  await assert.rejects(all(key, manifest, object, 0, size + 1), RangeError);
});

test("cada byte alterado se detecta", async () => {
  const { key, object, manifest } = sample([70_000, 30]);
  for (const at of [0, 1, 20, 35, 39, 40, 5000, 65_535, 65_536, object.byteLength - 1]) {
    const bad = Buffer.from(object);
    bad[at]! ^= 1;
    await assert.rejects(all(key, manifest, bad), DamagedFile, `byte ${at}`);
  }
});

test("segmentos cambiados de orden, repetidos o cortados se detectan", async () => {
  const { key, object, manifest } = sample([4 * SEGMENT]);
  const cut = (index: number) => object.subarray(index * SEGMENT, (index + 1) * SEGMENT);
  const tail = object.subarray(3 * SEGMENT);
  for (const bad of [
    Buffer.concat([cut(0), cut(2), cut(1), tail]),
    Buffer.concat([cut(0), cut(1), cut(1), tail]),
    object.subarray(0, 3 * SEGMENT),
    object.subarray(0, object.byteLength - 1),
    Buffer.alloc(0),
  ])
    await assert.rejects(all(key, manifest, bad), DamagedFile);
});

test("partes cambiadas, quitadas, añadidas o de otro archivo se detectan", async () => {
  const { key, sealed, object, manifest } = sample([1000, 1000, 1000]);
  const [a, b, c] = sealed as [Buffer, Buffer, Buffer];
  await assert.rejects(all(key, manifest, Buffer.concat([b, a, c])), DamagedFile);
  await assert.rejects(all(key, manifest, Buffer.concat([a, b])), DamagedFile);
  const elsewhere = { ...manifest, storageKey: "vault/ana/2" };
  await assert.rejects(all(key, elsewhere, object), DamagedFile);
  await assert.rejects(all(newFileKey(), manifest, object), DamagedFile);
  // The sizes are sealed with the file's key: pretending that a part never existed fails there.
  const provider = localProvider([readRecoveryCode(recoveryCode(randomBytes(32)))]);
  const sealedWith = { ...manifest, sha256: "ab".repeat(32) };
  const wrapped = await wrapFileKey(provider, key, sealedWith);
  for (const forged of [
    { sha256: "cd".repeat(32) },
    { parts: [1000, 1000] },
    { parts: [1000, 1000, 1000, 0] },
    { parts: [1000, 2000] },
    { storageKey: elsewhere.storageKey },
  ])
    await assert.rejects(
      unwrapFileKey(provider, wrapped, { ...sealedWith, ...forged }),
      WrongContext,
    );
  assert.deepEqual((await unwrapFileKey(provider, wrapped, sealedWith)).fileKey, key);
});

test("nada sale de un segmento dañado, y lo anterior sí", async () => {
  const { key, plain, object, manifest } = sample([3 * SEGMENT]);
  const bad = Buffer.from(object);
  bad[SEGMENT + 100]! ^= 1;
  const pieces: Buffer[] = [];
  await assert.rejects(async () => {
    for await (const piece of openRange(key, manifest, stored(bad).read)) pieces.push(piece);
  }, DamagedFile);
  assert.ok(Buffer.concat(pieces).equals(plain.subarray(0, 65_480)));
});

test("cerrar la lectura a la mitad cierra también la del almacén", async () => {
  const { key, object, manifest } = sample([5 * SEGMENT]);
  let closed = 0;
  const read = async function* (from: number, to: number) {
    try {
      for (let at = from; at < to; at += 1000) yield object.subarray(at, Math.min(at + 1000, to));
    } finally {
      closed += 1;
    }
  };
  for await (const piece of openRange(key, manifest, read)) {
    assert.ok(piece.byteLength);
    break;
  }
  assert.equal(closed, 1);
});

test("repetir una parte nunca repite la sal", () => {
  const key = newFileKey();
  const salts = new Set<string>();
  for (let n = 0; n < 1000; n += 1)
    salts.add(seal(key, Buffer.alloc(0), Buffer.from("x")).subarray(1, HEADER).toString("hex"));
  assert.equal(salts.size, 1000);
});

test("la clave maestra: rotar conserva lo anterior y quitarla no abre nada", async () => {
  const file = join(dir, "rotate", "keys");
  const first = createMasterKeys(file);
  const manifest = { storageKey, parts: [10], sha256: "ab".repeat(32) };
  const fileKey = newFileKey();
  const old = await wrapFileKey(localProvider(first), fileKey, manifest);
  const both = rotateMasterKeys(file);
  assert.equal(both.length, 2);
  assert.deepEqual(readMasterKeys(file), both);
  const opened = await unwrapFileKey(localProvider(both), old, manifest);
  assert.deepEqual(opened, { fileKey, stale: true });
  const renewed = await wrapFileKey(localProvider(both), opened.fileKey, manifest);
  const onlyNew = localProvider(both.slice(1));
  assert.deepEqual(await unwrapFileKey(onlyNew, renewed, manifest), { fileKey, stale: false });
  await assert.rejects(unwrapFileKey(onlyNew, old, manifest), MasterKeyMissing);
  assert.throws(() => localProvider([]), MasterKeyMissing);
  for (const bad of ["", "v1:a:b:c", renewed.slice(0, -1), renewed.replace("fk1", "fk2")])
    await assert.rejects(unwrapFileKey(onlyNew, bad, manifest), WrongContext);
  assert.ok(!renewed.includes(both[1]!.secret.toString("hex")));
});

test("el código de recuperación se puede copiar a mano y avisa de los errores", () => {
  const secret = randomBytes(32);
  const code = recoveryCode(secret);
  assert.deepEqual(
    readRecoveryCode(` ${code.toUpperCase().replace(/-/g, " - ")}\n`).secret,
    secret,
  );
  const digit = code.length - 20;
  const typo = code.slice(0, digit) + (code[digit] === "0" ? "1" : "0") + code.slice(digit + 1);
  for (const bad of ["", "grafito-mk1", typo, code.slice(0, -1), `${code}0`])
    assert.throws(() => readRecoveryCode(bad), InvalidRecoveryCode);
});

test("un archivo de claves vacío o dañado es un error, nunca otra clave", () => {
  for (const content of ["", "\n", "grafito-mk1-123\n"]) {
    const file = join(dir, "broken");
    writeFileSync(file, content);
    assert.throws(() => createMasterKeys(file), InvalidRecoveryCode);
    assert.throws(() => rotateMasterKeys(file), InvalidRecoveryCode);
    assert.equal(readFileSync(file, "utf8"), content);
  }
  assert.throws(() => readMasterKeys(join(dir, "none")), { code: "ENOENT" });
  assert.equal(existsSync(join(dir, "none")), false);
});

test("seis procesos a la vez acaban con la misma clave", async () => {
  const module = new URL("../../../src/server/file-crypto/master-key-file.ts", import.meta.url);
  for (let round = 0; round < 3; round += 1) {
    const file = join(dir, `race-${round}`, "keys");
    const code = `import { createMasterKeys } from ${JSON.stringify(pathToFileURL(fileURLToPath(module)).href)};
      console.log(createMasterKeys(${JSON.stringify(file)}).map((key) => key.id).join());`;
    const ids = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const { stdout } = await promisify(execFile)(process.execPath, [
          "--experimental-strip-types",
          "--no-warnings",
          "--input-type=module",
          "-e",
          code,
        ]);
        return stdout.trim();
      }),
    );
    assert.equal(new Set(ids).size, 1);
    assert.match(ids[0]!, /^[0-9a-f]{16}$/);
    // No drafts left with a key inside.
    assert.deepEqual(readdirSync(join(dir, `race-${round}`)), ["keys"]);
  }
});
