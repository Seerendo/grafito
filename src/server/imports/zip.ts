import { inflateRawSync } from "node:zlib";

/**
 * A ZIP that someone uploaded, read without trusting it. The central directory is checked whole
 * before anything is inflated, and what each entry unpacks to is counted as it inflates: the sizes
 * the headers declare are written by whoever made the file. Nothing found inside is opened again,
 * so a ZIP within a ZIP stays a file. Relative imports permit Node tests.
 */

export type ZipLimits = {
  entries: number;
  /** Bytes all reads together may unpack to. */
  unpacked: number;
  /** Bytes one entry may unpack to. */
  entry: number;
  /** How many times its compressed size an entry may grow. */
  ratio: number;
};

export const IMPORT_LIMITS: ZipLimits = {
  entries: 10_000,
  unpacked: 200 * 1024 * 1024,
  entry: 200 * 1024 * 1024,
  ratio: 100,
};

/** Below this an entry cannot be a bomb, and short XML parts compress far beyond any ratio. */
const SMALL = 64 * 1024;

/** A file refused for what it is; the message is for the person who sent it. */
export class ZipError extends Error {}

export type Zip = {
  names: readonly string[];
  /** The bytes of an entry, or null when there is no such entry. */
  read: (name: string) => Uint8Array | null;
};

type Entry = { method: number; compressed: number; size: number; offset: number };

const END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const FULL16 = 0xffff;
const FULL32 = 0xffff_ffff;

/** Absolute, drive-letter, backslash and `..` names could be written outside a folder later. */
function unsafeName(name: string): boolean {
  return (
    name === "" ||
    // A control character in a name is never written by a real archiver.
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\\]/.test(name) ||
    name.startsWith("/") ||
    /^[a-z]:/i.test(name) ||
    name.split("/").includes("..")
  );
}

export function openZip(bytes: Uint8Array, limits: ZipLimits = IMPORT_LIMITS): Zip {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  // The end record sits in the last 64 KB, after a comment of at most 65,535 bytes.
  for (let at = bytes.byteLength - 22; at >= Math.max(0, bytes.byteLength - 65_557); at -= 1)
    if (view.getUint32(at, true) === END) {
      end = at;
      break;
    }
  if (end < 0) throw new ZipError("El archivo no es un ZIP o está dañado.");
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  if (
    (end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR) ||
    count === FULL16 ||
    cursor === FULL32
  )
    throw new ZipError("El ZIP usa el formato ZIP64, que no se admite.");
  if (count > limits.entries)
    throw new ZipError(`El ZIP tiene más de ${limits.entries.toLocaleString("es")} archivos.`);
  const entries = new Map<string, Entry>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== CENTRAL)
      throw new ZipError("El archivo no es un ZIP o está dañado.");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const offset = view.getUint32(cursor + 42, true);
    // Bit 0 is classic encryption, bit 6 strong encryption, and 99 is AES.
    if (flags & 0x41 || method === 99)
      throw new ZipError("El ZIP tiene archivos cifrados, que no se pueden leer.");
    if (compressed === FULL32 || size === FULL32 || offset === FULL32)
      throw new ZipError("El ZIP usa el formato ZIP64, que no se admite.");
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    } catch {
      throw new ZipError("El ZIP tiene un nombre de archivo que no se puede leer.");
    }
    if (unsafeName(name)) throw new ZipError(`El ZIP tiene un nombre no permitido: «${name}».`);
    if (entries.has(name)) throw new ZipError(`El ZIP tiene dos veces «${name}».`);
    entries.set(name, { method, compressed, size, offset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  let left = limits.unpacked;
  const tooBig = () =>
    new ZipError(
      `El ZIP se descomprime en más de lo permitido (${Math.round(limits.unpacked / 1024 / 1024)} MB, o ${limits.ratio} veces su tamaño).`,
    );
  return {
    names: [...entries.keys()],
    read(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const at = entry.offset;
      if (at + 30 > bytes.byteLength || view.getUint32(at, true) !== LOCAL)
        throw new ZipError(`«${name}» está dañado dentro del ZIP.`);
      const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
      if (start + entry.compressed > bytes.byteLength)
        throw new ZipError(`«${name}» está dañado dentro del ZIP.`);
      const data = bytes.subarray(start, start + entry.compressed);
      const most = Math.min(left, limits.entry, Math.max(SMALL, entry.compressed * limits.ratio));
      let out: Uint8Array;
      if (entry.method === 0) out = data;
      else if (entry.method === 8) {
        try {
          // Inflating stops at `most`: past it zlib throws instead of filling memory.
          out = inflateRawSync(data, { maxOutputLength: Math.max(1, most) });
        } catch (error) {
          if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
          throw new ZipError(`«${name}» está dañado dentro del ZIP.`);
        }
      } else throw new ZipError(`«${name}» usa una compresión que no se admite.`);
      if (out.length > most) throw tooBig();
      if (out.length !== entry.size) throw new ZipError(`«${name}» está dañado dentro del ZIP.`);
      left -= out.length;
      return out;
    },
  };
}
