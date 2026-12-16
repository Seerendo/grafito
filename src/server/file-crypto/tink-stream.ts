import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Tink's AES256-GCM-HKDF streaming AEAD, over node:crypto (there is no official Tink for Node).
 * Specification: https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming
 * Checked both ways against the official library: tests/server/file-crypto/vectors.py.
 *
 *   header  = length (1) | salt (32) | nonce prefix (7)
 *   segment = AES-256-GCM(HKDF-SHA256(key, salt, info = aad), prefix | number (4) | last (1))
 *
 * The header takes the first 40 bytes of the first segment. The number and the last mark in each
 * nonce are what detect segments moved, repeated or missing.
 */

export const HEADER = 40;
export const TAG = 16;
/** Encrypted size of a segment: what has to be read and checked to return a single byte. */
export const SEGMENT = 64 * 1024;

const SALT = 32;
const PREFIX = 7;

export class DamagedFile extends Error {
  constructor() {
    super("El archivo cifrado está dañado o no corresponde a este documento.");
  }
}

/** Plain bytes before segment `index`. */
export function plainStart(index: number, segment = SEGMENT): number {
  return index === 0 ? 0 : index * (segment - TAG) - HEADER;
}

function segmentOf(offset: number, segment: number): number {
  return Math.floor((offset + HEADER) / (segment - TAG));
}

/** An empty stream still has one segment, which proves that it is empty. */
function segmentCount(plain: number, segment: number): number {
  return plain === 0 ? 1 : segmentOf(plain - 1, segment) + 1;
}

export function sealedSize(plain: number, segment = SEGMENT): number {
  return HEADER + plain + segmentCount(plain, segment) * TAG;
}

/** The encrypted bytes that hold plain bytes [start, end), besides the header. */
export function sealedRange(
  plain: number,
  start: number,
  end: number,
  segment = SEGMENT,
): { first: number; from: number; to: number } {
  const first = segmentOf(start, segment);
  const last = segmentOf(Math.max(start, end - 1), segment);
  return {
    first,
    from: first === 0 ? HEADER : first * segment,
    to: Math.min((last + 1) * segment, sealedSize(plain, segment)),
  };
}

function derive(key: Uint8Array, salt: Uint8Array, aad: Uint8Array): Buffer {
  if (key.byteLength !== 32) throw new Error("La clave debe tener 32 bytes.");
  return Buffer.from(hkdfSync("sha256", key, salt, aad, 32));
}

function nonce(prefix: Uint8Array, index: number, last: boolean): Buffer {
  const iv = Buffer.alloc(12);
  iv.set(prefix, 0);
  iv.writeUInt32BE(index, PREFIX);
  iv[11] = last ? 1 : 0;
  return iv;
}

/** Only for seal() and for reproducing official vectors: a salt must never be used twice. */
export function sealWith(
  salt: Uint8Array,
  prefix: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array,
  plain: Uint8Array,
  segment = SEGMENT,
): Buffer {
  const derived = derive(key, salt, aad);
  const out = Buffer.allocUnsafe(sealedSize(plain.byteLength, segment));
  out[0] = HEADER;
  out.set(salt, 1);
  out.set(prefix, 1 + SALT);
  let at = HEADER;
  const count = segmentCount(plain.byteLength, segment);
  for (let index = 0; index < count; index += 1) {
    const last = index === count - 1;
    const cipher = createCipheriv("aes-256-gcm", derived, nonce(prefix, index, last), {
      authTagLength: TAG,
    });
    const body = cipher.update(
      plain.subarray(
        plainStart(index, segment),
        last ? plain.byteLength : plainStart(index + 1, segment),
      ),
    );
    out.set(body, at);
    at += body.byteLength;
    cipher.final();
    out.set(cipher.getAuthTag(), at);
    at += TAG;
  }
  derived.fill(0);
  return out;
}

/** A complete stream. Each call takes a new salt, so sealing twice never repeats a nonce. */
export function seal(
  key: Uint8Array,
  aad: Uint8Array,
  plain: Uint8Array,
  segment = SEGMENT,
): Buffer {
  return sealWith(randomBytes(SALT), randomBytes(PREFIX), key, aad, plain, segment);
}

/** Opens the segments of one stream, in any order. Nothing leaves here before its tag is checked. */
export class SegmentOpener {
  readonly #key: Buffer;
  readonly #prefix: Buffer;
  readonly #count: number;

  /** `plain` is the size the stream must have, from a source the storage cannot change. */
  constructor(
    key: Uint8Array,
    aad: Uint8Array,
    header: Uint8Array,
    plain: number,
    segment = SEGMENT,
  ) {
    if (header.byteLength !== HEADER || header[0] !== HEADER) throw new DamagedFile();
    this.#key = derive(key, header.subarray(1, 1 + SALT), aad);
    this.#prefix = Buffer.from(header.subarray(1 + SALT));
    this.#count = segmentCount(plain, segment);
  }

  open(index: number, sealed: Uint8Array): Buffer {
    if (index >= this.#count || sealed.byteLength < TAG) throw new DamagedFile();
    const body = sealed.byteLength - TAG;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.#key,
      nonce(this.#prefix, index, index === this.#count - 1),
      { authTagLength: TAG },
    );
    decipher.setAuthTag(sealed.subarray(body));
    const plain = decipher.update(sealed.subarray(0, body));
    try {
      decipher.final();
    } catch {
      plain.fill(0);
      throw new DamagedFile();
    }
    return plain;
  }
}
