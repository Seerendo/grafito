import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, sql, person } from "./server-functions.ts";

delete process.env.GRAFITO_EMBEDDINGS;
for (const key of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY"])
  delete process.env[key];
const load = async <T>(path: string) => (await loadFunctions(path)) as unknown as T;
const { putBlob, readBlob } = await load<typeof import("../../src/server/blobs.ts")>("blobs.ts");
const { suggestFolder, exactCopies } =
  await load<typeof import("../../src/server/index/organize.ts")>("index/organize.ts");
const { findCopies, recommendFolder } = await loadFunctions("organize.functions.ts");
await person("a", "miembro");
await person("b", "miembro");
after(closeDatabase);

async function file(owner: string, id: string, text: string, legacy = false) {
  const bytes = Buffer.from(text);
  const key = `vault/${owner}/${id}`;
  if (!legacy) await putBlob(sql, key, bytes, "text/plain");
  const inline = legacy ? `data:text/plain;base64,${bytes.toString("base64")}` : null;
  await sql`insert into vault_doc(user_id,id,title,kind,content,file_name,file_data,file_key,file_size,created_at,updated_at,rev)
    values(${owner},${id},${id},'file','',${id + ".txt"},${inline},${legacy ? null : key},${legacy ? null : bytes.length},1,1,1)`;
}

async function note(id: string, folder: string | null) {
  const text = "Vigilancia dengue Loja criaderos";
  await sql`insert into vault_doc(user_id,id,title,kind,content,portfolio_id,created_at,updated_at,rev)
    values('a',${id},${id},'markdown',${text},${folder},1,1,1)`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    values('a',${id},1,30,true,'',1)`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body)
    values('a',${id},${id},'markdown',${text})`;
}

beforeEach(async () => {
  await sql`delete from app_setting where key='index_blocked_ext'`;
  for (const table of [
    "vault_doc",
    "vault_portfolio",
    "folder_class",
    "share_item",
    "content_index",
    "doc_index",
    "file_blob",
  ])
    await sql.query(`delete from ${table}`);
  await sql`insert into vault_portfolio(user_id,id,name,parent_id,rev)
    values('a','parent','Personal',null,1),('a','health','Salud','parent',1),('a','misc','Otro',null,1)`;
});

test("las copias se verifican byte a byte incluso con otro nombre y en almacenamiento antiguo", async () => {
  await file("a", "primero", "123456");
  await file("a", "copia", "123456");
  await file("a", "antiguo", "123456", true);
  await file("a", "diferente", "123457");
  await sql`update vault_doc set file_name='primero.txt' where id='diferente'`;
  await file("a", "papelera", "123456");
  await sql`update vault_doc set deleted=true where id='papelera'`;
  await file("b", "ajeno", "123456");
  const result = await findCopies!({ as: "a", data: { source: "primero" } });
  assert.equal(result.state, "ok");
  assert.deepEqual(result.ids.sort(), ["antiguo", "copia"]);
  assert.equal(result.partial, false);
  assert.equal((await exactCopies(sql, "a", "ajeno")).state, "unavailable");
  assert.deepEqual(Buffer.from((await readBlob(sql, "vault/a/primero"))!), Buffer.from("123456"));
  const rows = await sql`select id from vault_doc where not deleted`;
  assert.equal(rows.length, 5);
});

test("informa cuando falta un objeto, aplica exclusiones y rechaza el propietario enviado por el cliente", async () => {
  await file("a", "a", "abc");
  await file("a", "b", "abc");
  await sql`delete from file_blob where key='vault/a/b'`;
  assert.deepEqual(await exactCopies(sql, "a", "a"), { state: "ok", ids: [], partial: true });
  await sql`insert into app_setting(key,value) values('index_blocked_ext','txt')`;
  assert.equal((await exactCopies(sql, "a", "a")).state, "unavailable");
  for (const fn of [findCopies, recommendFolder]) {
    await assert.rejects(fn!({ as: "a", data: { source: "a", owner: "b" } }));
    await assert.rejects(fn!({ as: "a", data: { source: "" } }));
  }
});

test("el clasificador necesita ejemplos, se abstiene en empates y nunca mueve por sí solo", async () => {
  await note("paper", null);
  await note("example1", "health");
  assert.equal(await suggestFolder(sql, "a", "paper"), null);
  await note("example2", "health");
  const hint = await suggestFolder(sql, "a", "paper");
  assert.equal(hint?.folder, "health");
  assert.deepEqual(hint?.examples.sort(), ["example1", "example2"]);
  assert.equal(
    (
      await sql<{
        portfolio_id: string | null;
      }>`select portfolio_id from vault_doc where id='paper'`
    )[0]?.portfolio_id,
    null,
  );
  await note("other1", "misc");
  await note("other2", "misc");
  assert.equal(await suggestFolder(sql, "a", "paper"), null);
  assert.equal(await suggestFolder(sql, "b", "paper"), null);
});

test("no sugiere un destino compartido, heredado, eliminado o con otro nivel de acceso", async () => {
  await note("current", null);
  await note("one", "health");
  await note("two", "health");
  await sql`insert into folder_class(owner_id,portfolio_id,level) values('a','health','confidential')`;
  assert.equal(await suggestFolder(sql, "a", "current"), null);
  await sql`delete from folder_class`;
  await sql`insert into share_item(id,owner_id,kind,target_id,visibility) values('s','a','portfolio','parent','shared')`;
  assert.equal(await suggestFolder(sql, "a", "current"), null);
  await sql`update share_item set target_id='health'`;
  assert.equal(await suggestFolder(sql, "a", "current"), null);
  await sql`delete from share_item`;
  await sql`update vault_portfolio set deleted=true where id='parent'`;
  assert.equal(await suggestFolder(sql, "a", "current"), null);
});
