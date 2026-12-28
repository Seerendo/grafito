import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

delete process.env.GRAFITO_EMBEDDINGS;
const { readInbox, updateWatch } = (await loadFunctions(
  "index/discovery-watch.ts",
)) as unknown as typeof import("../../src/server/index/discovery-watch.ts");
const { topicMatches } = (await loadFunctions(
  "index/topics.ts",
)) as unknown as typeof import("../../src/server/index/topics.ts");
const { discoveryFeed } = await loadFunctions("discovery.functions.ts");
after(closeDatabase);
await person("ana", "miembro");
await person("eve", "miembro");
const base =
  "Vigilancia epidemiológica de dengue por cantones y provincias del sur de Ecuador con registro semanal de casos y análisis de brotes comunitarios para equipos territoriales y hospitales de referencia";
async function add(owner: string, id: string, text: string, index = true) {
  await sql`insert into vault_doc(user_id,id,title,kind,content,file_name,created_at,updated_at,rev) values(${owner},${id},${id},'file','',${id + ".txt"},1,1,1)`;
  await sql`insert into doc_index(user_id,doc_id,title,kind,body) values(${owner},${id},${id},'file',${text})`;
  if (index)
    await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at) values(${owner},${id},1,${text.length},true,'',1)`;
}
const watch = { action: "follow", source: "base" } as const;
beforeEach(async () => {
  await sql`delete from app_setting where key='index_blocked_ext'`;
  await sql`delete from content_index`;
  await sql`delete from doc_index`;
  await sql`delete from vault_doc`;
  await add("ana", "base", base);
  await add("ana", "existing", base);
});
test("una suscripción no avisa por archivos antiguos, ediciones o reindexaciones", async () => {
  await updateWatch(sql, "ana", watch);
  await updateWatch(sql, "ana", watch);
  await sql`update content_index set indexed_at=2`;
  await sql`update vault_doc set title='Nuevo' where id='existing'`;
  await add("eve", "private", base);
  assert.deepEqual(await readInbox(sql, "ana"), {
    alerts: [],
    watches: ["base"],
    pending: false,
    more: false,
  });
  await assert.rejects(updateWatch(sql, "eve", watch));
  await assert.rejects(discoveryFeed!({ as: "ana", data: { action: "list", owner: "eve" } }));
});
test("las novedades esperan al índice, se entregan una vez y se descartan sin borrar el archivo", async () => {
  await updateWatch(sql, "ana", watch);
  await add("ana", "new", base, false);
  assert.equal((await readInbox(sql, "ana")).alerts.length, 0);
  await sql`insert into content_index(user_id,doc_id,rev,chars,ok,error,indexed_at) values('ana','new',1,${base.length},true,'',2)`;
  await add("ana", "unrelated", "Tarifas de alojamiento en la sierra");
  const inbox = await readInbox(sql, "ana");
  assert.deepEqual(inbox.alerts, [{ source: "base", target: "new", kind: "same" }]);
  assert.deepEqual(await readInbox(sql, "ana"), inbox);
  await updateWatch(sql, "eve", { action: "dismiss", source: "base", target: "new" });
  assert.equal((await readInbox(sql, "ana")).alerts.length, 1);
  await updateWatch(sql, "ana", { action: "dismiss", source: "base", target: "new" });
  assert.equal((await readInbox(sql, "ana")).alerts.length, 0);
  assert.equal((await sql`select id from vault_doc where id='new'`).length, 1);
});
test("las versiones probables se distinguen de una sección común y una afinidad temática", async () => {
  await updateWatch(sql, "ana", watch);
  await add("ana", "revised", base.replace("semanal", "mensual"));
  await add(
    "ana",
    "partial",
    "Introducción a los sistemas geográficos para uso urbano. " +
      base.split(" ").slice(0, 14).join(" ") +
      " Un anexo sobre presupuesto anual de carreteras y modelos financieros para entidades municipales.",
  );
  await add("ana", "topic", "Dengue epidemiológica vigilancia brotes comunitarios");
  const graph = await topicMatches(sql, "ana", { source: "base" });
  const findings = new Map(graph.matches.map((m) => [m.id, m.finding]));
  assert.equal(findings.get("existing")?.kind, "same");
  assert.equal(findings.get("revised")?.kind, "version");
  assert.equal(findings.get("partial")?.kind, "partial");
  assert.equal(findings.get("topic")?.kind, "similar");
  const inbox = await readInbox(sql, "ana");
  assert.deepEqual(inbox.alerts.map((a) => a.kind).sort(), ["partial", "similar", "version"]);
  await sql`update vault_doc set deleted=true where id='revised'`;
  await sql`update vault_doc set rev=2 where id='partial'`;
  assert.deepEqual(
    (await readInbox(sql, "ana")).alerts.map((a) => a.kind),
    ["similar"],
  );
  await sql`insert into app_setting(key,value) values('index_blocked_ext','txt')`;
  assert.deepEqual((await readInbox(sql, "ana")).alerts, []);
  await updateWatch(sql, "ana", { action: "stop", source: "base" });
  assert.equal((await sql`select * from discovery_alert`).length, 0);
});
test("una oleada de copias se procesa por lotes y se encuentra incluso sin términos distintivos", async () => {
  await updateWatch(sql, "ana", watch);
  for (let i = 0; i < 8; i++) await add("ana", "copy" + i, base);
  const first = await readInbox(sql, "ana");
  assert.equal(first.alerts.length, 6);
  assert.equal(first.pending, true);
  const rest = await readInbox(sql, "ana");
  assert.equal(rest.alerts.length, 8);
  assert.equal(rest.pending, false);
  assert.equal(new Set(rest.alerts.map((a) => a.target)).size, 8);
  const results = await topicMatches(sql, "ana", { source: "base" });
  assert.equal(results.matches.filter((h) => h.finding?.kind === "same").length, 9);
});
test("un error transitorio del extractor no consume una llegada antes de indexarse", async () => {
  await updateWatch(sql, "ana", watch);
  await add("ana", "retry", base);
  await sql`update content_index set ok=false,error='retry' where doc_id='retry'`;
  assert.equal((await readInbox(sql, "ana")).alerts.length, 0);
  await sql`update content_index set ok=true,error='', indexed_at=2 where doc_id='retry'`;
  assert.equal((await readInbox(sql, "ana")).alerts[0]?.kind, "same");
  await sql`delete from vault_doc where id='base'`;
  assert.equal((await readInbox(sql, "ana")).watches.length, 0);
  assert.equal((await sql`select * from discovery_alert`).length, 0);
});
test("una coincidencia larga se identifica como muestra en el grafo y en el buzón", async () => {
  const body = (base + " ").repeat(300).slice(0, 49153);
  await add("ana", "long", body);
  await updateWatch(sql, "ana", { action: "follow", source: "long" });
  await add("ana", "another", body);
  const hits = await topicMatches(sql, "ana", { source: "long" });
  const found = hits.matches.find((h) => h.id === "another")?.finding;
  assert.equal(found?.kind, "partial");
  assert.equal(found?.sampled, true);
  assert.equal((await readInbox(sql, "ana")).alerts[0]?.kind, "partial");
});
test("seguir dos veces no consume otra plaza y dejar de seguir libera una", async () => {
  for (let i = 0; i < 11; i++) await add("ana", "reference" + i, base);
  await updateWatch(sql, "ana", watch);
  for (let i = 0; i < 11; i++)
    await updateWatch(sql, "ana", { action: "follow", source: "reference" + i });
  await updateWatch(sql, "ana", watch);
  await assert.rejects(updateWatch(sql, "ana", { action: "follow", source: "existing" }), /Límite/);
  await updateWatch(sql, "ana", { action: "stop", source: "base" });
  await updateWatch(sql, "ana", { action: "follow", source: "existing" });
  assert.equal((await readInbox(sql, "ana")).watches.length, 12);
});
test("la caducidad retira avisos y llegadas pendientes sin afectar otras investigaciones", async () => {
  await updateWatch(sql, "ana", watch);
  await add("ana", "old", base);
  assert.equal((await readInbox(sql, "ana")).alerts.length, 1);
  await add("ana", "waiting", base, false);
  await sql`update discovery_alert set arrived_at=now()-interval '91 days' where user_id='ana'`;
  await add("ana", "current", base);
  assert.deepEqual((await readInbox(sql, "ana")).alerts, [
    { source: "base", target: "current", kind: "same" },
  ]);
  assert.equal((await sql`select * from discovery_alert where user_id='ana'`).length, 1);
});
test("ceder un archivo no transfiere el seguimiento ni bloquea el cambio de dueño", async () => {
  const { transferItems } = (await loadFunctions(
    "transfer.ts",
  )) as unknown as typeof import("../../src/server/transfer.ts");
  const give = (id: string) =>
    transferItems(sql, { from: "ana", to: "eve", items: { documents: [id], portfolios: [] } });
  await updateWatch(sql, "ana", watch);
  await add("ana", "fresh", base);
  await add("ana", "pending", base, false);
  await add("ana", "keep", base);
  assert.equal((await readInbox(sql, "ana")).alerts.length, 2);
  await give("fresh");
  await give("pending");
  const feed = await readInbox(sql, "ana");
  assert.deepEqual(feed.watches, ["base"]);
  assert.deepEqual(feed.alerts, [{ source: "base", target: "keep", kind: "same" }]);
  await give("base");
  assert.equal((await sql`select 1 from discovery_watch`).length, 0);
  assert.equal((await sql`select 1 from discovery_alert`).length, 0);
  assert.equal((await sql`select 1 from vault_doc where user_id='eve' and not deleted`).length, 3);
  assert.equal((await readInbox(sql, "eve")).watches.length, 0);
});
