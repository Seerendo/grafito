/**
 * The encryption of the chat, with what browsers and Node bring (Web Crypto). Each person has a
 * P-256 key; each conversation, an AES-256 key closed for every one of them, that changes when
 * somebody leaves. The private key of a person is kept on the server closed with their recovery
 * code, which has more than enough letters not to be guessed.
 */

/** The key of a conversation as it is kept for somebody. */
export type SealedKey = { conversationId: string; epoch: number; wrapped: string };
export type NewKey = { userId: string; publicKey: string; epoch: number; wrapped: string };
export type KeyState = {
  /** The number of the key in use; 0, it is not encrypted. */
  epoch: number;
  /** Somebody left: the next message needs a new key. */
  stale: boolean;
  /** The reader's own. */
  keys: SealedKey[];
  /** Those who have a key. */
  people: { userId: string; name: string; publicKey: string }[];
  /** The names of those who do not have one yet. */
  waiting: string[];
  /** Keys that somebody should have and does not. */
  missing: { userId: string; publicKey: string; epoch: number }[];
};

/** A closed text is longer than what it says. */
export const MAX_SEALED = 48_000;

type Bytes = Uint8Array<ArrayBuffer>;

const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const POINT = 65;
const IV = 12;
const text = new TextEncoder();

export function toBase64(bytes: Uint8Array): string {
  let raw = "";
  for (let at = 0; at < bytes.length; at += 8192)
    raw += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(raw);
}

export const fromBase64 = (value: string): Bytes =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

const random = (size: number): Bytes => crypto.getRandomValues(new Uint8Array(size));

const join = (...parts: Uint8Array[]): Bytes => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

const aes = (raw: Bytes) =>
  crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

async function derive(secret: Bytes, salt: Bytes, purpose: string): Promise<CryptoKey> {
  const from = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: text.encode(`grafito-chat:${purpose}`) },
    from,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Closed with `key`; `about` is not hidden, but it only opens saying the same. */
async function close(key: CryptoKey, what: Bytes, about: string): Promise<Bytes> {
  const iv = random(IV);
  const closed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: text.encode(about) },
    key,
    what,
  );
  return join(iv, new Uint8Array(closed));
}

async function open(key: CryptoKey, closed: Bytes, about: string): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: closed.subarray(0, IV), additionalData: text.encode(about) },
      key,
      closed.subarray(IV),
    ),
  );
}

// ── A person's key ───────────────────────────────────────────────────────────

export type Pair = { privateKey: CryptoKey; publicKey: string };

export async function makePair(): Promise<Pair> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: toBase64(raw) };
}

/** Without those that look alike (I, L, O, U). */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE = 28;

/** 28 letters of 32: 140 bits. */
export const makeCode = (): string =>
  Array.from(random(CODE), (byte) => LETTERS[byte & 31])
    .join("")
    .replace(/(.{4})(?=.)/g, "$1-");

/** The code as it was typed, or empty when it cannot be one. */
export function readCode(typed: string): string {
  const code = typed.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replaceAll("O", "0");
  return code.length === CODE && [...code].every((letter) => LETTERS.includes(letter)) ? code : "";
}

/** The private key closed with a recovery code. */
export async function backUp({ privateKey, publicKey }: Pair, code: string): Promise<string> {
  const salt = random(16);
  const key = await derive(text.encode(readCode(code)), salt, "recovery");
  const raw = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
  return toBase64(join(salt, await close(key, raw, publicKey)));
}

/** The key back, or null when the code is not the one. */
export async function restore(
  backup: string,
  publicKey: string,
  typed: string,
): Promise<Pair | null> {
  const code = readCode(typed);
  if (!code) return null;
  try {
    const all = fromBase64(backup);
    const key = await derive(text.encode(code), all.slice(0, 16), "recovery");
    const raw = await open(key, all.slice(16), publicKey);
    const privateKey = await crypto.subtle.importKey("pkcs8", raw, CURVE, true, ["deriveBits"]);
    return { privateKey, publicKey };
  } catch {
    return null;
  }
}

// ── The key of a conversation ────────────────────────────────────────────────

export const makeKey = (): Bytes => random(32);

const place = (conversationId: string, epoch: number, publicKey: string) =>
  `key:${conversationId}:${epoch}:${publicKey}`;

async function shared(mine: CryptoKey, theirs: string): Promise<Bytes> {
  const point = await crypto.subtle.importKey("raw", fromBase64(theirs), CURVE, false, []);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: point }, mine, 256));
}

/**
 * A copy without who gave it: a point, and the key closed. Whoever has the public keys can make one,
 * the server too. They are still read, and given of a key that came like that.
 */
const UNSIGNED = POINT + IV + 32 + 16;
export const isUnsigned = (wrapped: string) => wrapped.length <= Math.ceil(UNSIGNED / 3) * 4;

/**
 * The key of a conversation closed for whoever has the private half of `publicKey`. With `from`
 * nobody else could have made it: it takes the private half of one of the two.
 */
export async function wrap(
  raw: Bytes,
  publicKey: string,
  conversationId: string,
  epoch: number,
  from: Pair | null,
): Promise<string> {
  const once = await makePair();
  const point = fromBase64(once.publicKey);
  const secret = await shared(once.privateKey, publicKey);
  const about = place(conversationId, epoch, publicKey);
  if (!from)
    return toBase64(join(point, await close(await derive(secret, point, "key"), raw, about)));
  const both = join(secret, await shared(from.privateKey, publicKey));
  const key = await derive(both, point, "key-from");
  return toBase64(
    join(
      point,
      fromBase64(from.publicKey),
      await close(key, raw, `${about}:from:${from.publicKey}`),
    ),
  );
}

/** `from`: the public key of whoever closed it, or null when anybody could have. */
export async function unwrap(
  { conversationId, epoch, wrapped }: SealedKey,
  pair: Pair,
): Promise<{ raw: Bytes; from: string | null }> {
  const all = fromBase64(wrapped);
  const point = all.slice(0, POINT);
  const secret = await shared(pair.privateKey, toBase64(point));
  const about = place(conversationId, epoch, pair.publicKey);
  if (isUnsigned(wrapped))
    return {
      raw: await open(await derive(secret, point, "key"), all.slice(POINT), about),
      from: null,
    };
  const from = toBase64(all.slice(POINT, 2 * POINT));
  const key = await derive(join(secret, await shared(pair.privateKey, from)), point, "key-from");
  return { raw: await open(key, all.slice(2 * POINT), `${about}:from:${from}`), from };
}

/**
 * The number of a conversation, to be compared by another means: of the public keys it was given to
 * and of the key itself. 60 figures: two different sets that give the same one are out of reach.
 */
export async function conversationNumber(
  conversationId: string,
  keys: Iterable<string>,
  raw: Bytes,
): Promise<string> {
  const people = [...new Set(keys)].sort();
  const all = text.encode(
    `grafito-chat:number:${conversationId}:${people.join(",")}:${toBase64(raw)}`,
  );
  let value = 0n;
  for (const byte of new Uint8Array(await crypto.subtle.digest("SHA-256", all)))
    value = (value << 8n) | BigInt(byte);
  return (value % 10n ** 60n)
    .toString()
    .padStart(60, "0")
    .replace(/(.{5})(?=.)/g, "$1 ");
}

// ── A message ────────────────────────────────────────────────────────────────

/** What a text belongs to: moved to another message, or said to be of another, it does not open. */
export type Belongs = {
  conversationId: string;
  id: string;
  authorId: string | null;
  epoch: number;
};

const about = ({ conversationId, id, epoch }: Belongs) =>
  `message:${conversationId}:${id}:${epoch}`;

export const useKey = (raw: Bytes) => aes(raw);

/** The author goes inside: outside it is lost when their account is deleted. */
export async function sealText(key: CryptoKey, value: string, of: Belongs): Promise<string> {
  return toBase64(await close(key, text.encode(`${of.authorId}\n${value}`), about(of)));
}

export async function openText(key: CryptoKey, sealed: string, of: Belongs): Promise<string> {
  const inside = new TextDecoder().decode(await open(key, fromBase64(sealed), about(of)));
  const end = inside.indexOf("\n");
  if (of.authorId !== null && inside.slice(0, end) !== of.authorId)
    throw new Error("Written by somebody else.");
  return inside.slice(end + 1);
}
