import type { Sql } from "@/lib/db";

/**
 * Files on their way out of the object storage. Every deletion is written down before it is
 * asked for; one the storage did not confirm is tried again until it does. Confirmed ones stay
 * for a year, so the backups can drop their copy once no kept dump needs it
 * (docker/backup/grafito-backup).
 */

/** Asks the storage to delete a key; false when it did not confirm it. */
export type Eraser = (key: string) => Promise<boolean>;

const BATCH = 200;
/** How long one call goes on with a long queue, as after restoring a copy. */
const PASS_MS = 3 * 60_000;
/** So many failures in a row mean the storage is down: each one can take over a minute. */
const GIVE_UP = 3;

export async function eraseBlob(sql: Sql, key: string, erase: Eraser): Promise<boolean> {
  await sql`
    insert into blob_deletion (key) values (${key})
    on conflict (key) do update set requested_at = now(), next_at = now(), attempts = 0, done_at = null
  `;
  return attempt(sql, key, erase);
}

/** Try once a deletion already written down; on failure it waits its turn again. */
export async function attempt(sql: Sql, key: string, erase: Eraser): Promise<boolean> {
  const gone = await erase(key).catch(() => false);
  if (gone) await sql`update blob_deletion set done_at = now() where key = ${key}`;
  else
    // One minute, two, four… up to six hours.
    await sql`
      update blob_deletion set attempts = attempts + 1,
        next_at = now() + least(power(2, least(attempts, 9)), 360) * interval '1 minute'
      where key = ${key}
    `;
  return gone;
}

/** Try the pending ones again; returns how many are gone now and how many still wait. */
export async function retryDeletions(
  sql: Sql,
  erase: Eraser,
): Promise<{ deleted: number; pending: number }> {
  // A document that names the file again (a database restored from a copy) keeps it.
  await sql`
    delete from blob_deletion b where b.done_at is null and (
      exists (select 1 from blob_crypto c where c.location = b.key)
      -- Where the file is encrypted, its bytes are elsewhere and these are the old plain ones.
      or not exists (select 1 from blob_crypto c where c.storage_key = b.key) and (
        exists (select 1 from vault_doc d where d.file_key = b.key)
        or exists (select 1 from vault_doc_version v where v.file_key = b.key)
        or exists (select 1 from mail_attachment m where m.storage_key = b.key)
        or exists (select 1 from chat_file f where f.storage_key = b.key)
        or exists (select 1 from work_file f where f.storage_key = b.key)
      )
    )
  `;
  const started = Date.now();
  let deleted = 0;
  let failures = 0;
  for (;;) {
    const rows = await sql<{ key: string }>`
      select key from blob_deletion where done_at is null and next_at <= now()
      order by next_at limit ${BATCH}
    `;
    for (const row of rows) {
      const gone = await attempt(sql, row.key, erase);
      if (gone) deleted += 1;
      failures = gone ? 0 : failures + 1;
      if (failures === GIVE_UP) break;
    }
    if (rows.length < BATCH || failures === GIVE_UP || Date.now() - started > PASS_MS) break;
  }
  await sql`delete from blob_deletion where done_at < now() - interval '1 year'`;
  const left = await sql<{ n: number }>`
    select count(*)::int as n from blob_deletion where done_at is null
  `;
  return { deleted, pending: Number(left[0]?.n ?? 0) };
}
