import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { manifestContext, type SealedManifest } from "./file-format.ts";

/**
 * Each file has its own random key, stored only sealed with the master key. A provider seals and
 * opens them; the master key never leaves it. Another provider (OpenBao, a KMS) needs only these
 * two calls.
 */
export interface KeyProvider {
  /** Seals with the newest master key. */
  wrap(fileKey: Uint8Array, context: Uint8Array): Promise<string>;
  /** `stale`: sealed with an older master key; wrap again to retire it. */
  unwrap(sealed: string, context: Uint8Array): Promise<{ fileKey: Buffer; stale: boolean }>;
}

/** Without the master key, files are neither stored nor opened: never stored plain instead. */
export class MasterKeyMissing extends Error {
  constructor(id?: string) {
    super(
      id
        ? `Falta la clave maestra ${id} con la que se cifró este archivo.`
        : "Falta la clave maestra de los archivos.",
    );
  }
}

export class WrongContext extends Error {
  constructor() {
    super("La clave del archivo está dañada o no corresponde a este documento.");
  }
}

export type MasterKey = { id: string; secret: Buffer };

/** Recognizes a master key without revealing it. */
export function masterKeyId(secret: Uint8Array): string {
  return createHash("sha256")
    .update("grafito-master-key-id")
    .update(secret)
    .digest("hex")
    .slice(0, 16);
}

const SEALED = /^fk1:([0-9a-f]{16}):([\w-]{16}):([\w-]{22}):([\w-]{43})$/;

/** Master keys held by this installation, the newest last. */
export function localProvider(keys: MasterKey[]): KeyProvider {
  const current = keys.at(-1);
  if (!current) throw new MasterKeyMissing();
  return {
    async wrap(fileKey, context) {
      if (fileKey.byteLength !== 32) throw new Error("La clave debe tener 32 bytes.");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", current.secret, iv, { authTagLength: 16 });
      cipher.setAAD(context);
      const data = Buffer.concat([cipher.update(fileKey), cipher.final()]);
      return [
        "fk1",
        current.id,
        ...[iv, cipher.getAuthTag(), data].map((bytes) => bytes.toString("base64url")),
      ].join(":");
    },
    async unwrap(sealed, context) {
      const match = SEALED.exec(sealed);
      if (!match) throw new WrongContext();
      const [, id, iv, tag, data] = match as unknown as string[];
      const key = keys.find((item) => item.id === id);
      if (!key) throw new MasterKeyMissing(id);
      const decipher = createDecipheriv("aes-256-gcm", key.secret, Buffer.from(iv!, "base64url"), {
        authTagLength: 16,
      });
      decipher.setAAD(context);
      decipher.setAuthTag(Buffer.from(tag!, "base64url"));
      const fileKey = decipher.update(Buffer.from(data!, "base64url"));
      try {
        decipher.final();
      } catch {
        fileKey.fill(0);
        throw new WrongContext();
      }
      return { fileKey, stale: key !== current };
    },
  };
}

export function newFileKey(): Buffer {
  return randomBytes(32);
}

export function wrapFileKey(
  provider: KeyProvider,
  fileKey: Uint8Array,
  manifest: SealedManifest,
): Promise<string> {
  return provider.wrap(fileKey, manifestContext(manifest));
}

export function unwrapFileKey(
  provider: KeyProvider,
  sealed: string,
  manifest: SealedManifest,
): Promise<{ fileKey: Buffer; stale: boolean }> {
  return provider.unwrap(sealed, manifestContext(manifest));
}
