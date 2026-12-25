import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  type KeyObject,
} from "node:crypto";
import { compactDecrypt, CompactEncrypt } from "jose";
import type { InstanceKey } from "./instance-key.ts";

/**
 * Writing to another instance so that the Hub, which carries it, cannot read it: a compact JWE
 * (RFC 7516) with ECDH-ES over X25519 and AES-256 in GCM. Who wrote it is said by the signature
 * that goes around it (signing.ts).
 *
 * The key comes from the one the instance signs with, so there is no other file to keep, and it
 * changes with it.
 */

const ALGORITHM = "ECDH-ES";
const CIPHER = "A256GCM";
const TYPE = "grafito-federation-offer+jwe";
const PURPOSE = "grafito-federation-seal";
/** PKCS #8 of an X25519 key (RFC 8410), up to its 32 bytes. */
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");

function privateHalf(key: InstanceKey): KeyObject {
  const seed = Buffer.from(key.privateKey.export({ format: "jwk" }).d!, "base64url");
  const derived = Buffer.from(hkdfSync("sha256", seed, Buffer.alloc(0), PURPOSE, 32));
  return createPrivateKey({ key: Buffer.concat([PKCS8, derived]), format: "der", type: "pkcs8" });
}

/** The 32 bytes others encrypt with, in base64url. */
export const sealKeyOf = (key: InstanceKey): string =>
  createPublicKey(privateHalf(key)).export({ format: "jwk" }).x!;

export function seal(sealKey: string, text: string): Promise<string> {
  const key = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: sealKey }, format: "jwk" });
  return new CompactEncrypt(new TextEncoder().encode(text))
    .setProtectedHeader({ alg: ALGORITHM, enc: CIPHER, typ: TYPE })
    .encrypt(key);
}

/** Throws if it was not for this instance, or if a letter of it changed. */
export async function unseal(key: InstanceKey, sealed: string): Promise<string> {
  const { plaintext, protectedHeader } = await compactDecrypt(sealed, privateHalf(key), {
    keyManagementAlgorithms: [ALGORITHM],
    contentEncryptionAlgorithms: [CIPHER],
  });
  if (protectedHeader.typ !== TYPE) throw new Error("not an offer");
  return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}

/** Ties what is inside to who sends it and to which offer. */
export const sealMark = (from: string, offer: string): string =>
  createHash("sha256").update(`${from}\n${offer}`).digest("base64url").slice(0, 22);
