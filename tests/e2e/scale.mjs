/**
 * Growth check for search: fills one vault of the local test stack (project grafito-e2e) with
 * many notes and files, waits for Grafeno to index them, and measures what a person feels
 * (search and a rename through MCP, while indexing runs and after) and what Postgres pays (the
 * plans of the queries the app runs per search and per indexing pass). Not part of `npm test`.
 * Its rows stay under an "e2escale-" member; SCALE_CLEAN=1 removes them.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 SCALE_DOCS=50000 node tests/e2e/scale.mjs
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const DOCS = Number(process.env.SCALE_DOCS ?? 50_000);
/** One document in this many is a file with no text Grafito reads (a photo): it is skipped. */
const FILE_EVERY = 20;
/** Longest wait for indexing to finish, in minutes. */
const WAIT_MIN = Number(process.env.SCALE_WAIT_MIN ?? 60);
const stamp = Date.now();

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
const query = async (text, values = []) => (await pool.query(text, values)).rows;

if (process.env.SCALE_CLEAN === "1") {
  const users = await query(`select id from "user" where id like 'e2escale-%'`);
  for (const { id } of users) {
    for (const table of [
      "content_index",
      "index_state",
      "doc_index",
      "vault_doc",
      "vault_state",
      "api_token",
      "app_user_role",
    ])
      await query(`delete from ${table} where user_id = $1`, [id]);
    await query(`delete from "user" where id = $1`, [id]);
  }
  console.log(`removed ${users.length} scale members and their rows`);
  await pool.end();
  process.exit(0);
}

async function member() {
  const id = `e2escale-${randomUUID()}`;
  const login = `e2escale-${stamp}`;
  await query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, false, now(), now())`,
    [id, login, `${login}@grafito.app`],
  );
  await query(
    `insert into app_user_role (user_id, role_id, login_name) values ($1, 'miembro', $2)`,
    [id, login],
  );
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'scale', $3, $4)`,
    [randomUUID(), id, token.slice(0, 10), createHash("sha256").update(token).digest("hex")],
  );
  return { id, token };
}

let rpcId = 1;
async function tool(token, name, args = {}) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: rpcId++,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const answer = await response.json();
  return {
    error: answer.result?.isError,
    data: JSON.parse(answer.result?.content?.[0]?.text ?? "{}"),
  };
}

/** Milliseconds of `fn`, run `times` times: p50, p95 and max. */
async function timed(times, fn) {
  const spent = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    await fn(i);
    spent.push(performance.now() - start);
  }
  spent.sort((a, b) => a - b);
  const at = (q) => Math.round(spent[Math.min(spent.length - 1, Math.floor(q * spent.length))]);
  return { p50: at(0.5), p95: at(0.95), max: Math.round(spent[spent.length - 1]) };
}

/** Execution time of a query's plan, and the large tables it reads whole. */
async function plan(text, values = []) {
  const rows = await query(`explain (analyze, format json) ${text}`, values);
  const root = rows[0]["QUERY PLAN"][0];
  const scans = [];
  const walk = (node) => {
    const read = (node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0);
    if (node["Node Type"] === "Seq Scan" && read > 5000) scans.push(node["Relation Name"]);
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(root.Plan);
  return { ms: Math.round(root["Execution Time"] * 10) / 10, seqScans: scans.join(" ") || "-" };
}

// Words with a skewed frequency, as text has: a few very common, most rare.
const WORDS = 4000;
const words = (count) =>
  `(select string_agg('p' || (1 + floor(power(random(), 3) * ${WORDS}))::int, ' ')
     from generate_series(1, ${count}) where i > 0)`;

const owner = await member();
console.log(`member ${owner.id}`);
const now = Date.now();

let t0 = performance.now();
await query(`insert into vault_state (user_id) values ($1) on conflict do nothing`, [owner.id]);
for (let start = 0; start < DOCS; start += 10_000) {
  const end = Math.min(DOCS, start + 10_000);
  await query(
    `insert into vault_doc (user_id, id, title, kind, content, file_name, file_mime, created_at, updated_at, rev)
     select $1, gen_random_uuid()::text,
       case when i % ${FILE_EVERY} = 0 then 'Foto ' || i else 'Nota escala ' || i end,
       case when i % ${FILE_EVERY} = 0 then 'file' else 'markdown' end,
       case when i % ${FILE_EVERY} = 0 then '' else
         '# Nota escala ' || i || E'\\n\\n' || ${words(150)} ||
         case when i % 1000 = 1 then ' marcadorraro' else '' end ||
         case when i % 500 = 3 then ' Ver [[Nota escala 77]].' else '' end
       end,
       case when i % ${FILE_EVERY} = 0 then 'foto-' || i || '.png' else null end,
       case when i % ${FILE_EVERY} = 0 then 'image/png' else null end,
       $2::bigint + i, $2::bigint + i, i
     from generate_series($3::int, $4::int) i`,
    [owner.id, now, start + 1, end],
  );
}
// As the app does (nextRevision): the vault's revision covers every document written.
await query(`update vault_state set revision = $2 where user_id = $1`, [owner.id, DOCS]);
await query(`analyze vault_doc`);
const linking = Math.floor((DOCS - 3) / 500) + 1;
console.log(`${DOCS} documents inserted in ${Math.round(performance.now() - t0)} ms`);

// While Grafeno indexes, the app must stay quick: a search every few seconds.
const pending = async () =>
  Number(
    (
      await query(
        `select count(*)::int as n from vault_doc d
         left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
         where d.user_id = $1 and not d.deleted and (c.doc_id is null or c.rev <> d.rev)`,
        [owner.id],
      )
    )[0].n,
  );
const during = [];
const indexStart = performance.now();
let left = await pending();
while (left > 0) {
  if (performance.now() - indexStart > WAIT_MIN * 60_000) {
    console.log(`\ngave up waiting after ${WAIT_MIN} min, ${left} pending`);
    break;
  }
  const start = performance.now();
  await tool(owner.token, "search_notes", { query: "p1 p2" });
  during.push(performance.now() - start);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  left = await pending();
  const minutes = ((performance.now() - indexStart) / 60_000).toFixed(1);
  process.stdout.write(`\r${minutes} min, ${left} pending      `);
}
const indexMin = (performance.now() - indexStart) / 60_000;
during.sort((a, b) => a - b);
console.log(
  `\nindexed in ${indexMin.toFixed(1)} min (${Math.round(DOCS / (indexMin * 60))} documents/s); ` +
    `search while indexing: p50 ${Math.round(during[Math.floor(during.length / 2)] ?? 0)} ms, ` +
    `max ${Math.round(during[during.length - 1] ?? 0)} ms`,
);

const states = await query(
  `select d.kind, c.ok, c.chars = 0 as empty, count(*)::int as n from content_index c
   join vault_doc d on d.user_id = c.user_id and d.id = c.doc_id
   where c.user_id = $1 group by 1, 2, 3 order by 1, 2, 3`,
  [owner.id],
);
console.table(states);

const results = {
  "common word": await timed(20, () => tool(owner.token, "search_notes", { query: "p1" })),
  "two words": await timed(20, (i) =>
    tool(owner.token, "search_notes", { query: `p${1 + i} p${2 + i}` }),
  ),
  "typing (prefix)": await timed(20, (i) =>
    tool(owner.token, "search_notes", { query: `p${10 + i} p3` }),
  ),
  "rare word": await timed(20, () => tool(owner.token, "search_notes", { query: "marcadorraro" })),
  "note by title": await timed(20, (i) =>
    tool(owner.token, "read_note", { id: `Nota escala ${101 + i}` }),
  ),
};
const rare = await tool(owner.token, "search_notes", { query: "marcadorraro" });
console.log(
  `rare word: ${rare.data.total ?? rare.data.documents?.length ?? "?"} found of ${Math.ceil(DOCS / 1000)} expected`,
);
const photo = await tool(owner.token, "search_notes", { query: "foto" });
console.log(`files without text found by search: ${photo.data.documents?.length ?? 0}`);

// A rename rewrites the wiki links of every note that has them.
const target = (
  await query(`select id from vault_doc where user_id = $1 and title = 'Nota escala 77'`, [
    owner.id,
  ])
)[0].id;
let start = performance.now();
const renamed = await tool(owner.token, "update_note", {
  id: target,
  title: "Nota escala renombrada",
});
results["rename with links"] = { p50: Math.round(performance.now() - start), p95: "-", max: "-" };
const relinked = Number(
  (
    await query(
      `select count(*)::int as n from vault_doc where user_id = $1 and content like '%[[Nota escala renombrada]]%'`,
      [owner.id],
    )
  )[0].n,
);
console.log(
  `rename: ${renamed.error ? JSON.stringify(renamed.data) : "ok"}, ${relinked} of ${linking} links rewritten`,
);
console.table(results);

// What Postgres pays per search and per indexing pass, at this size.
const ids = (await query(`select id from vault_doc where user_id = $1 limit 40`, [owner.id])).map(
  (row) => row.id,
);
const plans = {
  "search: 40 hits read by id": await plan(
    `select d.id, d.title, d.content from vault_doc d where d.user_id = $1 and not d.deleted
       and d.id = any(string_to_array($2, E'\\n'))`,
    [owner.id, ids.join("\n")],
  ),
  "title lookup (free title, reference)": await plan(
    `select title from vault_doc where user_id = $1 and not deleted
       and (lower(title) = lower($2) or (lower(title) ~>=~ lower($3) and lower(title) ~<~ lower($4)))`,
    [owner.id, "Nota escala 77", "Nota escala 77 ", "Nota escala 77!"],
  ),
  "rename: notes changed since indexing": await plan(
    `select d.id from vault_doc d where d.user_id = $1 and not d.deleted and d.kind = 'markdown'
       and d.rev > $2`,
    [
      owner.id,
      Number(
        (await query(`select rev from index_state where user_id = $1`, [owner.id]))[0]?.rev ?? -1,
      ),
    ],
  ),
  "index pass: vaults behind their mark": await plan(
    `select s.user_id from vault_state s left join index_state i on i.user_id = s.user_id
     where i.user_id is null or s.revision > i.rev limit 20`,
  ),
  "index pass: one vault's changes": await plan(
    `select d.id from vault_doc d left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
     where d.user_id = $1 and d.rev > coalesce((select rev from index_state where user_id = $1), -1)
       and case when d.deleted then c.doc_id is not null else c.doc_id is null or c.rev <> d.rev end
     order by d.rev limit 200`,
    [owner.id],
  ),
  "reconcile (every 30 min): all documents": await plan(
    `select d.id from vault_doc d left join content_index c on c.user_id = d.user_id and c.doc_id = d.id
     where not d.deleted and (c.doc_id is null or c.rev <> d.rev) order by d.updated_at asc limit 200`,
  ),
  "reconcile (every 30 min): removed documents": await plan(
    `select c.user_id, c.doc_id from content_index c
     left join vault_doc d on d.user_id = c.user_id and d.id = c.doc_id and not d.deleted
     where d.id is null limit 500`,
  ),
  "admin board counts": await plan(
    `select (select count(*)::int from vault_doc where not deleted),
       count(*) filter (where ok)::int, count(*) filter (where not ok)::int from content_index`,
  ),
};
console.table(plans);
await pool.end();
