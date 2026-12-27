import type { Sql } from "@/lib/db";
import type { Erase } from "../chat-files.ts";

/**
 * The cleanings of the projects. Apart from what they clean: the notices reach this, and with them
 * the mail service, which is built by itself and has no session.
 */

/** What is in the trash goes for good after this. */
const TRASH_MS = 30 * 86_400_000;

const BATCH = 200;

/** What has been in the trash long enough goes. It runs with the other cleanings of the server. */
export async function sweepPackages(sql: Sql, now = Date.now()): Promise<number> {
  const before = now - TRASH_MS;
  // Asked again outside: one brought back while this waited for it stays.
  const [done] = await sql<{ n: number }>`
    with gone as (
      delete from work_package where deleted_at < ${before}::bigint and id in (
        select id from work_package where deleted_at < ${before}::bigint limit 1000
      ) returning project_id, number
    ), told as (
      insert into work_change (project_id, at, kind, changes)
      select g.project_id, ${now}::bigint, 'purged', jsonb_build_array(jsonb_build_object(
        'field', 'ref', 'from',
        c.code || '-' || lpad(g.number::text, greatest(4, length(g.number::text)), '0'), 'to', null))
      from gone g join project_code c on c.project_id = g.project_id and c.current
    )
    select count(*)::int as n from gone
  `;
  return Number(done!.n);
}

/** The ones left without a package: taken out, or of one that is gone for good. */
export async function sweepWorkFiles(sql: Sql, gone: Erase): Promise<number> {
  let swept = 0;
  for (;;) {
    const rows = await sql<{ id: string; storage_key: string }>`
      select id, storage_key from work_file where package_id is null order by created_at limit ${BATCH}
    `;
    for (const row of rows) {
      // The bytes first: written down as pending, they are asked for again until they are gone.
      await gone(sql, row.storage_key);
      await sql`delete from work_file where id = ${row.id}`;
    }
    swept += rows.length;
    if (rows.length < BATCH) return swept;
  }
}
