import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readOrCreate, secretsDir } from "../install-secrets.ts";

/**
 * The key this installation signs with: Ed25519, in a file of the secrets folder and never in the
 * database. `grafito-backup` copies secrets by name and this one is left out on purpose: a copy
 * restored somewhere else must be linked again, instead of being a second active node.
 */

export const KEY_FILE = "federation-key";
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
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8, Buffer.from(digits, "hex")]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" }).x!;
  return { id: keyIdOf(publicKey), publicKey, privateKey };
}

/** Several replicas may start at once: the first to place the file wins and the rest read it. */
export function createInstanceKey(dir = secretsDir()): InstanceKey {
  return fromFile(readOrCreate(dir, KEY_FILE, () => `${PREFIX}${randomBytes(32).toString("hex")}`));
}

/** The key, or null when there is no file. A damaged one is an error. */
export function readInstanceKey(dir = secretsDir()): InstanceKey | null {
  return existsSync(join(dir, KEY_FILE)) ? createInstanceKey(dir) : null;
}
