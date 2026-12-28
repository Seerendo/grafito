import type { Sql } from "@/lib/db";
import type { Alert, Inbox } from "@/domain/vault/discovery";
import { eligible, unchanged } from "./eligibility";
import { topicMatches } from "./topics";

const MAX_WATCHES = 12;
const BATCH = 6;
const SHOWN = 40;
export type WatchAction =
  | { action: "list" }
  | { action: "follow" | "stop"; source: string }
  | { action: "dismiss"; source: string; target: string };

export async function updateWatch(sql: Sql, owner: string, input: WatchAction) {
  if (input.action === "list") return;
  const source = input.source;
  if (input.action === "stop") {
    await sql`delete from discovery_watch where user_id=${owner} and source=${source}`;
  } else if (input.action === "dismiss") {
    await sql`delete from discovery_alert where user_id=${owner} and source=${source} and target=${input.target} and kind is not null`;
  } else {
    if (!(await eligible(sql, owner, [source])).length)
      throw new Error("El documento aún no está indexado.");
    await sql.transaction(async (tx) => {
      await tx`select id from "user" where id=${owner} for update`;
      const rows = await tx`insert into discovery_watch(user_id,source)
       select ${owner},${source} where (select count(*) from discovery_watch where user_id=${owner})<${MAX_WATCHES}
       on conflict do nothing returning source`;
      if (
        !rows.length &&
        !(await tx`select 1 from discovery_watch where user_id=${owner} and source=${source}`)
          .length
      )
        throw new Error("Límite de investigaciones alcanzado.");
    });
  }
}

type Pending = { source: string; target: string; src: string; dst: string };
/** On opening the vault and on refresh, drain one small batch. Arrivals wait for
 * indexing even when the owner is offline. Never store queries, excerpts or titles. */
async function evaluate(sql: Sql, owner: string) {
  const queue = await sql<Pending>`
   select a.source,a.target,d.rev::text as src,t.rev::text as dst
   from discovery_alert a join vault_doc d on d.user_id=a.user_id and d.id=a.source
   join vault_doc t on t.user_id=a.user_id and t.id=a.target
   join content_index c on c.user_id=t.user_id and c.doc_id=t.id and c.rev=t.rev
   join content_index f on f.user_id=d.user_id and f.doc_id=d.id and f.rev=d.rev
   where a.user_id=${owner} and a.kind is null and not d.deleted and not t.deleted
     and f.ok and f.chars>0 and f.error='' and c.ok and c.chars>0 and c.error=''
   order by a.arrived_at,a.source,a.target limit ${BATCH + 1}
 `;
  const source = queue[0]?.source;
  if (!source) return false;
  const batch = queue.filter((x) => x.source === source).slice(0, BATCH);
  const targets = batch.map((x) => x.target);
  const result = await topicMatches(sql, owner, { source }, { targets });
  if (result.state === "failed" || result.state === "off") return false;
  const findings = new Map(result.matches.map((m) => [m.id, m.finding?.kind]));
  // Two simultaneous refreshes cannot duplicate a notification or revive a dismissal.
  const decisions = batch.map((row) => ({ ...row, kind: findings.get(row.target) ?? null }));
  await sql`
   with work as (
     select k.* from jsonb_to_recordset(${JSON.stringify(decisions)}::jsonb)
       k(source text,target text,src bigint,dst bigint,kind text)
     join vault_doc d on d.user_id=${owner} and d.id=k.source and d.rev=k.src and not d.deleted
     join vault_doc t on t.user_id=${owner} and t.id=k.target and t.rev=k.dst and not t.deleted
   ), found as (
     update discovery_alert a set source_rev=k.src,target_rev=k.dst,kind=k.kind from work k
     where a.user_id=${owner} and a.source=k.source and a.target=k.target and a.kind is null and k.kind is not null
   )
   delete from discovery_alert a using work k
     where a.user_id=${owner} and a.source=k.source and a.target=k.target
       and a.kind is null and k.kind is null and ${!result.indexing || result.embedded === 0}
 `;
  return queue.length > batch.length || (!!result.indexing && result.embedded !== 0);
}

export async function readInbox(sql: Sql, owner: string, refresh = true): Promise<Inbox> {
  const tracked = await sql<{
    source: string;
  }>`select source from discovery_watch where user_id=${owner} order by source`;
  const empty: Inbox = { watches: [], alerts: [], pending: false, more: false };
  if (!tracked.length) return empty;
  await sql`delete from discovery_alert a where a.user_id=${owner} and (
   a.arrived_at<now()-interval '90 days' or
   exists (select 1 from vault_doc d where d.user_id=a.user_id and d.id=a.source and (d.deleted or d.rev<>a.source_rev)) or
   exists (select 1 from vault_doc d where d.user_id=a.user_id and d.id=a.target and (d.deleted or d.rev<>a.target_rev))
 )`;
  const pending = refresh && (await evaluate(sql, owner));
  const unread = await sql<Alert>`
   select a.source,a.target,a.kind from discovery_alert a
   join vault_doc d on d.user_id=a.user_id and d.id=a.source and d.rev=a.source_rev and not d.deleted
   join vault_doc t on t.user_id=a.user_id and t.id=a.target and t.rev=a.target_rev and not t.deleted
   where a.user_id=${owner} and a.kind is not null order by arrived_at desc,source,target limit ${SHOWN + 1}
 `;
  const ids = [...new Set([...tracked.map((w) => w.source), ...unread.map((a) => a.target)])];
  const current = await eligible(sql, owner, ids);
  const allowed = new Set(current.map((d) => d.id));
  if (!(await unchanged(sql, owner, current))) return empty;
  const watches = tracked.map((w) => w.source).filter((id) => allowed.has(id));
  const alerts = unread.filter((a) => watches.includes(a.source) && allowed.has(a.target));
  return { watches, alerts: alerts.slice(0, SHOWN), pending, more: alerts.length > SHOWN };
}
