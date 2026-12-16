import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Server secret encryption uses AES-256-GCM with an environment-derived key, separate from
 * database backups. Persist v1:iv:tag:ciphertext in base64url. During rotation, read with the
 * current or previous key; open marks old-key data stale for re-encryption. See
 * docs/OPERATIONS.md.
 */

const VERSION = "v1";

export class EncryptionUnavailable extends Error {
  constructor() {
    super("Falta GRAFITO_ENCRYPTION_KEY en el servidor: no se pueden guardar claves.");
  }
}

function derive(raw: string | undefined): Buffer | null {
  const value = raw?.trim();
  if (!value || value.length < 32) return null;
  return createHash("sha256").update(value).digest();
}

/** The key differs from the one this database's secrets were sealed with; see key-check.ts. */
export class EncryptionKeyMismatch extends Error {
  constructor() {
    super("La clave de cifrado no es la de esta base de datos: no se pueden guardar claves.");
  }
}

let mismatch = false;

/** Refuse to seal anything more while the key is not this database's. Reading is unaffected. */
export function setKeyMismatch(value: boolean): void {
  mismatch = value;
}

function key(): Buffer {
  const current = derive(process.env.GRAFITO_ENCRYPTION_KEY);
  if (!current) throw new EncryptionUnavailable();
  return current;
}

/**
 * Public identifier of a key, to recognize it without revealing it. docker/backup/grafito-backup
 * computes the same value in shell: keep both in step.
 */
export function keyId(raw: string | undefined): string | null {
  const derived = derive(raw);
  if (!derived) return null;
  return createHash("sha256")
    .update(`grafito-key-id:${derived.toString("hex")}`)
    .digest("hex")
    .slice(0, 16);
}

export function encryptionReady(): boolean {
  try {
    key();
    return !mismatch;
  } catch {
    return false;
  }
}

export function encrypt(plain: string): string {
  if (mismatch) throw new EncryptionKeyMismatch();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    data.toString("base64url"),
  ].join(":");
}

/** Whether a stored value has the sealed format, for columns that once held plain text. */
export function isSealed(value: string): boolean {
  return /^v1:[\w-]{16}:[\w-]{22}:[\w-]*$/.test(value);
}

function decryptWith(secret: Buffer, sealed: string): string {
  const [version, iv, tag, data] = sealed.split(":");
  if (version !== VERSION || !iv || !tag || data === undefined)
    throw new Error("Secreto con formato desconocido.");
  const decipher = createDecipheriv("aes-256-gcm", secret, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/** The example key published with Grafito; see install-secrets.ts. */
const PUBLIC_EXAMPLE_KEY = "grafito-dev-encryption-key-cambia-esto-0001";

/**
 * Stop reading with the previous key when it is the public example, once secret-rotation.ts
 * re-encrypted what used it.
 */
export function retirePublicPrevious(): void {
  if (process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS?.trim() === PUBLIC_EXAMPLE_KEY)
    delete process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS;
}

/** Decrypt with the current key or previous rotation key. */
export function open(sealed: string): { value: string; stale: boolean } {
  try {
    return { value: decryptWith(key(), sealed), stale: false };
  } catch (error) {
    const previous = derive(process.env.GRAFITO_ENCRYPTION_KEY_PREVIOUS);
    if (!previous || error instanceof EncryptionUnavailable) throw error;
    return { value: decryptWith(previous, sealed), stale: true };
  }
}

export function decrypt(sealed: string): string {
  return open(sealed).value;
}
