import type { Sql } from "@/lib/db";
import { WINDOW } from "@/domain/vault/passages";
import { indexBlocked } from "@/domain/file-extensions";
import { classesOf } from "@/server/classification";
import { readExtensionRules } from "@/server/file-rules";

export type Candidate = {
  id: string;
  name: string;
  folder: string | null;
  rev: string;
  stamp: string;
  inline: boolean;
};

export async function eligible(sql: Sql, owner: string, ids: string[]) {
  if (!ids.length) return [];
  const [classes, rules] = await Promise.all([classesOf(sql, owner), readExtensionRules(sql)]);
  const rows = await sql<Candidate>`
    select d.id,d.portfolio_id as folder,d.rev::text as rev,c.indexed_at::text as stamp,
      (c.chars<=${WINDOW} and i.page_map is null) as inline,
      case when d.kind='markdown' then d.title||'.md' else coalesce(d.file_name,'') end as name
    from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) with ordinality as pick(id,ord)
    join vault_doc d on d.id=pick.id and d.user_id=${owner}
    join content_index c on c.user_id=d.user_id and c.doc_id=d.id and c.rev=d.rev
    join doc_index i on i.user_id=d.user_id and i.doc_id=d.id
    where not d.deleted and c.ok and c.error='' and c.chars>0
    order by pick.ord
  `;
  return rows.filter((r) => !indexBlocked(r.name, rules) && classes.allows(r.folder, "index"));
}

export async function unchanged(sql: Sql, owner: string, rows: Candidate[]) {
  const current = await eligible(
    sql,
    owner,
    rows.map((r) => r.id),
  );
  return (
    rows.length === current.length &&
    rows.every((r, i) => {
      const other = current[i]!;
      return (
        r.id === other.id &&
        r.rev === other.rev &&
        r.inline === other.inline &&
        r.stamp === other.stamp &&
        r.name === other.name &&
        r.folder === other.folder
      );
    })
  );
}
