import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";
import type { SmartSpace } from "../../src/server/smart-spaces.functions.ts";
after(closeDatabase);
await person("uno", "miembro");
await person("dos", "miembro");
const { smartSpaces } = await loadFunctions("smart-spaces.functions.ts");
const call = (as: string, data: unknown) =>
  smartSpaces!({ as, data }) as unknown as Promise<SmartSpace[]>;
const rule = { action: "create", name: "Loja", query: "dengue in:Loja ext:pdf", topic: false };
test("las reglas pertenecen a una cuenta y conservan el modo, no el resultado", async () => {
  const [space] = await call("uno", rule);
  assert.equal(space!.query, rule.query);
  assert.deepEqual(await call("dos", { action: "list" }), []);
  await assert.rejects(call("dos", { action: "list", owner: "uno" }));
  await assert.rejects(call("dos", { action: "remove", id: space!.id, revision: 1 }));
  await assert.rejects(call("uno", { ...rule, name: "loja" }));
  const [updated] = await call("uno", { ...space, topic: true, action: "edit", name: "Campo" });
  assert.equal(updated!.revision, 2);
  assert.equal(updated!.topic, true);
  await assert.rejects(call("uno", { action: "remove", id: space!.id, revision: 1 }));
  assert.deepEqual(await call("uno", { action: "remove", id: space!.id, revision: 2 }), []);
});
test("rechaza consultas inválidas y limita el número de espacios por persona", async () => {
  for (const query of ["", "  ", "x".repeat(513)])
    await assert.rejects(call("uno", { ...rule, query }));
  await assert.rejects(call("uno", { ...rule, topic: true, query: "ext:pdf" }));
  await sql`insert into smart_space(owner_id,id,name,query,topic) select 'uno','id'||i,'regla'||i,'in:Loja',false from generate_series(1,40)i`;
  await assert.rejects(call("uno", rule));
  assert.equal((await call("dos", rule)).length, 1);
});
