import { join } from "node:path";
import type { Sql } from "@/lib/db";
import {
  type KeyProvider,
  localProvider,
  type MasterKey,
  MasterKeyMissing,
} from "./file-crypto/file-keys.ts";
import {
  createMasterKeys,
  readMasterKeys,
  readRecoveryCode,
  recoveryCode,
  restoreMasterKey,
} from "./file-crypto/master-key-file.ts";
import { secretsDir } from "./install-secrets.ts";

/**
 * Whether this installation encrypts its files, and the master keys to do it. It starts off; an
 * administrator turns it on by typing back the recovery code (Administración → Seguridad), and
 * it is never turned off: the setting names the master key, and without that key files are
 * neither stored nor opened.
 */

const SETTING = "file_encryption_key_id";
/** Set once an administrator asks to encrypt the files from before too. */
const EXISTING = "file_encryption_existing";

/** Every storage key something names: documents, trash included, versions, mail and chat. */
export const namedFiles = `
  select file_key as key from vault_doc where file_key is not null
  union select file_key from vault_doc_version where file_key is not null
  union select storage_key from mail_attachment where storage_key is not null
  union select storage_key from chat_file
  union select storage_key from work_file`;

function keyFile(): string {
  return join(secretsDir(), "files-master-key");
}

/** The master keys on disk; null when there is no file. A damaged one is an error. */
function heldKeys(): MasterKey[] | null {
  try {
    return readMasterKeys(keyFile());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function activeKeyId(sql: Sql): Promise<string | null> {
  const rows = await sql<{ value: string }>`select value from app_setting where key = ${SETTING}`;
  return rows[0]?.value || null;
}

/** To store a file: null while encryption is off. */
export async function writingKeys(sql: Sql): Promise<KeyProvider | null> {
  const id = await activeKeyId(sql);
  if (!id) return null;
  const keys = heldKeys();
  if (!keys?.some((key) => key.id === id)) throw new MasterKeyMissing(id);
  return localProvider(keys);
}

/** To open a file that is encrypted. */
export function readingKeys(): KeyProvider {
  return localProvider(heldKeys() ?? []);
}

export type FileEncryptionState = {
  state: "off" | "on" | "missing";
  encrypted: number;
  total: number;
  /** The files from before are being encrypted too. */
  existing: boolean;
  /** Of those, the ones that could not be encrypted yet. */
  failed: number;
  /** Already encrypted, with the plain original still in the storage. */
  originals: number;
};

/** Whether new files are encrypted, without counting them. */
export async function fileKeyState(sql: Sql): Promise<FileEncryptionState["state"]> {
  const id = await activeKeyId(sql);
  if (!id) return "off";
  try {
    return heldKeys()?.some((key) => key.id === id) ? "on" : "missing";
  } catch (error) {
    console.error("[grafito] No se pudo leer la clave maestra de los archivos.", error);
    return "missing";
  }
}

export async function fileEncryptionState(sql: Sql): Promise<FileEncryptionState> {
  const rows = await sql.query<Record<"encrypted" | "total" | "failed" | "originals", number>>(
    `with files as (${namedFiles})
     select count(*)::int as total, count(c.storage_key)::int as encrypted,
       count(m.storage_key) filter (where c.storage_key is null)::int as failed,
       (select count(*)::int from blob_deletion b join blob_crypto o on o.storage_key = b.key
         where b.done_at is null) as originals
     from files f left join blob_crypto c on c.storage_key = f.key
       left join blob_migration_failure m on m.storage_key = f.key`,
  );
  return {
    state: await fileKeyState(sql),
    encrypted: Number(rows[0]?.encrypted ?? 0),
    total: Number(rows[0]?.total ?? 0),
    existing: await encryptingExisting(sql),
    failed: Number(rows[0]?.failed ?? 0),
    originals: Number(rows[0]?.originals ?? 0),
  };
}

export async function encryptingExisting(sql: Sql): Promise<boolean> {
  if (!(await activeKeyId(sql))) return false;
  const rows = await sql`select 1 from app_setting where key = ${EXISTING}`;
  return rows.length > 0;
}

/** Start with the files from before, or try at once the ones that failed. False while it is off. */
export async function startExisting(sql: Sql): Promise<boolean> {
  if (!(await writingKeys(sql))) return false;
  await sql`
    insert into app_setting (key, value) values (${EXISTING}, 'on') on conflict (key) do nothing
  `;
  await sql`update blob_migration_failure set next_at = now()`;
  return true;
}

/** The code to write down, creating the master key the first time. Null once encryption is on. */
export async function offerRecoveryCode(sql: Sql): Promise<string | null> {
  if (await activeKeyId(sql)) return null;
  return recoveryCode(createMasterKeys(keyFile()).at(-1)!.secret);
}

/** Throws InvalidRecoveryCode; false when it is the code of another key. */
export async function confirmRecoveryCode(sql: Sql, code: string): Promise<boolean> {
  const typed = readRecoveryCode(code);
  const id = await activeKeyId(sql);
  if (id) {
    // On already: this puts back a lost key, so it must be one that some file needs.
    const needed = await sql<{ n: number }>`
      select count(*)::int as n from blob_crypto where split_part(sealed_key, ':', 2) = ${typed.id}
    `;
    if (typed.id !== id && !Number(needed[0]?.n)) return false;
    restoreMasterKey(keyFile(), typed);
    return true;
  }
  if (heldKeys()?.at(-1)?.id !== typed.id) return false;
  await sql`
    insert into app_setting (key, value) values (${SETTING}, ${typed.id})
    on conflict (key) do nothing
  `;
  return (await activeKeyId(sql)) === typed.id;
}
