import { indexBlocked } from "@/domain/file-extensions";
import type { Sql } from "@/lib/db";
import { blobSize, readBlob } from "@/server/blobs";
import { classesOf } from "@/server/classification";
import { readExtensionRules } from "@/server/file-rules";
import { decodeDataUrl } from "@/server/files";
import { topicMatches } from "./topics";

type FileRow = {
  id: string;
  folder: string | null;
  name: string;
  storage: string | null;
  rev: string;
};

export type Copies = {
  state: "ok" | "unavailable" | "large";
  ids: string[];
  partial: boolean;
};

const MAX_FILE = 32 * 1024 * 1024;
const MAX_READ = MAX_FILE * 4;
const MAX_CANDIDATES = 80;

async function bytes(sql: Sql, owner: string, row: FileRow, remaining: number) {
  if (row.storage) {
    const size = await blobSize(sql, row.storage);
    if (size === null) return null;
    if (size > remaining) return "large";
    const data = await readBlob(sql, row.storage);
    return data && Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  const [inline] = await sql<{ data: string | null }>`
    select case when octet_length(file_data) <= ${Math.ceil((remaining * 4) / 3) + 512}
      then file_data end as data
    from vault_doc where user_id=${owner} and id=${row.id} and rev=${row.rev}
      and not deleted and file_data is not null
  `;
  if (!inline) return null;
  if (!inline.data) return "large";
  const data = decodeDataUrl(inline.data)?.bytes;
  return data && data.length > remaining ? "large" : (data ?? null);
}

/** Read only the chosen original and plausible matches. Never compare OCR, names or previews. */
export async function exactCopies(sql: Sql, owner: string, source: string): Promise<Copies> {
  const unavailable: Copies = { state: "unavailable", ids: [], partial: false };
  let [classes, rules] = await Promise.all([classesOf(sql, owner), readExtensionRules(sql)]);
  const eligible = (row: FileRow) =>
    classes.allows(row.folder, "download") &&
    classes.allows(row.folder, "index") &&
    !indexBlocked(row.name, rules);
  const [original] = await sql<FileRow>`
    select id, portfolio_id as folder, file_name as name, file_key as storage, rev::text as rev
    from vault_doc where user_id=${owner} and id=${source}
      and kind='file' and not deleted and file_name is not null
  `;
  if (!original || !eligible(original)) return unavailable;
  const data = await bytes(sql, owner, original, MAX_FILE).catch(() => null);
  if (data === "large") return { ...unavailable, state: "large" };
  if (!data) return unavailable;
  const candidates = await sql<FileRow>`
    select id, portfolio_id as folder, file_name as name, file_key as storage, rev::text as rev
    from vault_doc where user_id=${owner} and id<>${source} and kind='file' and not deleted
      and file_name is not null and (file_size=${data.length} or file_size is null or file_size=0)
    order by (file_size=${data.length}) desc nulls last, updated_at desc, id
    limit ${MAX_CANDIDATES + 1}
  `;
  const matches = [original];
  let partial = candidates.length > MAX_CANDIDATES;
  let remaining = MAX_READ - data.length;
  const deadline = Date.now() + 8000;
  for (const row of candidates.slice(0, MAX_CANDIDATES)) {
    if (!eligible(row)) continue;
    if (remaining < data.length || Date.now() > deadline) {
      partial = true;
      break;
    }
    const other = await bytes(sql, owner, row, Math.min(remaining, MAX_FILE)).catch(() => null);
    if (!other || other === "large") {
      partial = true;
      continue;
    }
    remaining -= other.length;
    if (data.equals(other)) matches.push(row);
  }
  // A deleted or replaced file must not be suggested from an older read.
  const live = await sql<{ id: string }>`
    select d.id from vault_doc d join jsonb_to_recordset(${JSON.stringify(matches.map(({ id, rev }) => ({ id, rev })))}::jsonb)
      as v(id text, rev bigint) on d.id=v.id and d.rev=v.rev
    where d.user_id=${owner} and not d.deleted
  `;
  [classes, rules] = await Promise.all([classesOf(sql, owner), readExtensionRules(sql)]);
  if (!live.some((row) => row.id === source) || !matches.every(eligible)) return unavailable;
  return {
    state: "ok",
    ids: live.map((row) => row.id).filter((id) => id !== source),
    partial: partial || live.length !== matches.length,
  };
}

export type Suggestion = { folder: string; examples: string[] };

/** A conservative nearest-neighbour classifier trained by the owner's existing filing choices. */
export async function suggestFolder(
  sql: Sql,
  owner: string,
  source: string,
): Promise<Suggestion | null> {
  const result = await topicMatches(sql, owner, { source }, "filing");
  const neighbours = result.matches
    .filter((hit) => hit.semantic || (!hit.indirect && hit.terms.length >= 2))
    .slice(0, 5);
  if (neighbours.length < 2) return null;
  const ids = [source, ...neighbours.map((hit) => hit.id)];
  const docs = await sql<{ id: string; folder: string | null }>`
    select d.id, d.portfolio_id as folder from vault_doc d
    join content_index c on c.user_id=d.user_id and c.doc_id=d.id and c.rev=d.rev and c.ok and c.error=''
    where d.user_id=${owner} and d.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      and not d.deleted
  `;
  const current = docs.find((row) => row.id === source);
  if (!current) return null;
  const votes = new Map<string, string[]>();
  for (const { id, folder } of docs) {
    if (!folder || id === source) continue;
    const group = votes.get(folder) ?? [];
    group.push(id);
    votes.set(folder, group);
  }
  const [top, next] = [...votes].sort((a, b) => b[1].length - a[1].length);
  if (!top || top[1].length < 2 || top[1].length === next?.[1].length || top[0] === current.folder)
    return null;
  const [folder, examples] = top;
  const classes = await classesOf(sql, owner);
  if (classes.level(folder) !== classes.level(current.folder) || !classes.allows(folder, "index"))
    return null;
  // Moving into a shared tree can change the audience, including via inherited access.
  const folders = await sql<{ id: string; parent_id: string | null; shared: boolean }>`
    select p.id,p.parent_id,exists(select 1 from share_item s where s.owner_id=p.user_id
      and s.kind='portfolio' and s.target_id=p.id) as shared
    from vault_portfolio p where p.user_id=${owner} and not p.deleted
  `;
  const byId = new Map(folders.map((row) => [row.id, row]));
  const seen = new Set<string>();
  let cursor: string | null = folder;
  while (cursor) {
    const row = byId.get(cursor);
    if (!row || row.shared || seen.has(cursor)) return null;
    seen.add(cursor);
    cursor = row.parent_id;
  }
  return { folder, examples };
}
