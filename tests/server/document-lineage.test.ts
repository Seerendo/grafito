import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Document } from "../../src/domain/vault/types.ts";
import { chronology, type Timeline } from "../../src/domain/vault/chronology.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

after(closeDatabase);
await person("ana", "miembro");
await person("eve", "miembro");
const { pushVault } = await loadFunctions("vault.functions.ts");
const { documentTimeline } = await loadFunctions("history.functions.ts");
const { transferItems } = (await loadFunctions(
  "transfer.ts",
)) as unknown as typeof import("../../src/server/transfer.ts");
const write = async (as: string, docs: Document[]) =>
  pushVault!({ as, data: { docs, portfolios: [], deletedDocs: [], deletedPortfolios: [] } });
const read = (docId: string, as = "ana") => documentTimeline!({ as, data: { docId } });
const note = (id: string, at: number, derivedFrom?: string): Document => ({
  id,
  title: id,
  content: id,
  portfolioId: null,
  kind: "markdown",
  pinned: false,
  file: null,
  createdAt: at,
  updatedAt: at,
  createdBy: "Ana",
  updatedBy: "Ana",
  links: [],
  derivedFrom,
});
test("un derivado sincronizado antes del origen se resuelve por ID y se oculta al retirar el origen", async () => {
  const source = note("origen", 1);
  const child = note("resumen", 2, source.id);
  const linked = note("enlace", 3);
  linked.links = [{ targetId: source.id, kind: "referencia" }];
  await write("ana", [child, source, linked]);
  const data = (await read(source.id)) as unknown as Timeline;
  assert.deepEqual(data.family, [{ child: child.id, parent: source.id, at: "2" }]);
  assert.equal(data.versions.length, 1);
  assert.equal((await read(child.id)).family[0].parent, source.id);
  assert.equal(await read(source.id, "eve"), null);
  await assert.rejects(documentTimeline!({ as: "eve", data: { docId: source.id, owner: "ana" } }));
  const events = chronology(source, [child, source, linked], data, true);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["related", "child", "created", "version"],
  );
  assert.equal(chronology(source, [child, source, linked], data, false).length, 3);
  await write("ana", [{ ...child, derivedFrom: "enlace", updatedAt: 4 }]);
  assert.equal((await read(child.id)).family[0].parent, source.id);
  await sql`update vault_doc set deleted=true where id='origen'`;
  assert.deepEqual((await read(child.id)).family, []);
  assert.equal(await read(source.id), null);
  await sql`update vault_doc set deleted=false where id='origen'`;
  await transferItems(sql, {
    from: "ana",
    to: "eve",
    items: { documents: [child.id], portfolios: [] },
  });
  assert.deepEqual((await read(source.id)).family, []);
  assert.equal((await sql`select 1 from vault_derivation`).length, 0);
});
test("un ID externo no establece relación y la purga borra el vínculo", async () => {
  await write("eve", [note("externo", 1)]);
  await write("ana", [note("solo", 10, "externo"), note("hijo", 11, "solo")]);
  assert.deepEqual((await read("solo")).family, [{ parent: "solo", child: "hijo", at: "11" }]);
  await sql`delete from vault_doc where id='solo'`;
  assert.deepEqual((await read("hijo")).family, []);
});
