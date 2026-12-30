import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { joinPages, type PageRange } from "../../src/domain/vault/pdf-text.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

const { topicMatches } = (await loadFunctions(
  "index/topics.ts",
)) as unknown as typeof import("../../src/server/index/topics.ts");
const { profileStep } = (await loadFunctions(
  "index/profiles.ts",
)) as unknown as typeof import("../../src/server/index/profiles.ts");
after(closeDatabase);
await person("anna", "miembro");
await person("eva", "miembro");

async function add(owner: string, id: string, pages: string[], paginated = true) {
  const map: PageRange[] = [];
  const body = joinPages(pages, map);
  await sql`insert into vault_doc(user_id,id,title,kind,content,file_name,created_at,updated_at,rev)
    values(${owner},${id},'Sin título','file','',${id + ".pdf"},1,1,1)`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body,page_map)
    values(${owner},${id},'Sin título','file',${body},${paginated ? JSON.stringify(map) : null}::jsonb)`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    values(${owner},${id},1,${body.length},true,'',1)`;
}
beforeEach(async () => {
  delete process.env.GRAFITO_EMBEDDINGS;
  await sql`delete from app_setting where key='index_blocked_ext'`;
  await sql`delete from content_index`;
  await sql`delete from doc_index`;
  await sql`delete from vault_doc`;
});

const intro = "🦟 Biblioteca regional. ".repeat(610);
const question = { query: "notificacion centinela" };

test("la última hoja supera los 12 000 caracteres y prevalece sobre una alusión en portada", async () => {
  await add("anna", "study", [
    "Centinela en portada",
    intro,
    "",
    "Notificación centinela de Loja.",
  ]);
  await add("eva", "private", [intro, "Notificación centinela reservada"]);
  const result = await topicMatches(sql, "anna", question);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0]?.id, "study");
  assert.deepEqual(result.matches[0]?.passage, {
    page: 4,
    before: "",
    match: "Notificación centinela",
    after: " de Loja.",
  });
  assert.ok(!JSON.stringify(result).includes("reservada"));
  assert.deepEqual(await topicMatches(sql, "anna", question), result);
  const stored = await sql<{
    page: number;
  }>`select distinct page from discovery_passage where user_id='anna' order by page`;
  assert.deepEqual(
    stored.map((x) => x.page),
    [1, 2, 4],
  );
  await sql`insert into app_setting(key,value) values ('index_blocked_ext','pdf')`;
  assert.deepEqual((await topicMatches(sql, "anna", question)).matches, []);
  await sql`delete from app_setting where key='index_blocked_ext'`;
  await sql`update vault_doc set deleted=true where id='study'`;
  assert.deepEqual((await topicMatches(sql, "anna", question)).matches, []);
  await sql`update content_index set indexed_at=2 where doc_id='study'`;
  assert.equal((await sql`select 1 from discovery_passage where user_id='anna'`).length, 0);
});

test("el índice encuentra un archivo antiguo sin inventar el folio de una extracción anterior", async () => {
  await add("anna", "old", [intro, "Notificación centinela de Loja."], false);
  await profileStep(sql);
  await sql`insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev)
    select 'anna','note-'||n,'Otra','markdown','Lectura',2,n+2,1 from generate_series(1,502) n`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body)
    select user_id,id,title,kind,content from vault_doc where kind='markdown'`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    select user_id,id,1,7,true,'',2 from vault_doc where kind='markdown'`;
  const result = await topicMatches(sql, "anna", question);
  assert.equal(result.limited, true);
  assert.equal(result.matches[0]?.id, "old");
  assert.equal(result.matches[0]?.passage?.match, "Notificación centinela");
  assert.equal(result.matches[0]?.passage?.page, undefined);
});

test("los vectores por fragmento se reutilizan y no se conservan consultas", async (t) => {
  process.env.GRAFITO_EMBEDDINGS = "local";
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const items = JSON.parse(String(init.body)) as string[];
    calls.push(...items);
    const json = JSON.stringify(
      items.map((text) =>
        Array.from({ length: 384 }, (_, i) =>
          Number(i === (text.startsWith("query:") || text.includes("infantil") ? 1 : 2)),
        ),
      ),
    );
    return new Response(json, { headers: { "Content-Length": String(Buffer.byteLength(json)) } });
  });
  await add("anna", "long", [intro, "", "Atención infantil en Catamayo"]);
  await add("eva", "unrelated", ["infantil privado"]);
  const query = { query: "pediatría" };
  const result = await topicMatches(sql, "anna", query);
  assert.equal(result.matches[0]?.semantic, true);
  assert.deepEqual(result.matches[0]?.passage, {
    page: 3,
    before: "",
    match: "Atención infantil en Catamayo",
    after: "",
  });
  assert.ok(!calls.some((x) => x.includes("privado")));
  assert.ok(calls.length <= 97);
  calls.length = 0;
  assert.deepEqual(await topicMatches(sql, "anna", query), result);
  assert.deepEqual(calls, ["query: pediatría"]);
  assert.equal(
    (await sql`select 1 from discovery_passage where 'w.pediatria'=any(buckets)`).length,
    0,
  );
});

test(
  "la comparación local ubica una paráfrasis en una página tardía",
  { skip: process.env.GRAFITO_TEST_EMBEDDINGS !== "1" },
  async () => {
    process.env.GRAFITO_EMBEDDINGS = "local";
    await add("anna", "book", [
      "Factura de venta y contabilidad mensual. ".repeat(35),
      "",
      "Consulta pediátrica y control del recién nacido.",
    ]);
    const result = await topicMatches(sql, "anna", { query: "atención médica a niños" });
    assert.equal(result.matches[0]?.semantic, true);
    assert.equal(result.matches[0]?.passage?.page, 3);
    assert.match(result.matches[0]?.passage?.match ?? "", /pediátrica/);
  },
);

test("un enlace por contexto cita la página donde se leen las palabras de apoyo", async () => {
  await add("anna", "primary", ["Dengue Aedes criaderos"]);
  await add("anna", "related", ["Portada", "", "Inspección de criaderos de Aedes"]);
  const result = await topicMatches(sql, "anna", { query: "dengue" });
  const related = result.matches.find((hit) => hit.id === "related");
  assert.ok(related?.indirect);
  assert.equal(related.passage?.page, 3);
  assert.equal(related.passage?.match, "criaderos de Aedes");
});

test("la red recupera dos páginas lejanas, separa temas y descarta referencias caducadas", async () => {
  const origin = "Notificación centinela de Loja";
  const budget = "Ejecución presupuestaria anual";
  await add("anna", "center", [intro, "", origin]);
  await add("anna", "bridge", [
    budget,
    "",
    "Campaña mensual. ".repeat(720),
    "Notificación centinela fronteriza",
  ]);
  await add("anna", "finance", ["Resumen de ejecución presupuestaria anual"], false);
  await add("anna", "other", ["Control de notificación centinela"], false);
  await add("eva", "private", ["Notificación centinela reservada"]);
  const result = await topicMatches(sql, "anna", { source: "center" });
  assert.equal(result.state, "ok");
  assert.equal(result.limited, true);
  assert.ok(!JSON.stringify(result).includes("reservada"));
  assert.ok(!result.matches.some((hit) => hit.id === "center"));
  const pair = result.matches.find((hit) => hit.id === "bridge")?.pair;
  assert.ok(pair);
  assert.equal(pair.from.quote.page, 3);
  assert.equal(pair.to.quote.page, 4);
  assert.equal(pair.from.quote.match, "Notificación centinela");
  assert.equal(pair.to.quote.match, "Notificación centinela");
  assert.ok(
    (await topicMatches(sql, "anna", { source: "bridge" })).matches.some(
      (hit) => hit.id === "finance" && hit.pair,
    ),
  );
  const follow = { source: "bridge", anchor: pair.to.anchor };
  const next = await topicMatches(sql, "anna", follow);
  assert.equal(next.focus?.page, 4);
  assert.deepEqual(next.matches.map((hit) => hit.id).sort(), ["center", "other"]);
  assert.ok(next.matches.every((hit) => hit.pair?.from.quote.page === 4));
  const inline = next.matches.find((hit) => hit.id === "other")!.pair!.to;
  assert.equal(inline.anchor.seq, null);
  assert.equal(inline.quote.page, undefined);
  const pivot = await topicMatches(sql, "anna", { source: "other", anchor: inline.anchor });
  assert.ok(pivot.matches.some((hit) => hit.id === "bridge" && hit.pair?.to.quote.page === 4));
  assert.equal((await topicMatches(sql, "eva", follow)).state, "absent");
  assert.equal(
    (await topicMatches(sql, "anna", { ...follow, anchor: { ...follow.anchor, seq: 4089 } })).state,
    "absent",
  );
  await sql`update content_index set indexed_at=4 where doc_id='bridge'`;
  assert.equal((await topicMatches(sql, "anna", follow)).state, "absent");
});

test("una cita no se compone con palabras de dos páginas distintas y la clasificación sigue usando perfiles", async () => {
  await add("anna", "left", ["Aedes entomología", "Criaderos domésticos"]);
  await add("anna", "right", ["Aedes criaderos"]);
  const result = await topicMatches(sql, "anna", { source: "left" });
  assert.ok(!result.matches.some((hit) => hit.pair));
  const filing = await topicMatches(sql, "anna", { source: "left" }, "filing");
  assert.ok(filing.matches.some((hit) => hit.id === "right"));
  assert.ok(!filing.matches.some((hit) => hit.pair));
});

test("las citas desaparecen al excluir, modificar o enviar a la papelera el otro documento", async () => {
  await add("anna", "focus", ["Vigilancia sindrómica activa"]);
  await add("anna", "record", ["Vigilancia sindrómica confidencial"]);
  await sql`update vault_doc set file_name='record.priv' where id='record'`;
  const input = { source: "focus" };
  assert.ok((await topicMatches(sql, "anna", input)).matches[0]?.pair);
  await sql`insert into app_setting(key,value) values('index_blocked_ext','priv')`;
  assert.deepEqual((await topicMatches(sql, "anna", input)).matches, []);
  await sql`delete from app_setting where key='index_blocked_ext'`;
  await sql`update vault_doc set deleted=true where id='record'`;
  assert.deepEqual((await topicMatches(sql, "anna", input)).matches, []);
  await sql`update vault_doc set deleted=false,rev=2 where id='record'`;
  assert.deepEqual((await topicMatches(sql, "anna", input)).matches, []);
});

test(
  "una paráfrasis local conecta dos páginas sin palabras idénticas",
  { skip: process.env.GRAFITO_TEST_EMBEDDINGS !== "1" },
  async () => {
    process.env.GRAFITO_EMBEDDINGS = "local";
    await add("anna", "a", [
      "La receta del pan de banana.",
      "",
      "Consulta pediátrica y control del recién nacido.",
    ]);
    await add("anna", "b", [
      "Superficies de una figura geométrica.",
      "Atención médica a niños y bebés.",
    ]);
    await add("anna", "c", ["Factura de venta y contabilidad mensual."]);
    const result = await topicMatches(sql, "anna", { source: "a" });
    const hit = result.matches.find((x) => x.id === "b");
    assert.equal(hit?.semantic, true);
    assert.equal(hit?.pair?.from.quote.page, 3);
    assert.equal(hit.pair.to.quote.page, 2);
    assert.match(hit.pair.to.quote.match, /bebés/);
    assert.ok(!result.matches.some((x) => x.id === "c" && x.pair));
    const next = await topicMatches(sql, "anna", { source: "b", anchor: hit.pair.to.anchor });
    assert.equal(next.matches[0]?.pair?.to.quote.page, 3);
  },
);

test("una arista recupera un destino antiguo por su pasaje, aunque su perfil no lo mencione", async () => {
  await add("anna", "oldPDF", [intro, "Protocolo vigilancia centinela"]);
  await profileStep(sql);
  await add("anna", "current", ["Pautas para vigilancia centinela"]);
  await sql`update vault_doc set updated_at=900 where id='current'`;
  await sql`insert into vault_doc(user_id,id,title,kind,content,created_at,updated_at,rev)
    select 'anna','recent-'||n,'Otra','markdown','Lectura',2,n+2,1 from generate_series(1,501) n`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body)
    select user_id,id,title,kind,content from vault_doc where kind='markdown'`;
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at)
    select user_id,id,1,7,true,'',2 from vault_doc where kind='markdown'`;
  const result = await topicMatches(sql, "anna", { source: "current" });
  assert.equal(result.limited, true);
  assert.equal(result.matches[0]?.id, "oldPDF");
  assert.equal(result.matches[0]?.pair?.to.quote.page, 2);
});

test("los cambios de acceso durante una comparación descartan las dos citas", async (t) => {
  await add("anna", "a", ["Notificación centinela de Loja", "Control cantonal"]);
  await add("anna", "b", ["Campaña", "Notificación centinela fronteriza"]);
  const input = { source: "a" };
  await topicMatches(sql, "anna", input);
  process.env.GRAFITO_EMBEDDINGS = "local";
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const items = JSON.parse(String(init.body)) as string[];
    if (items.includes("passage: Campaña"))
      await sql`insert into app_setting(key,value) values ('index_blocked_ext','pdf')`;
    const json = JSON.stringify(items.map(() => [1, ...Array(383).fill(0)]));
    return new Response(json, { headers: { "Content-Length": String(Buffer.byteLength(json)) } });
  });
  const result = await topicMatches(sql, "anna", input);
  assert.equal(result.state, "failed");
  assert.deepEqual(result.matches, []);
  assert.equal(result.focus, undefined);
});
