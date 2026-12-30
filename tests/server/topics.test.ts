import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { DEFAULT_POLICY } from "../../src/domain/classification.ts";
import { closeDatabase, loadFunctions, sql, person } from "./server-functions.ts";

// These fixtures test word-based links in isolation. Model-on access tests live in embeddings.test.ts.
delete process.env.GRAFITO_EMBEDDINGS;
const { topicMatches } = (await loadFunctions(
  "index/topics.ts",
)) as unknown as typeof import("../../src/server/index/topics.ts");
const { searchTopics } = await loadFunctions("topics.functions.ts");
after(closeDatabase);
await person("a", "miembro");
await person("b", "miembro");

async function add(user: string, id: string, body: string, rev = 1) {
  await sql`insert into vault_doc (user_id,id,title,kind,content,file_name,created_at,updated_at,rev)
    values (${user},${id},'Sin título','file','',${id + ".txt"},1,1,${rev})`;
  await sql`insert into doc_index (user_id,doc_id,title,kind,body)
    values (${user},${id},'Sin título','file',${body})`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    values (${user},${id},${rev},${body.length},true,'',${rev})`;
}

beforeEach(async () => {
  await sql`delete from app_setting where key in ('index_blocked_ext','classification_policy')`;
  await sql`update app_source set enabled=true where id='documents'`;
  await sql`delete from content_index`;
  await sql`delete from doc_index`;
  await sql`delete from vault_doc`;
  await add("a", "one", "Dengue notificación cantonal");
  await add("a", "two", "Dengue Aedes criaderos");
  await add("a", "three", "Recorrido de criaderos de Aedes");
  await add("b", "private", "Dengue reservado");
});

test("una consulta y la comparación solo usan el índice actual del propietario", async () => {
  const result = await topicMatches(sql, "a", { query: "dengue" });
  assert.equal(result.state, "ok");
  assert.deepEqual(result.matches.map((hit) => hit.id).sort(), ["one", "three", "two"]);
  assert.deepEqual(
    (await topicMatches(sql, "b", { query: "dengue" })).matches.map((hit) => hit.id),
    ["private"],
  );
  assert.equal((await topicMatches(sql, "a", { source: "private" })).state, "absent");
  assert.deepEqual(await topicMatches(sql, "a", { query: "dengue" }), result);
  assert.ok(!JSON.stringify(result).includes("reservado"));
});

test("revocación, papelera y nueva revisión se aplican aun con la caché caliente", async () => {
  await topicMatches(sql, "a", { query: "dengue" });
  await sql`update vault_doc set deleted=true where id='one'`;
  await sql`update vault_doc set rev=2 where id='two'`;
  assert.deepEqual((await topicMatches(sql, "a", { query: "dengue" })).matches, []);
  await sql`update content_index set rev=2, indexed_at=2 where doc_id='two'`;
  await sql`update doc_index set body='Otra cosa' where doc_id='two'`;
  assert.deepEqual((await topicMatches(sql, "a", { query: "dengue" })).matches, []);
  assert.equal((await topicMatches(sql, "a", { query: "otra" })).matches[0]?.id, "two");
});

test("las exclusiones de extensión, clasificación, fuente y estado tienen prioridad", async () => {
  await topicMatches(sql, "a", { query: "dengue" });
  await sql`insert into app_setting(key,value) values ('index_blocked_ext','txt')`;
  assert.deepEqual((await topicMatches(sql, "a", { query: "dengue" })).matches, []);
  await sql`delete from app_setting where key='index_blocked_ext'`;
  await sql`insert into app_setting(key,value) values ('classification_policy',${JSON.stringify({ ...DEFAULT_POLICY, internal: { ...DEFAULT_POLICY.internal, index: false } })})`;
  assert.deepEqual((await topicMatches(sql, "a", { query: "dengue" })).matches, []);
  await sql`delete from app_setting where key='classification_policy'`;
  await sql`update content_index set ok=false where doc_id='one'`;
  await sql`update content_index set error='skipped' where doc_id='two'`;
  assert.deepEqual((await topicMatches(sql, "a", { query: "dengue" })).matches, []);
  await sql`update app_source set enabled=false where id='documents'`;
  assert.equal((await topicMatches(sql, "a", { query: "dengue" })).state, "off");
});

test("el cliente no elige el propietario ni envía rutas o consultas sin límite", async () => {
  for (const data of [
    { query: "dengue", owner: "b" },
    { query: "  " },
    { query: "x".repeat(161) },
    { source: "two", query: "tres" },
    { source: "one", anchor: { seq: -1, rev: "1", stamp: "1" } },
    { source: "one", anchor: { seq: 4096, rev: "1", stamp: "1" } },
    { source: "one", anchor: { seq: 0, rev: "1", stamp: "1", text: "Otro texto" } },
    { source: "one", anchor: { seq: null, rev: "1", stamp: "abc" } },
    { query: "dengue", anchor: { seq: 0, rev: "1", stamp: "1" } },
    { shareId: "p", source: "1" },
  ]) {
    await assert.rejects(searchTopics!({ as: "a", data }));
  }
});

test("limita las sugerencias, avisa del recorte e incluye el centro aunque sea antiguo", async () => {
  await sql`insert into vault_doc (user_id,id,title,kind,content,created_at,updated_at,rev)
    select 'a','md-'||n,'Nota','markdown','Dengue de Loja',2,n+2,1 from generate_series(1,501) n`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body)
    select user_id,id,title,kind,case when updated_at > 490 then 'Dengue notificación cantonal' else content end
    from vault_doc where kind='markdown'`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    select user_id,id,rev,length(content),true,'',rev from vault_doc where kind='markdown'`;
  const list = await topicMatches(sql, "a", { query: "dengue" });
  assert.equal(list.limited, true);
  assert.equal(list.matches.length, 500);
  assert.equal(
    list.matches.some((match) => match.id === "one"),
    false,
  );
  const focus = await topicMatches(sql, "a", { source: "one" });
  assert.equal(focus.state, "ok");
  assert.equal(focus.matches.length, 12);
  assert.ok(focus.matches.every((match) => match.id !== "one"));
});
