import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readOrCreate, secretsDir } from "../install-secrets.ts";

/**
 * The key this installation signs with: Ed25519, in a file of the secrets folder and never in the
 * database. `grafito-backup` copies secrets by name and this one is left out on purpose: a copy
 * restored somewhere else must be linked again, instead of being a second active node.
 */

export const KEY_FILE = "federation-key";
/** The key that is about to replace the other one. The database says which of the two is in use. */
export const NEXT_KEY_FILE = `${KEY_FILE}.next`;
const PREFIX = "grafito-fk1-";
/** PKCS #8 of an Ed25519 key (RFC 8410), up to its 32 bytes. */
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

export type InstanceKey = {
  /** The SHA-256 of the public key: also the fingerprint people compare. */
  id: string;
  /** The 32 bytes, in base64url. */
  publicKey: string;
  privateKey: KeyObject;
};

export function keyIdOf(publicKey: string): string {
  return createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("hex");
}

export function publicKeyOf(publicKey: string): KeyObject {
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
}

function fromFile(content: string): InstanceKey {
  const digits = content.startsWith(PREFIX) ? content.slice(PREFIX.length) : "";
  if (!/^[0-9a-f]{64}$/.test(digits)) throw new Error(`${KEY_FILE} no es una clave válida.`);
  return keyFromSeed(Buffer.from(digits, "hex"));
}

export function keyFromSeed(seed: Uint8Array): InstanceKey {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8, seed]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" }).x!;
  return { id: keyIdOf(publicKey), publicKey, privateKey };
}

/** Several replicas may start at once: the first to place the file wins and the rest read it. */
export function createInstanceKey(dir = secretsDir(), name = KEY_FILE): InstanceKey {
  return fromFile(readOrCreate(dir, name, () => `${PREFIX}${randomBytes(32).toString("hex")}`));
}

/** The key with that id, or null when it is not here. A damaged file is an error. */
export function findInstanceKey(id: string, dir = secretsDir()): InstanceKey | null {
  for (const name of [KEY_FILE, NEXT_KEY_FILE]) {
    if (!existsSync(join(dir, name))) continue;
    const key = createInstanceKey(dir, name);
    if (key.id === id) return key;
  }
  return null;
}

/**
 * What each key of a Hub signed about the next one, beside the key. The database has it too, but
 * a restored one may be older than the key.
 */
const CHAIN_FILE = `${KEY_FILE}.chain`;
export function keepCertificate(certificate: string, dir = secretsDir()): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, CHAIN_FILE), `${certificate}\n`, { mode: 0o600 });
}
export function keptCertificates(dir = secretsDir()): string[] {
  const file = join(dir, CHAIN_FILE);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** A new key that waits in its own file. An unfinished change goes on with the same one. */
export function prepareNextKey(dir = secretsDir(), fresh = false): InstanceKey {
  if (fresh) rmSync(join(dir, NEXT_KEY_FILE), { force: true });
  return createInstanceKey(dir, NEXT_KEY_FILE);
}

export const nextKeyWaits = (dir = secretsDir()) => existsSync(join(dir, NEXT_KEY_FILE));

/** Once the database names the new key: it takes the place of the other one. */
export function settleNextKey(id: string, dir = secretsDir()): void {
  const next = join(dir, NEXT_KEY_FILE);
  if (!existsSync(next) || fromFile(readFileSync(next, "utf8").trim()).id !== id) return;
  renameSync(next, join(dir, KEY_FILE));
}
