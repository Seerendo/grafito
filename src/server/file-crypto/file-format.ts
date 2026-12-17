import {
  DamagedFile,
  HEADER,
  plainStart,
  seal,
  sealedRange,
  sealedSize,
  SEGMENT,
  SegmentOpener,
} from "./tink-stream.ts";

/**
 * Format 1 of an encrypted file (docs/adr/0001-file-encryption.md): its parts one after another,
 * each a complete Tink stream bound to the file's storage key and to its place. The sizes of the
 * parts travel authenticated with the file's key (file-keys.ts), so a missing or extra part shows.
 */

export const FORMAT = 1;

export type Manifest = { storageKey: string; parts: number[] };

/** What a file key is sealed together with; sha256 is the plain contents', in hexadecimal. */
export type SealedManifest = Manifest & { sha256: string };

/** Reads encrypted bytes [from, to) of the stored object. */
export type ReadSealed = (
  from: number,
  to: number,
) => Promise<AsyncIterable<Uint8Array>> | AsyncIterable<Uint8Array>;

function sized(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([size, bytes]);
}

function number(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Tamaño no válido.");
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

function partContext(storageKey: string, index: number): Buffer {
  return Buffer.concat([
    sized("grafito-file-part"),
    Buffer.from([FORMAT]),
    sized(storageKey),
    number(index),
  ]);
}

/** Unambiguous: every field has its size before it or a fixed one. */
export function manifestContext(manifest: SealedManifest): Buffer {
  return Buffer.concat([
    sized("grafito-file-key"),
    Buffer.from([FORMAT]),
    sized(manifest.storageKey),
    number(manifest.parts.length),
    ...manifest.parts.map(number),
    sized(manifest.sha256),
  ]);
}

/** For a file key while its upload is in progress: never accepted as a finished file. */
export function uploadContext(storageKey: string): Buffer {
  return Buffer.concat([sized("grafito-file-upload"), Buffer.from([FORMAT]), sized(storageKey)]);
}

export function plainSize(manifest: Manifest): number {
  return manifest.parts.reduce((total, size) => total + size, 0);
}

export function storedSize(manifest: Manifest): number {
  return manifest.parts.reduce((total, size) => total + sealedSize(size), 0);
}

/** Encrypt part `index` (from zero). Parts may go in any order, at once, and be repeated. */
export function sealPart(
  key: Uint8Array,
  storageKey: string,
  index: number,
  plain: Uint8Array,
): Buffer {
  return seal(key, partContext(storageKey, index), plain);
}

/** Regroups what the storage sends, in pieces of any size, into exact blocks. */
class Blocks {
  #source: AsyncIterator<Uint8Array>;
  #held: Uint8Array[] = [];
  #size = 0;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  async take(size: number): Promise<Uint8Array> {
    while (this.#size < size) {
      const next = await this.#source.next();
      if (next.done) throw new DamagedFile();
      if (next.value.byteLength === 0) continue;
      this.#held.push(next.value);
      this.#size += next.value.byteLength;
    }
    const all = this.#held.length === 1 ? this.#held[0]! : Buffer.concat(this.#held);
    this.#held = [all.subarray(size)];
    this.#size -= size;
    return all.subarray(0, size);
  }

  async close(): Promise<void> {
    await this.#source.return?.();
  }
}

/**
 * The plain bytes [start, end) of a file, a segment at a time. A damaged segment stops the
 * reading with DamagedFile; what came before it had been checked.
 */
export async function* openRange(
  key: Uint8Array,
  manifest: Manifest,
  read: ReadSealed,
  start = 0,
  end = plainSize(manifest),
): AsyncGenerator<Buffer> {
  if (start < 0 || end > plainSize(manifest) || start > end)
    throw new RangeError("Rango no válido.");
  let plainAt = 0;
  let sealedAt = 0;
  for (const [index, size] of manifest.parts.entries()) {
    const from = Math.max(start, plainAt) - plainAt;
    const to = Math.min(end, plainAt + size) - plainAt;
    // An empty file is read too: its only segment proves that it is empty.
    const wanted = from < to || (size === 0 && start === end);
    if (wanted) {
      const range = sealedRange(size, from, to);
      // From the start of the part, its header and its segments come in a single read.
      const together = range.first === 0;
      let blocks = new Blocks(await read(sealedAt, sealedAt + (together ? range.to : HEADER)));
      try {
        const opener = new SegmentOpener(
          key,
          partContext(manifest.storageKey, index),
          await blocks.take(HEADER),
          size,
        );
        if (!together) {
          await blocks.close();
          blocks = new Blocks(await read(sealedAt + range.from, sealedAt + range.to));
        }
        let at = range.from;
        for (let segment = range.first; at < range.to; segment += 1) {
          const next = Math.min((segment + 1) * SEGMENT, range.to);
          const plain = opener.open(segment, await blocks.take(next - at));
          const first = plainStart(segment);
          const piece = plain.subarray(Math.max(0, from - first), Math.max(0, to - first));
          if (piece.byteLength) yield piece;
          at = next;
        }
      } finally {
        await blocks.close();
      }
    }
    plainAt += size;
    sealedAt += sealedSize(size);
  }
}
