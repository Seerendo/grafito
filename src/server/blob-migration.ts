import type { Sql } from "@/lib/db";
import { encryptStored, LostFile, retryBlobDeletions } from "./blobs.ts";
import { encryptingExisting, namedFiles } from "./file-encryption.ts";
import { MasterKeyMissing } from "./file-crypto/file-keys.ts";

/**
 * Encrypts the files stored before encryption was turned on, once an administrator asks for it.
 * One at a time and resting as long as each one took, so the rest of Grafito keeps its pace.
 * Nothing is remembered between files: stopping at any point only leaves files to do.
 */

const BATCH = 50;
/** How long a pass may last before the deletions get their turn. */
const PASS_MS = 5 * 60_000;
/** Failures in a row that mean the storage is down, not that a file is wrong. */
const GIVE_UP = 3;

const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function failed(sql: Sql, key: string, reason: string): Promise<void> {
  // One minute, two, four… up to a day.
  await sql`
    insert into blob_migration_failure (storage_key, reason, next_at)
    values (${key}, ${reason.slice(0, 300)}, now() + interval '1 minute')
    on conflict (storage_key) do update set reason = excluded.reason,
      attempts = blob_migration_failure.attempts + 1,
      next_at = now() + least(power(2, least(blob_migration_failure.attempts, 11)), 1440) * interval '1 minute'
  `;
}

/** Encrypt what is left; returns how many files it did. */
export async function encryptExisting(sql: Sql, passMs = PASS_MS): Promise<number> {
  if (!(await encryptingExisting(sql))) return 0;
  const end = Date.now() + passMs;
  let done = 0;
  let inARow = 0;
  while (Date.now() < end) {
    const keys = await waitingKeys(sql);
    if (!keys.length) break;
    for (const key of keys) {
      const from = Date.now();
      if (from >= end) break;
      try {
        if (await encryptStored(sql, key)) done += 1;
        await sql`delete from blob_migration_failure where storage_key = ${key}`;
        inARow = 0;
      } catch (error) {
        // Nothing can be done until the recovery code is typed: no file is to blame.
        if (error instanceof MasterKeyMissing) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`[blobs] ${key} was not encrypted:`, reason);
        await failed(sql, key, reason);
        inARow = error instanceof LostFile ? 0 : inARow + 1;
        if (inARow >= GIVE_UP) return done;
      }
      await rest(Math.min(Date.now() - from, end - from));
    }
  }
  return done;
}

async function waitingKeys(sql: Sql): Promise<string[]> {
  const rows = await sql.query<{ key: string }>(
    `with files as (${namedFiles})
     select key from files f
     where not exists (select 1 from blob_crypto c where c.storage_key = f.key)
       and not exists (
         select 1 from blob_migration_failure m where m.storage_key = f.key and m.next_at > now()
       )
     order by key limit ${BATCH}`,
  );
  return rows.map((row) => row.key);
}

/** Files from the first versions, kept inside their document's row: they go to the storage. */
async function moveEmbedded(sql: Sql): Promise<void> {
  if (!(await encryptingExisting(sql))) return;
  const users = await sql<{ user_id: string }>`
    select distinct user_id from vault_doc where file_data is not null and file_key is null limit 50
  `;
  if (!users.length) return;
  const [{ migrateLegacyFiles }, { nextRevision }] = await Promise.all([
    import("./files.ts"),
    import("./vault.ts"),
  ]);
  for (const { user_id } of users)
    await migrateLegacyFiles(sql, user_id, () => nextRevision(sql, user_id));
}

let running = false;

/** Called every minute: the pending deletions, then the files still to encrypt. */
export async function tendFiles(sql: Sql): Promise<void> {
  if (running) return;
  running = true;
  try {
    await retryBlobDeletions(sql);
    await moveEmbedded(sql);
    const done = await encryptExisting(sql);
    if (done) console.log(`[blobs] ${done} files from before encrypted`);
  } finally {
    running = false;
  }
}
