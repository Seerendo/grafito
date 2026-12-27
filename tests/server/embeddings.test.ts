import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

const { topicMatches } = (await loadFunctions(
  "index/topics.ts",
)) as unknown as typeof import("../../src/server/index/topics.ts");
const { encoder, nearest } = (await loadFunctions(
  "index/embeddings.ts",
)) as unknown as typeof import("../../src/server/index/embeddings.ts");
after(closeDatabase);
await person("anna", "miembro");
await person("eva", "miembro");

let sequence = 0;
async function note(owner: string, id: string, text: string, extension = "txt") {
  const revision = ++sequence;
  await sql`insert into vault_doc(user_id,id,title,kind,content,file_name,created_at,updated_at,rev)
    values(${owner},${id},'Sin título','file','',${id + "." + extension},1,1,${revision})`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body)
    values(${owner},${id},'Sin título','file',${text})`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    values(${owner},${id},${revision},${text.length},true,'',${revision})`;
}

beforeEach(async () => {
  delete process.env.GRAFITO_EMBEDDINGS;
  await sql`delete from app_setting where key='index_blocked_ext'`;
  for (const table of ["vault_doc", "doc_index", "content_index"])
    await sql.query(`delete from ${table}`);
  await note("anna", "focus", "Pediatría y prevención");
  await note("anna", "copy", "Atención de recién nacidos");
  await note("eva", "hidden", "Otra cuenta");
  await note("anna", "excluded", "No indexar", "omit");
  await sql`insert into app_setting(key,value)values('index_blocked_ext','omit')`;
});

const local = { query: "pediatria" };
const vector = (axis: number) => Array.from({ length: 384 }, (_, i) => (i === axis ? 1 : 0));
function response(rows: unknown) {
  const json = JSON.stringify(rows);
  return new Response(json, { headers: { "Content-Length": String(Buffer.byteLength(json)) } });
}

test("ningún destino personalizado, ni cargas o consultas en el modo predeterminado", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("no");
  });
  for (const value of [undefined, "https://example.invalid", "sidecar.example"]) {
    if (value) process.env.GRAFITO_EMBEDDINGS = value;
    const result = await topicMatches(sql, "anna", local);
    assert.equal(result.embedded, undefined);
    assert.equal(result.matches[0]?.id, "focus");
  }
  assert.equal(calls, 0);
  process.env.GRAFITO_EMBEDDINGS = "local";
  const iteration = encoder();
  assert.equal(iteration.sample(Array(70).fill("recent")).length, 70);
  assert.equal(iteration.sample(Array(70).fill("older")).length, 26);
  assert.equal(iteration.sample(["more"]).length, 0);
  assert.equal(encoder().sample(Array(105).fill("new request")).length, 96);
});

test("solo codifica texto propio permitido y vuelve a verificar revisiones al reutilizar vectores", async (t) => {
  const sent: string[] = [];
  const urls: string[] = [];
  process.env.GRAFITO_EMBEDDINGS = "local";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    const texts = JSON.parse(String(init.body)) as string[];
    sent.push(...texts);
    return response(texts.map(() => vector(1)));
  });
  const answer = await topicMatches(sql, "anna", local);
  assert.ok(urls.every((url) => url === "http://127.0.0.1:8765/embed"));
  assert.deepEqual(sent.sort(), [
    "passage: Atención de recién nacidos",
    "passage: Pediatría y prevención",
    "query: pediatria",
  ]);
  assert.equal(answer.embedded, 2);
  assert.deepEqual(
    answer.matches.map((hit) => hit.id),
    ["focus", "copy"],
  );
  assert.equal(answer.matches[1]?.semantic, true);
  assert.equal(answer.matches[0]?.semantic, undefined);
  sent.length = 0;
  const graph = await topicMatches(sql, "anna", { source: "focus" });
  assert.deepEqual(
    graph.matches.map((hit) => hit.id),
    ["copy"],
  );
  assert.deepEqual(sent, []);
  await sql`update vault_doc set rev=rev+1 where id='copy'`;
  const changed = await topicMatches(sql, "anna", local);
  assert.deepEqual(
    changed.matches.map((hit) => hit.id),
    ["focus"],
  );
  assert.deepEqual(sent, ["query: pediatria"]);
});

test("se conservan las coincidencias por palabras tras errores y vectores inválidos", async (t) => {
  process.env.GRAFITO_EMBEDDINGS = "sidecar";
  const fetch = t.mock.method(globalThis, "fetch", async () => response([[0, 1]]));
  for (const bad of [[], [vector(0)], [vector(0), vector(-1)], [vector(0), [0, 1]]]) {
    fetch.mock.mockImplementation(async () => response(bad));
    const result = await topicMatches(sql, "anna", local);
    assert.equal(result.embedded, 0);
    assert.deepEqual(
      result.matches.map((hit) => hit.id),
      ["focus"],
    );
  }
  fetch.mock.mockImplementation(async () => {
    throw new Error("offline");
  });
  assert.equal((await topicMatches(sql, "anna", local)).embedded, 0);
});

test("retirar acceso durante la inferencia invalida el lote", async (t) => {
  process.env.GRAFITO_EMBEDDINGS = "local";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    await sql`update vault_doc set deleted=true where id='copy'`;
    return response((JSON.parse(String(init.body)) as string[]).map(() => vector(1)));
  });
  assert.deepEqual((await topicMatches(sql, "anna", local)).matches, []);
});

test("las coincidencias débiles no entran en la red y el centro se excluye", () => {
  const v = new Float32Array([1, 0]);
  assert.deepEqual(
    nearest(
      v,
      new Map([
        ["weak", new Float32Array([0, 1])],
        ["self", v],
      ]),
      "self",
    ),
    [],
  );
});

test(
  "el modelo multilingüe local reconoce otra forma de expresar la misma idea",
  {
    skip: process.env.GRAFITO_TEST_EMBEDDINGS !== "1",
  },
  async () => {
    process.env.GRAFITO_EMBEDDINGS = "local";
    await note("anna", "paediatrics", "Consulta pediátrica y control del recién nacido.");
    await note("anna", "bills", "Factura de venta y contabilidad mensual");
    await note("anna", "recipe", "La receta del pan de banana");
    await note("anna", "mosquito", "Aedes aegypti y criaderos en agua estancada");
    const child = await topicMatches(sql, "anna", { query: "atención médica a niños" });
    assert.equal(child.embedded, 6);
    assert.ok(child.matches.some((hit) => hit.id === "paediatrics" && hit.semantic));
    const fever = await topicMatches(sql, "anna", {
      query: "mosquito responsable de transmitir dengue",
    });
    assert.equal(fever.matches[0]?.id, "mosquito");
    assert.equal(fever.matches[0]?.semantic, true);
    assert.ok(!fever.matches.some((hit) => hit.id === "bills" || hit.id === "recipe"));
    await sql`update vault_doc set deleted=true where id='mosquito'`;
    const remaining = await topicMatches(sql, "anna", {
      query: "mosquito responsable de transmitir dengue",
    });
    assert.equal(remaining.embedded, 5);
    assert.ok(
      remaining.matches.every((hit) => !["mosquito", "hidden", "excluded"].includes(hit.id)),
    );
  },
);

const { profileStep } = (await loadFunctions(
  "index/profiles.ts",
)) as unknown as typeof import("../../src/server/index/profiles.ts");

test("el índice persistente recupera archivos antiguos y no codifica de nuevo los vectores vigentes", async (t) => {
  process.env.GRAFITO_EMBEDDINGS = "local";
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const texts = JSON.parse(String(init.body)) as string[];
    calls.push(...texts);
    return response(texts.map((s) => (s.includes("relleno") ? vector(4) : vector(2))));
  });
  // Old items have no lexical overlap with the query.
  await sql`insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev)
 select 'anna','new-'||i,'Nota','markdown','relleno',2,2+i,1 from generate_series(1,505)i`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body) select user_id,id,title,kind,content from vault_doc where kind='markdown'`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
 select user_id,id,rev,7,true,'',1 from vault_doc where kind='markdown'`;
  let cursor: Awaited<ReturnType<typeof profileStep>>;
  for (let i = 0; i < 20; i++) {
    cursor = await profileStep(sql, cursor);
    if (!cursor) break;
  }
  assert.equal(cursor, undefined);
  assert.ok(!calls.includes("passage: No indexar"));
  const records = await sql<{
    n: number;
  }>`select count(*)::int as n from discovery_profile where user_id='anna' and embedding is not null`;
  assert.equal(records[0]?.n, 507);
  calls.length = 0;
  const found = await topicMatches(sql, "anna", { query: "infancia" });
  assert.ok(found.matches.some((p) => p.semantic && p.id === "copy"));
  assert.ok(!found.matches.some((p) => p.id === "hidden" || p.id === "excluded"));
  assert.ok(found.embedded! > 96);
  assert.deepEqual(calls, ["query: infancia"]);
  delete process.env.GRAFITO_EMBEDDINGS;
  assert.ok((await topicMatches(sql, "anna", local)).matches.some((p) => p.id === "focus"));
  assert.deepEqual((await topicMatches(sql, "anna", { query: "infancia" })).matches, []);
  // A cold encoder must not get a second budget for the same query's older documents.
  await sql`update discovery_profile set embedding=null where user_id='anna'`;
  process.env.GRAFITO_EMBEDDINGS = "local";
  calls.length = 0;
  const cold = await topicMatches(sql, "anna", local);
  assert.ok(cold.matches.some((p) => p.id === "focus"));
  assert.equal(calls.filter((t) => t.startsWith("passage: ")).length, 96);
  await sql`update content_index set indexed_at=999 where doc_id='focus'`;
  await sql`delete from content_index where doc_id='copy'`;
  assert.equal(
    (await sql`select 1 from discovery_profile where doc_id in ('copy','focus')`).length,
    0,
  );
});

test("no se crean perfiles cuando la fuente está deshabilitada", async () => {
  await sql`update app_source set enabled=false where id='documents'`;
  try {
    await profileStep(sql);
    assert.equal((await sql`select 1 from discovery_profile`).length, 0);
  } finally {
    await sql`update app_source set enabled=true where id='documents'`;
  }
});
