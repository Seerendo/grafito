import { indexBlocked, type ExtensionRules } from "@/domain/file-extensions";
import { INDEX_CAP, indexBody } from "@/domain/search-text";
import type { Sql } from "@/lib/db";
import type { PageRange } from "@/domain/vault/pdf-text";
import { fileText } from "@/server/files";
import { classesOf, type Classes } from "@/server/classification";
import { readExtensionRules } from "@/server/file-rules";
import { claimJob } from "@/server/jobs";
import { grafeno } from "@/server/graph/grafeno";
import {
  deleteTexts,
  docSpace,
  dropOrphanTextNamespaces,
  GrafenoUnavailable,
  grafenoSearchConfigured,
  grafenoSearchUp,
  putTexts,
} from "@/server/index/grafeno-text";
import { profileStep } from "./profiles";
import { nextMark, type IndexMark } from "@/server/index/mark";
import { getDoc } from "@/server/vault";

/**
 * Background indexing into Grafeno, the search engine (server/index/grafeno-text.ts). The text
 * extracted from files is also kept in `doc_index`, read by id only. Optional OCR runs during extraction.
 * While Grafeno is missing or does not answer, documents wait. One replica runs at a time.
 * Each pass works through a batch for a short time budget,
 * yielding to requests between documents: one document per pass made a 1000-file upload take
 * the better part of an hour, and the app stalled while large PDFs were parsed whole.
 */

const TICK_MS = 800;
const LOCK = "content-index";
/** Documents per batch query (notes go to Grafeno together), and how long a pass works on files. */
const BATCH = 200;
const PASS_MS = 3000;
/** Stale entries removed per pass. */
const FORGET_BATCH = 500;

/** Let pending requests run between documents. */
const yieldToRequests = () => new Promise<void>((resolve) => setImmediate(resolve));

type Pending = {
  user_id: string;
  id: string;
  rev: unknown;
  title: string;
  kind: "markdown" | "file";
  portfolio_id: string | null;
  content: string;
  links_json: string;
  file_name: string | null;
};

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

export async function documentsEnabled(sql: Sql): Promise<boolean> {
  const rows = await sql<{
    enabled: unknown;
  }>`select enabled from app_source where id = 'documents' limit 1`;
  return !rows[0] || flag(rows[0].enabled);
}

async function release(sql: Sql): Promise<void> {
  await sql`update app_setting set value = '0' where key = ${`job:${LOCK}`}`;
}

async function touch(sql: Sql, title: string, error = ""): Promise<void> {
  const now = Date.now();
  await sql`
    insert into index_run (id, current_title, last_error, updated_at)
    values ('content', ${title}, ${error}, ${now})
    on conflict (id) do update set
      current_title = excluded.current_title,
      last_error = case when excluded.last_error = '' then index_run.last_error else excluded.last_error end,
      updated_at = excluded.updated_at
  `;
}

/**
 * Remove a batch of index entries whose document is gone. Deletions within a vault are seen by
 * the revision (deleted rows stay as tombstones); this sweep catches the rest, every few minutes.
 */
async function forgetRemoved(sql: Sql): Promise<boolean> {
  const rows = await sql<{ user_id: string; doc_id: string }>`
    select c.user_id, c.doc_id from content_index c
    left join vault_doc d on d.user_id = c.user_id and d.id = c.doc_id and not d.deleted
    where d.id is null
    limit ${FORGET_BATCH}
  `;
  for (const row of rows) {
    await yieldToRequests();
    await forget(sql, row.user_id, row.doc_id);
  }
  return rows.length > 0;
}

/** Take a deleted document out of Grafeno and of the index tables. */
async function forget(sql: Sql, userId: string, docId: string): Promise<void> {
  await deleteTexts(docSpace(userId), [docId]);
  await sql`delete from content_index where user_id = ${userId} and doc_id = ${docId}`;
  await sql`delete from doc_index where user_id = ${userId} and doc_id = ${docId}`;
}

async function bodyOf(sql: Sql, row: Pending, pages: PageRange[]): Promise<string> {
  const extra = await sql<{ search_text: string }>`
    select search_text from data_meta where owner_id = ${row.user_id} and doc_id = ${row.id} limit 1
  `;
  const cells = extra[0]?.search_text ?? "";
  if (row.kind === "markdown") return indexBody([row.content, cells]);
  const doc = await getDoc(sql, row.user_id, row.id);
  // What the file holds, never its name alone: an unreadable scan, an old .doc or a damaged file
  // gives no text, and is then left out of the index (skip, below), not marked as failed.
  let extracted = "";
  try {
    extracted = doc ? ((await fileText(sql, doc, INDEX_CAP, true, pages)) ?? "") : "";
  } catch {
    extracted = "";
  }
  return indexBody([extracted, cells]);
}

/** Name whose extension decides index rules: the file name, or the note as a .md file. */
function ruleName(row: Pending): string {
  return row.kind === "markdown" ? `${row.title}.md` : (row.file_name ?? "");
}

/** content_index.error of a document left out on purpose: done, not failed. */
const SKIPPED = "skipped";

/**
 * Leave a document out of search, marked done for its revision with no text and no error: one
 * whose extension the administration panel keeps out of the index, or a file with no text
 * Grafito reads.
 */
async function skip(sql: Sql, row: Pending): Promise<void> {
  await sql`delete from doc_index where user_id = ${row.user_id} and doc_id = ${row.id}`;
  await deleteTexts(docSpace(row.user_id), [row.id]);
  await sql`
    insert into content_index (user_id, doc_id, rev, chars, ok, error, indexed_at)
    values (${row.user_id}, ${row.id}, ${Number(row.rev)}, 0, true, ${SKIPPED}, ${Date.now()})
    on conflict (user_id, doc_id) do update set
      rev = excluded.rev, chars = 0, ok = true, error = excluded.error, indexed_at = excluded.indexed_at
  `;
}

async function storeBody(sql: Sql, row: Pending, body: string, pages: PageRange[]): Promise<void> {
  await sql`
    insert into doc_index (user_id, doc_id, title, kind, portfolio_id, body, links_json, updated_at, page_map)
    values (
      ${row.user_id}, ${row.id}, ${row.title}, ${row.kind}, ${row.portfolio_id},
      ${body}, ${row.links_json || "[]"}, now(), ${pages.length ? JSON.stringify(pages) : null}::jsonb
    )
    on conflict (user_id, doc_id) do update set
      title = excluded.title,
      kind = excluded.kind,
      portfolio_id = excluded.portfolio_id,
      body = excluded.body,
      page_map = excluded.page_map,
      links_json = excluded.links_json,
      updated_at = now()
  `;
}

async function markIndexed(sql: Sql, row: Pending, chars: number): Promise<void> {
  await sql`
    insert into content_index (user_id, doc_id, rev, chars, ok, error, indexed_at)
    values (${row.user_id}, ${row.id}, ${Number(row.rev)}, ${chars}, true, '', ${Date.now()})
    on conflict (user_id, doc_id) do update set
      rev = excluded.rev, chars = excluded.chars, ok = true, error = '', indexed_at = excluded.indexed_at
  `;
}

async function markFailed(sql: Sql, row: Pending, error: unknown): Promise<void> {
  const message = (error instanceof Error ? error.message : "No se pudo indexar.").slice(0, 300);
  await sql`
    insert into content_index (user_id, doc_id, rev, chars, ok, error, indexed_at)
    values (${row.user_id}, ${row.id}, ${Number(row.rev)}, 0, false, ${message}, ${Date.now()})
    on conflict (user_id, doc_id) do update set
      rev = excluded.rev, chars = 0, ok = false, error = excluded.error, indexed_at = excluded.indexed_at
  `;
  await touch(sql, row.title, message);
}

/** A file: its text is extracted, then sent to Grafeno on its own; without text it is skipped. */
async function indexOne(sql: Sql, row: Pending, rules: ExtensionRules): Promise<void> {
  if (indexBlocked(ruleName(row), rules)) {
    await skip(sql, row);
    return;
  }
  await touch(sql, row.title);
  try {
    const pages: PageRange[] = [];
    const body = await bodyOf(sql, row, pages);
    if (!body.trim()) {
      await skip(sql, row);
      return;
    }
    await storeBody(sql, row, body, pages);
    // Grafeno not taking it leaves the document pending (GrafenoUnavailable, below).
    await putTexts(docSpace(row.user_id), [{ id: row.id, props: { title: row.title, body } }]);
    await markIndexed(sql, row, body.length);
  } catch (error) {
    if (error instanceof GrafenoUnavailable) throw error;
    await markFailed(sql, row, error);
  }
}

/**
 * Notes and characters per Grafeno request. Measured on a namespace of 40,000 notes: 50 notes
 * took about 270 ms, 200 about 2 s; the cost per note grows with the batch.
 */
const NOTES_PER_REQUEST = 50;
const NOTES_CHARS = 1_000_000;

/**
 * Notes need no extraction: a batch of them is one Grafeno request per owner (and per 50 notes or
 * a megabyte), not one per note, so indexing a large vault again takes minutes, not hours.
 */
async function indexNotes(sql: Sql, notes: Pending[]): Promise<void> {
  if (notes.length === 0) return;
  await touch(sql, notes[notes.length - 1]!.title);
  // A table's cell text, for the whole batch in one query.
  const cells = new Map<string, string>();
  const meta = await sql<{ owner_id: string; doc_id: string; search_text: string }>`
    select m.owner_id, m.doc_id, m.search_text from data_meta m
    join jsonb_to_recordset(${JSON.stringify(notes.map((row) => ({ u: row.user_id, d: row.id })))}::jsonb)
      as k(u text, d text) on m.owner_id = k.u and m.doc_id = k.d
  `;
  for (const row of meta) cells.set(`${row.owner_id}\u0000${row.doc_id}`, row.search_text ?? "");
  const items = notes.map((row) => ({
    row,
    body: indexBody([row.content, cells.get(`${row.user_id}\u0000${row.id}`) ?? ""]),
  }));
  const groups: { owner: string; items: typeof items; chars: number }[] = [];
  for (const item of items) {
    let group = groups.find(
      (each) =>
        each.owner === item.row.user_id &&
        each.chars < NOTES_CHARS &&
        each.items.length < NOTES_PER_REQUEST,
    );
    if (!group) {
      group = { owner: item.row.user_id, items: [], chars: 0 };
      groups.push(group);
    }
    group.items.push(item);
    group.chars += item.body.length + item.row.title.length;
  }
  for (const group of groups) {
    await yieldToRequests();
    await putTexts(
      docSpace(group.owner),
      group.items.map(({ row, body }) => ({ id: row.id, props: { title: row.title, body } })),
    );
    // What was indexed, and its revision, in one statement each.
    const records = JSON.stringify(
      group.items.map(({ row, body }) => ({
        user_id: row.user_id,
        doc_id: row.id,
        title: row.title,
        kind: row.kind,
        portfolio_id: row.portfolio_id,
        body,
        links_json: row.links_json || "[]",
        rev: Number(row.rev),
        chars: body.length,
      })),
    );
    await sql`
      insert into doc_index (user_id, doc_id, title, kind, portfolio_id, body, links_json, updated_at)
      select r.user_id, r.doc_id, r.title, r.kind, r.portfolio_id, r.body, r.links_json, now()
      from jsonb_to_recordset(${records}::jsonb) as r(user_id text, doc_id text, title text,
        kind text, portfolio_id text, body text, links_json text)
      on conflict (user_id, doc_id) do update set
        title = excluded.title,
        kind = excluded.kind,
        portfolio_id = excluded.portfolio_id,
        body = excluded.body,
        page_map = null,
        links_json = excluded.links_json,
        updated_at = now()
    `;
    await sql`
      insert into content_index (user_id, doc_id, rev, chars, ok, error, indexed_at)
      select r.user_id, r.doc_id, r.rev, r.chars, true, '', ${Date.now()}
      from jsonb_to_recordset(${records}::jsonb) as r(user_id text, doc_id text, rev bigint, chars int)
      on conflict (user_id, doc_id) do update set
        rev = excluded.rev, chars = excluded.chars, ok = true, error = '', indexed_at = excluded.indexed_at
    `;
  }
}

type Candidate = Pending & { deleted: unknown; indexed_rev: unknown };

/**
 * Index, skip or forget the rows given; returns those handled. Files stop when the pass's time
 * budget runs out, and the rest waits. Throws GrafenoUnavailable.
 */
async function handle(
  sql: Sql,
  rows: Candidate[],
  rules: ExtensionRules,
  started: number,
): Promise<Set<Candidate>> {
  const done = new Set<Candidate>();
  for (const row of rows) {
    if (!flag(row.deleted)) continue;
    if (row.indexed_rev !== null && row.indexed_rev !== undefined) {
      await forget(sql, row.user_id, row.id);
    }
    done.add(row);
  }
  const live = rows.filter((row) => !done.has(row));
  // Folders classified so that their contents are not searched.
  const classes = new Map<string, Classes>();
  for (const row of live)
    if (!classes.has(row.user_id)) classes.set(row.user_id, await classesOf(sql, row.user_id));
  for (const row of live) {
    if (classes.get(row.user_id)!.allows(row.portfolio_id, "index")) continue;
    await skip(sql, row);
    done.add(row);
  }
  const notes = live.filter(
    (row) => !done.has(row) && row.kind === "markdown" && !indexBlocked(ruleName(row), rules),
  );
  await indexNotes(sql, notes);
  for (const row of notes) done.add(row);
  for (const row of live) {
    if (done.has(row)) continue;
    if (Date.now() - started > PASS_MS) break;
    await yieldToRequests();
    await indexOne(sql, row, rules);
    done.add(row);
  }
  return done;
}

/** Vaults looked at per pass. */
const OWNERS_PER_PASS = 20;
/** The last vault looked at again while its revisions settle: the next pass goes on after it. */
let settlingAfter = "";
/** How often every document is checked against the index, for what the revisions missed. */
const RECONCILE_MS = 30 * 60_000;
let reconciledAt = 0;

/** Do the slow check in the next pass, after something that changes no document's revision. */
export function reconcileSoon(): void {
  reconciledAt = 0;
}

/**
 * The slow check: documents whose indexed revision differs, across every vault, and index
 * entries of documents that are gone. It reads whole tables, so it runs every few minutes, not
 * every pass; it catches a write that took longer than the mark waits (SETTLE_MS).
 */
async function reconcile(sql: Sql, rules: ExtensionRules, started: number): Promise<void> {
  if (Date.now() - reconciledAt < RECONCILE_MS) return;
  reconciledAt = Date.now();
  await forgetRemoved(sql);
  const rows = await sql<Candidate>`
    select d.user_id, d.id, d.rev, d.title, d.kind, d.portfolio_id, d.content, d.links_json,
      d.file_name, d.deleted, c.rev as indexed_rev
    from vault_doc d
    left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
    where not d.deleted and (c.doc_id is null or c.rev <> d.rev)
    order by d.updated_at asc
    limit ${BATCH}
  `;
  // More than one batch behind: the next pass checks again.
  if (rows.length === BATCH) reconciledAt = 0;
  await handle(sql, rows, rules, started);
}

/**
 * One batch from the vaults whose revision moved past their mark; returns how many documents it
 * handled. Throws GrafenoUnavailable.
 */
async function advance(sql: Sql, rules: ExtensionRules, started: number): Promise<number> {
  // New changes first; then the vaults whose last revisions are still settling (nextMark), in
  // turns: with many of them, a document saved late in any is found within a few passes.
  const owners = await sql<{
    user_id: string;
    revision: unknown;
    rev: unknown;
    settle_rev: unknown;
    settle_at: unknown;
    read_rev: unknown;
  }>`
    select s.user_id, s.revision, coalesce(i.rev, -1) as rev, i.settle_rev,
      coalesce(i.settle_at, 0) as settle_at, coalesce(i.read_rev, -1) as read_rev
    from vault_state s left join index_state i on i.user_id = s.user_id
    where i.user_id is null or s.revision > i.rev
    order by i.user_id is not null, s.revision <= i.read_rev,
      s.revision <= i.read_rev and s.user_id <= ${settlingAfter}, s.user_id
    limit ${OWNERS_PER_PASS}
  `;
  if (owners.length === 0) return 0;
  let budget = BATCH;
  let handled = 0;
  for (const owner of owners) {
    if (budget <= 0 || Date.now() - started > PASS_MS) break;
    if (Number(owner.revision) <= Number(owner.read_rev)) settlingAfter = owner.user_id;
    const mark: IndexMark = {
      rev: Number(owner.rev),
      settleRev: owner.settle_rev === null ? null : Number(owner.settle_rev),
      settleAt: Number(owner.settle_at),
      readRev: Number(owner.read_rev),
    };
    const askedAt = Date.now();
    const limit = budget;
    // Only what needs work: changed since it was indexed, or deleted and still indexed.
    const rows = await sql<Candidate>`
      select d.user_id, d.id, d.rev, d.title, d.kind, d.portfolio_id, d.content, d.links_json,
        d.file_name, d.deleted, c.rev as indexed_rev
      from vault_doc d
      left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
      where d.user_id = ${owner.user_id} and d.rev > ${mark.rev}
        and case when d.deleted then c.doc_id is not null
          else c.doc_id is null or c.rev <> d.rev end
      order by d.rev
      limit ${limit}
    `;
    budget -= rows.length;
    const done = await handle(sql, rows, rules, started);
    handled += done.size;
    // Handled in revision order up to here. Several documents may share a revision, so a cut
    // batch stops just below its last one.
    const pending = rows.find((row) => !done.has(row));
    let reached: number;
    if (pending) reached = Number(pending.rev) - 1;
    else if (rows.length === limit) reached = Number(rows[rows.length - 1]!.rev) - 1;
    else reached = Number(owner.revision);
    const next = nextMark(mark, reached, askedAt);
    if (
      next.rev !== mark.rev ||
      next.settleRev !== mark.settleRev ||
      next.readRev !== mark.readRev
    ) {
      await sql`
        insert into index_state (user_id, rev, settle_rev, settle_at, read_rev)
        values (${owner.user_id}, ${next.rev}, ${next.settleRev}, ${next.settleAt}, ${next.readRev})
        on conflict (user_id) do update set rev = greatest(index_state.rev, excluded.rev),
          settle_rev = excluded.settle_rev, settle_at = excluded.settle_at,
          read_rev = excluded.read_rev
      `;
    }
  }
  return handled;
}

/**
 * One pass. Each vault keeps a mark, `index_state.rev`: every document at or below that revision
 * is indexed. A pass looks only at vaults whose revision moved past their mark, and in each only
 * at documents above it that need work, through the (user_id, rev) index. The mark follows a
 * minute behind the last revision (nextMark), for documents saved at the same moment. An idle pass reads a
 * few rows however large the vaults grow, instead of comparing every document with the index.
 */
export async function indexStep(sql: Sql): Promise<void> {
  if (!(await documentsEnabled(sql))) {
    await touch(sql, "");
    return;
  }
  if (!(await grafenoSearchUp())) {
    await touch(sql, "", grafenoUnavailableMessage());
    return;
  }
  // Grafeno is back: its outage is no longer the last error.
  await sql`
    update index_run set last_error = ''
    where id = 'content' and (last_error like 'Grafeno%' or last_error like 'Sin Grafeno%')
  `;
  const started = Date.now();
  const rules = await readExtensionRules(sql);
  try {
    await reconcile(sql, rules, started);
    // Batch after batch until the pass's time runs out: a large upload keeps Grafeno busy
    // instead of waiting for the next tick between batches.
    let handled = await advance(sql, rules, started);
    if (handled === 0) await touch(sql, "");
    while (handled > 0 && Date.now() - started < PASS_MS) {
      await yieldToRequests();
      handled = await advance(sql, rules, started);
    }
  } catch (error) {
    if (!(error instanceof GrafenoUnavailable)) throw error;
    // The rest waits for the next pass that finds Grafeno answering.
    await touch(sql, "", grafenoUnavailableMessage());
  }
}

function grafenoUnavailableMessage(): string {
  return grafenoSearchConfigured()
    ? "Grafeno no responde: el indexado espera."
    : "Sin Grafeno (GRAFENO_URL): no se indexa.";
}

export type IndexStatus = {
  total: number;
  done: number;
  failed: number;
  /** Files left out: kept out by the panel's rules, or without text Grafito reads. */
  skipped: number;
  pending: number;
  current: string;
  lastError: string;
  updatedAt: number;
  engine: "grafeno";
  /** Grafeno answers: indexing runs and search works. */
  engineUp: boolean;
};

export async function readIndexStatus(sql: Sql): Promise<IndexStatus> {
  // Plain counts, no join between the tables: the board refreshes while it is open.
  const counts = await sql<{ total: number; done: number; failed: number; skipped: number }>`
    select
      (select count(*)::int from vault_doc where not deleted) as total,
      count(*) filter (where ok)::int as done,
      count(*) filter (where not ok)::int as failed,
      count(*) filter (where ok and error = ${SKIPPED})::int as skipped
    from content_index
  `;
  const run = await sql<{ current_title: string; last_error: string; updated_at: unknown }>`
    select current_title, last_error, updated_at from index_run where id = 'content' limit 1
  `;
  const total = Number(counts[0]?.total ?? 0);
  const done = Number(counts[0]?.done ?? 0);
  const failed = Number(counts[0]?.failed ?? 0);
  return {
    total,
    done,
    failed,
    skipped: Number(counts[0]?.skipped ?? 0),
    pending: Math.max(0, total - done - failed),
    current: run[0]?.current_title ?? "",
    lastError: run[0]?.last_error ?? "",
    updatedAt: Number(run[0]?.updated_at ?? 0),
    engine: "grafeno",
    engineUp: await grafenoSearchUp(),
  };
}

/** Queue every document for Grafeno again. */
export async function requestReindex(sql: Sql): Promise<void> {
  await sql`delete from content_index`;
  await sql`delete from index_state`;
  reconciledAt = 0;
  const now = Date.now();
  await sql`
    insert into index_run (id, current_title, last_error, updated_at)
    values ('content', '', '', ${now})
    on conflict (id) do update set current_title = '', last_error = '', updated_at = excluded.updated_at
  `;
}

/** How often the search namespaces of owners that are gone are dropped. */
const ORPHAN_MS = 5 * 60_000;
let orphansAt = 0;

/** Drop the search spaces of vaults that no longer exist (server/index/grafeno-text.ts). */
async function dropOrphans(sql: Sql): Promise<void> {
  if (Date.now() - orphansAt < ORPHAN_MS) return;
  orphansAt = Date.now();
  const engine = grafeno();
  if (!engine || !(await grafenoSearchUp())) return;
  try {
    const held = (await engine.namespaces()).map((item) => item.name);
    const owners = await sql<{ user_id: string }>`select user_id from vault_state`;
    await dropOrphanTextNamespaces(
      held,
      owners.map((row) => row.user_id),
    );
  } catch {
    // Grafeno stopped answering: the next check tries again.
    orphansAt = 0;
  }
}

const globalRef = globalThis as typeof globalThis & {
  __grafitoIndexer__?: ReturnType<typeof setInterval>;
};
let busy = false;
let profiling = false;
let afterProfile: Awaited<ReturnType<typeof profileStep>>;
let nextProfile = 0;

// Different lock and timer budget: an offline encoder must not delay normal uploads or search.
async function refreshProfiles(sql: Sql) {
  if (profiling || Date.now() < nextProfile || !grafenoSearchConfigured()) return;
  profiling = true;
  try {
    if (
      !(await documentsEnabled(sql)) ||
      !(await grafenoSearchUp()) ||
      !(await claimJob(sql, "discovery-profile", 10000))
    )
      return;
    try {
      afterProfile = await profileStep(sql, afterProfile);
      nextProfile = Date.now() + (afterProfile ? 1200 : 30000);
    } finally {
      await sql`update app_setting set value='0' where key='job:discovery-profile'`;
    }
  } catch {
    nextProfile = Date.now() + 30000;
    console.error("[index] Discovery profiles will be retried.");
  } finally {
    profiling = false;
  }
}

/** Start the indexing loop once per process. */
export function startContentIndex(): void {
  if (globalRef.__grafitoIndexer__) return;
  globalRef.__grafitoIndexer__ = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        if (!(await claimJob(sql, LOCK, 30_000))) return;
        try {
          await indexStep(sql);
          await dropOrphans(sql);
          void refreshProfiles(sql);
        } finally {
          await release(sql);
        }
      } catch (error) {
        console.error("[index]", error);
      } finally {
        busy = false;
      }
    })();
  }, TICK_MS);
  globalRef.__grafitoIndexer__.unref?.();
}
