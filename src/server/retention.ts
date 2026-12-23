import type { Sql } from "@/lib/db";
import {
  NO_RETENTION,
  parseRetention,
  retentionCutoff,
  sweepEvery,
  type RetentionPolicy,
} from "@/domain/retention";
import { recordAudit } from "./audit";
import { nudgeGraph } from "./graph/nudge";
import { deleteDoc, purgeTrash } from "./vault";

/**
 * File retention (Administración → Seguridad): documents untouched for longer than the policy
 * are deleted for good, as an emptied trash does: their bytes and versions leave the object
 * storage, their text, comments, signatures, table rows and links leave the database, the
 * search index and the graph drop them, and the browsers holding them are told to forget them.
 * Only an empty marker with the document's id stays, so a stale browser cannot send it back.
 */

const KEY = "file_retention";

export async function readRetention(sql: Sql): Promise<RetentionPolicy> {
  const rows = await sql<{
    value: string;
  }>`select value from app_setting where key = ${KEY} limit 1`;
  try {
    return parseRetention(JSON.parse(rows[0]?.value ?? "null")) ?? NO_RETENTION;
  } catch {
    return NO_RETENTION;
  }
}

export async function writeRetention(sql: Sql, policy: RetentionPolicy): Promise<void> {
  await sql`
    insert into app_setting (key, value) values (${KEY}, ${JSON.stringify(policy)})
    on conflict (key) do update set value = excluded.value
  `;
  sweptAt = 0;
}

type Candidate = { user_id: string; id: string; deleted: unknown; file_size: unknown };

/** Documents, with what is in them, unchanged since the cutoff (in the trash too). */
async function candidates(
  sql: Sql,
  policy: RetentionPolicy,
  cutoff: number,
  limit: number,
): Promise<Candidate[]> {
  return sql<Candidate>`
    select user_id, id, deleted, file_size from vault_doc d
    where updated_at < ${cutoff}
      and (${policy.scope} = 'all' or kind = 'file')
      -- Not what an earlier purge already emptied.
      and not (deleted and deleted_at is null)
      -- The rows of a table and the pages of an application change without their document.
      and (deleted or not exists (
        select 1 from data_row r
        where r.owner_id = d.user_id and r.doc_id = d.id and r.updated_at >= ${cutoff}))
      and (deleted or not exists (
        select 1 from data_meta m
        where m.owner_id = d.user_id and m.doc_id = d.id and m.changed_at >= ${cutoff}))
    order by updated_at
    limit ${limit}
  `;
}

/** How many documents, and how many bytes, the policy would delete now. */
export async function previewRetention(
  sql: Sql,
  policy: RetentionPolicy,
): Promise<{ documents: number; bytes: number }> {
  const cutoff = retentionCutoff(policy, Date.now());
  if (cutoff === null) return { documents: 0, bytes: 0 };
  const rows = await sql<{ documents: unknown; bytes: unknown }>`
    select count(*)::int as documents, coalesce(sum(file_size), 0)::bigint as bytes from vault_doc d
    where updated_at < ${cutoff}
      and (${policy.scope} = 'all' or kind = 'file')
      and not (deleted and deleted_at is null)
      -- The rows of a table and the pages of an application change without their document.
      and (deleted or not exists (
        select 1 from data_row r
        where r.owner_id = d.user_id and r.doc_id = d.id and r.updated_at >= ${cutoff}))
      and (deleted or not exists (
        select 1 from data_meta m
        where m.owner_id = d.user_id and m.doc_id = d.id and m.changed_at >= ${cutoff}))
  `;
  return { documents: Number(rows[0]?.documents ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

let sweptAt = 0;

/**
 * Delete for good what the policy says has expired: a few hundred documents per pass, checked
 * every minute for short periods and every ten minutes otherwise.
 */
export async function sweepRetention(sql: Sql, force = false): Promise<number> {
  const policy = await readRetention(sql);
  const now = Date.now();
  if (!force && now - sweptAt < sweepEvery(policy)) return 0;
  sweptAt = now;
  const cutoff = retentionCutoff(policy, now);
  if (cutoff === null) return 0;
  const expired = await candidates(sql, policy, cutoff, 300);
  const owners = new Set<string>();
  let bytes = 0;
  for (const doc of expired) {
    try {
      // Out of the vault first (so every browser forgets it), then emptied for good.
      if (!(doc.deleted === true || doc.deleted === "t")) await deleteDoc(sql, doc.user_id, doc.id);
      await purgeTrash(sql, doc.user_id, [doc.id]);
      await sql`
        update vault_doc set title = '', file_name = null, file_mime = null
        where user_id = ${doc.user_id} and id = ${doc.id} and deleted
      `;
      owners.add(doc.user_id);
      bytes += Number(doc.file_size ?? 0);
    } catch (error) {
      console.error("[retention]", doc.id, error);
    }
  }
  for (const owner of owners) nudgeGraph(owner);
  if (expired.length)
    await recordAudit(sql, {
      action: "retention.purge",
      outcome: "ok",
      area: "Seguridad",
      target: `${expired.length}`,
      detail: `Retención: ${expired.length} documentos eliminados definitivamente (${bytes} bytes)`,
    });
  return expired.length;
}
