import type { Sql } from "@/lib/db";

/** Everything the cells and columns of these tables name, by its id. */
async function namedIn(sql: Sql, ownerId: string, tables: string): Promise<Set<string>> {
  const rows = await sql<{ id: string }>`
    select distinct m[1] as id from (
      select regexp_matches(cells::text, '"(?:id|tableId)": *"([^"]+)"', 'g') as m from data_row
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${tables}, ${"\n"}))
      union all
      select regexp_matches(options, '"tableId": *"([^"]+)"', 'g') from data_field
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${tables}, ${"\n"}))
      union all
      select regexp_matches(layout, '"tableId": *"([^"]+)"', 'g') from data_meta
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${tables}, ${"\n"}))
      union all
      select regexp_matches(design, '"tableId": *"([^"]+)"', 'g') from app_link
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${tables}, ${"\n"}))
    ) named
  `;
  return new Set(rows.map((row) => row.id));
}

/**
 * Tables whose documents changed id (copied, or given to someone who had one with that id):
 * their cells and columns, and the pages of applications,
 * name the new ones.
 */
export async function renameInTables(
  sql: Sql,
  ownerId: string,
  tables: readonly string[],
  ids: Iterable<readonly [string, string]>,
): Promise<void> {
  const changed = [...ids].filter(([id, next]) => id !== next);
  if (!tables.length || !changed.length) return;
  const here = tables.join("\n");
  const named = await namedIn(sql, ownerId, here);
  for (const [id, next] of changed) {
    if (!named.has(id)) continue;
    const [before, after] = [JSON.stringify(id), JSON.stringify(next)];
    const pattern = `%${before.replace(/[\\%_]/g, "\\$&")}%`;
    await sql`
      update data_row set cells = replace(cells::text, ${before}, ${after})::jsonb
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${here}, ${"\n"}))
        and cells::text like ${pattern}
    `;
    await sql`
      update data_field set options = replace(options, ${before}, ${after})
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${here}, ${"\n"}))
        and options like ${pattern}
    `;
    await sql`
      update data_meta set layout = replace(layout, ${before}, ${after})
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${here}, ${"\n"}))
        and layout like ${pattern}
    `;
    await sql`
      update app_link set design = replace(design, ${before}, ${after})
      where owner_id = ${ownerId} and doc_id = any(string_to_array(${here}, ${"\n"}))
        and design like ${pattern}
    `;
  }
}
