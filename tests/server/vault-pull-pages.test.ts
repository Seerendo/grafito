import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  collectPull,
  firstPull,
  type PullCursor,
  type PullPage,
} from "../../src/domain/vault/pull-pages.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

const vault = await loadFunctions("vault.functions.ts");
const pull = (as: string, since: number, page?: PullCursor): Promise<PullPage> =>
  vault.pullVault!({
    as,
    data: { since, ...(page ? { page } : {}) },
  }) as unknown as Promise<PullPage>;
after(closeDatabase);
before(async () => {
  await person("ana", "miembro");
  await person("leo", "miembro");
  await sql`insert into vault_state (user_id, revision) values ('ana', 10), ('leo', 10)`;
  // 1,030 documents + 4,500 folders share one revision: a cursor using only rev would skip rows.
  await sql`
    insert into vault_portfolio(user_id,id,name,rev,deleted)
    select 'ana', 'p'||lpad(g::text,4,'0'), 'Carpeta '||g, 10, g%91=0
    from generate_series(1,4500) g
  `;
  await sql`
    insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev,deleted)
    select 'ana', 'd'||lpad(g::text,4,'0'), 'Nota '||g, 'markdown',
      case when g%90=0 then repeat('😀"\\',120000) else repeat('dengue ',400) end,
      1,1,10,g%97=0 from generate_series(1,1030) g
  `;
  await sql`insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev)
    values ('leo','d0001','PRIVATE','markdown','other owner',1,1,10)`;
});

test("authenticated bounded pull equals legacy pull, including same-revision tombstones and byte-heavy rows", async () => {
  const all = await pull("ana", 0);
  let requests = 0;
  const paged = await collectPull(
    async (cursor) => {
      requests++;
      const got = await pull("ana", 0, cursor);
      assert.ok(got.docs.length + got.deletedDocs.length <= 4096);
      assert.ok(got.portfolios.length + got.deletedPortfolios.length <= 4096);
      assert.ok(Buffer.byteLength(JSON.stringify(got)) < 17 * 1024 * 1024);
      assert.ok(!got.docs.some((d) => d.title === "PRIVATE"));
      return got;
    },
    () => true,
  );
  assert.ok(requests > 1);
  assert.ok(paged);
  const sort = <T extends { id: string }>(rows: T[]) =>
    rows.sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(paged.revision, all.revision);
  assert.deepEqual(sort(paged.docs), sort(all.docs));
  assert.deepEqual(sort(paged.portfolios), sort(all.portfolios));
  assert.deepEqual(paged.deletedDocs.sort(), all.deletedDocs.sort());
  assert.deepEqual(paged.deletedPortfolios.sort(), all.deletedPortfolios.sort());
  assert.deepEqual(
    (await pull("leo", 0, firstPull)).docs.map((d) => d.title),
    ["PRIVATE"],
  );
  assert.deepEqual(await pull("ana", 10, firstPull), {
    revision: 10,
    docs: [],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
    next: null,
  });
});

test("a change behind the cursor is retrieved using the first watermark", async () => {
  let first = true;
  const paged = await collectPull(
    async (cursor) => {
      const got = await pull("ana", 0, cursor);
      if (first) {
        first = false;
        assert.ok(got.next);
        await sql`update vault_state set revision=11 where user_id='ana'`;
        await sql`update vault_doc set rev=11,content='late edit' where user_id='ana' and id='d0001'`;
        await sql`update vault_portfolio set rev=11,deleted=true where user_id='ana' and id='p0001'`;
      }
      return got;
    },
    () => true,
  );
  assert.equal(paged?.revision, 10);
  assert.notEqual(paged?.docs.find((d) => d.id === "d0001")?.content, "late edit");
  const delta = await collectPull(
    (cursor) => pull("ana", paged!.revision, cursor),
    () => true,
  );
  assert.equal(delta?.revision, 11);
  assert.equal(delta?.docs[0]?.content, "late edit");
  assert.deepEqual(delta?.deletedPortfolios, ["p0001"]);
});

test("a row larger than a page travels whole and alone, and the rest still arrives", async () => {
  await person("eva", "miembro");
  await sql`insert into vault_state (user_id, revision) values ('eva', 1)`;
  await sql`insert into vault_portfolio(user_id,id,name,rev) values ('eva','p1','Carpeta',1)`;
  // Bytes from before the file storage that could not be moved to it.
  await sql`
    insert into vault_doc(user_id,id,title,kind,content,file_name,file_mime,file_data,created_at,updated_at,rev)
    values ('eva','a','Antes','markdown','hola',null,null,null,1,1,1),
      ('eva','b','Viejo','file','','viejo.bin','application/x',repeat('x',20000000),1,1,1),
      ('eva','c','Después','markdown','hola',null,null,null,1,1,1)
  `;
  const pages: PullPage[] = [];
  const paged = await collectPull(
    async (cursor) => {
      const got = await pull("eva", 0, cursor);
      pages.push(got);
      return got;
    },
    () => true,
  );
  assert.deepEqual(
    paged?.docs.map((doc) => doc.id),
    ["a", "b", "c"],
  );
  assert.equal(paged?.docs[1]?.file?.dataUrl?.length, 20_000_000);
  assert.deepEqual(
    paged?.portfolios.map((folder) => folder.id),
    ["p1"],
  );
  const alone = pages.find((page) => page.docs.some((doc) => doc.id === "b"));
  assert.equal(alone?.docs.length, 1);
  assert.equal(alone?.portfolios.length, 0);
});

test("invalid cursors do not reach storage", async () => {
  await assert.rejects(
    vault.pullVault!({ as: "ana", data: { since: 0, page: { docs: 42, portfolios: false } } }),
  );
  await assert.rejects(vault.pullVault!({ as: "ana", data: { since: -1, page: firstPull } }));
});

test(
  "large initial pull succeeds beyond a single RPC serialization budget",
  { skip: process.env.VAULT_PULL_SCALE !== "1" },
  async () => {
    await person("grande", "miembro");
    // Only the disposable PGLite fixture: skip full-text indexing on the synthetic bulk load.
    // The pull uses the primary/revision indexes, both of which stay enabled.
    await sql`drop index if exists vault_doc_content_trgm`;
    await sql`alter table vault_doc disable trigger discovery_arrival`;
    await sql`insert into vault_state(user_id,revision) values ('grande',1)`;
    await sql`
    insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev)
    select 'grande','bulk-'||lpad(g::text,5,'0'),'Nota '||g,'markdown',repeat('0123456789',180),1,1,1
    from generate_series(1,35010) g
  `;
    await sql`
    insert into vault_portfolio(user_id,id,name,rev)
    select 'grande','folder-'||lpad(g::text,5,'0'),'Carpeta '||g,1
    from generate_series(1,8861) g
  `;
    const started = performance.now();
    let calls = 0;
    let maximum = 0;
    let total = 0;
    const result = await collectPull(
      async (cursor) => {
        const got = await pull("grande", 0, cursor);
        const bytes = Buffer.byteLength(JSON.stringify(got));
        maximum = Math.max(maximum, bytes);
        total += bytes;
        calls++;
        return got;
      },
      () => true,
    );
    assert.ok(result);
    assert.equal(result.docs.length, 35010);
    assert.equal(new Set(result.docs.map((doc) => doc.id)).size, 35010);
    assert.equal(result.portfolios.length, 8861);
    assert.equal(new Set(result.portfolios.map((folder) => folder.id)).size, 8861);
    assert.ok(total > 32 * 1024 * 1024);
    assert.ok(maximum < 17 * 1024 * 1024, String(maximum));
    assert.ok(calls < 20, `${calls} requests, one after another`);
    console.log({ calls, maximum, total, ms: Math.round(performance.now() - started) });
  },
);
