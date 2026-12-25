import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { type MasterKey, masterKeyId } from "./file-keys.ts";

/**
 * The master keys on disk: one recovery code per line, the newest last. The code is the key
 * itself with a checksum, so an administrator can keep it on paper and type it back. Whoever has
 * it can open every file.
 */

const PREFIX = "grafito-mk1";

export class InvalidRecoveryCode extends Error {
  constructor() {
    super("El código de recuperación no es válido: revisa que esté completo.");
  }
}

function checksum(secret: Uint8Array, prefix: string): string {
  return createHash("sha256").update(prefix).update(secret).digest("hex").slice(0, 8);
}

/** 32 bytes to keep on paper. The prefix says what they are for. */
export function recoveryCode(secret: Uint8Array, prefix = PREFIX): string {
  const groups = Buffer.from(secret).toString("hex").match(/.{8}/g)!;
  return [prefix, ...groups, checksum(secret, prefix)].join("-");
}

/** Spaces, line breaks and capitals do not matter. */
export function readCode(code: string, prefix: string): Buffer {
  const clean = code.toLowerCase().replace(/\s+/g, "");
  if (!clean.startsWith(prefix)) throw new InvalidRecoveryCode();
  const digits = clean.slice(prefix.length).replace(/-/g, "");
  if (!/^[0-9a-f]{72}$/.test(digits)) throw new InvalidRecoveryCode();
  const secret = Buffer.from(digits.slice(0, 64), "hex");
  if (checksum(secret, prefix) !== digits.slice(64)) throw new InvalidRecoveryCode();
  return secret;
}

export function readRecoveryCode(code: string): MasterKey {
  const secret = readCode(code, PREFIX);
  return { id: masterKeyId(secret), secret };
}

/** A file that is there but unusable is an error, never a reason to create another key. */
export function readMasterKeys(file: string): MasterKey[] {
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim());
  if (!lines.length) throw new InvalidRecoveryCode();
  return lines.map(readRecoveryCode);
}

function writeDraft(file: string, keys: MasterKey[]): string {
  const draft = `${file}.${randomBytes(6).toString("hex")}`;
  const handle = openSync(draft, "wx", 0o600);
  try {
    writeSync(handle, keys.map((key) => `${recoveryCode(key.secret)}\n`).join(""));
    // On disk before anything can be encrypted with it.
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  try {
    chmodSync(draft, 0o600);
  } catch {
    /* Platforms without POSIX permissions. */
  }
  return draft;
}

function newMasterKey(): MasterKey {
  const secret = randomBytes(32);
  return { id: masterKeyId(secret), secret };
}

/** Several processes may start at once: the first to place the file wins and the rest read it. */
export function createMasterKeys(file: string): MasterKey[] {
  if (existsSync(file)) return readMasterKeys(file);
  mkdirSync(dirname(file), { recursive: true });
  const draft = writeDraft(file, [newMasterKey()]);
  try {
    // Unlike the other installation secrets there is no second way: a file system without hard
    // links stops here, rather than risk two keys.
    linkSync(draft, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    rmSync(draft, { force: true });
  }
  return readMasterKeys(file);
}

/**
 * Adds a new master key after the others. The old ones stay, to read what they sealed, until
 * every file key is sealed again. For one process at a time.
 */
export function rotateMasterKeys(file: string): MasterKey[] {
  const draft = writeDraft(file, [...readMasterKeys(file), newMasterKey()]);
  renameSync(draft, file);
  return readMasterKeys(file);
}

/** Puts back a master key this installation lost. The newest one stays the newest. */
export function restoreMasterKey(file: string, key: MasterKey): MasterKey[] {
  let held: MasterKey[] = [];
  if (existsSync(file))
    try {
      held = readMasterKeys(file);
    } catch {
      // Unusable: kept aside, in case something can still be read from it by hand.
      renameSync(file, `${file}.damaged-${Date.now()}`);
    }
  if (held.some((item) => item.id === key.id)) return held;
  mkdirSync(dirname(file), { recursive: true });
  renameSync(writeDraft(file, [key, ...held]), file);
  return readMasterKeys(file);
}
