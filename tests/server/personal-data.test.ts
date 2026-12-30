import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** «Descargar todos mis datos» (server/personal-data.ts) and «Reindexar». */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

let plan: typeof import("../../src/server/personal-data.ts").planPersonalData;
const ALL = { notes: true, files: true };

async function readAll(allow = ALL): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await plan(sql, "ana", allow)) {
    const body = await entry.read();
    if (body === null) continue;
    out.set(entry.path, await new Response(body as BodyInit).text());
  }
  return out;
}

before(async () => {
  plan = ((await loadFunctions("personal-data.ts")) as any).planPersonalData;
  await person("ana", "admin");
  await person("luis", "miembro");
  const vault = (await loadFunctions("vault.ts")) as any;
  const note = (who: string, title: string, content: string, portfolioId: string | null) =>
    vault.createNote(sql, who, { title, content, portfolioId, actor: who });
  const folder = await vault.createPortfolio(sql, "ana", { name: "Obras", parentId: null });
  await note("ana", "Acta", "lo de ana", folder.id);
  const thrown = await note("ana", "Tirada", "en la papelera", null);
  await sql`update vault_doc set deleted = true, deleted_at = ${Date.now()} where id = ${thrown.id}`;
  await note("luis", "Ajena", "secreto de luis", null);
  await sql`insert into notice (id, user_id, kind, title, created_at)
    values ('n1', 'ana', 'comment', 'aviso de ana', 1), ('n2', 'luis', 'comment', 'aviso de luis', 1)`;
  await sql`insert into chat_conversation (id, kind, name, last_at, created_at) values ('c', 'group', 'Grupo', 1, 1)`;
  for (const [id, who] of [
    ["m1", "ana"],
    ["m2", "luis"],
  ])
    await sql`insert into chat_message (id, conversation_id, seq, author_id, author_name, kind, body, created_at)
      values (${id}, 'c', ${id === "m1" ? 1 : 2}, ${who}, ${who}, 'text', ${`escrito por ${who}`}, 1)`;
});
after(() => closeDatabase());

test("it carries what is theirs, from every module, and nothing of anybody else", async () => {
  const files = await readAll();
  for (const name of [
    "cuenta.json",
    "documentos.json",
    "correo/cuentas.json",
    "calendario/eventos.jsonl",
    "chat/mensajes.jsonl",
    "tablas.jsonl",
    "notificaciones.json",
  ])
    assert.ok(files.has(`datos/${name}`), name);
  for (const [name, text] of files)
    if (name.endsWith(".json")) assert.ok(Array.isArray(JSON.parse(text)), name);
  assert.equal(files.get("documentos/Obras/Acta.md"), "lo de ana");
  assert.equal(files.get("papelera/Tirada.md"), "en la papelera");
  assert.match(files.get("datos/chat/mensajes.jsonl")!, /escrito por ana/);
  assert.match(files.get("datos/notificaciones.json")!, /aviso de ana/);
  const all = [...files].flat().join("\n");
  for (const other of ["secreto de luis", "escrito por luis", "aviso de luis", "Ajena"])
    assert.ok(!all.includes(other), other);
  // Nothing that opens an account.
  assert.ok(!all.includes("original"), "the password");
});

test("with every extension off it carries the same: what is off is still theirs", async () => {
  const names = [...(await readAll()).keys()];
  await sql`update app_plugin set enabled = false`;
  ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice();
  assert.deepEqual([...(await readAll()).keys()], names);
  await sql`update app_plugin set enabled = true`;
  ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice();
});

test("without permission to take notes out, their text does not come", async () => {
  const text = [...(await readAll({ notes: false, files: true }))].flat().join("\n");
  assert.ok(!text.includes("lo de ana") && !text.includes("en la papelera"));
});

test("Reindexar puts every document back in the queue, and only for who watches the system", async () => {
  const functions = await loadFunctions("index.functions.ts");
  const run = (await loadFunctions("index/run.ts")) as any;
  await sql`insert into content_index (user_id, doc_id, rev, chars, ok, error, indexed_at)
    select user_id, id, 1, 9, true, '', 1 from vault_doc where not deleted`;
  assert.equal((await run.readIndexStatus(sql)).pending, 0);
  assert.equal((await functions.reindexContent!({ as: "luis", data: undefined })).ok, false);
  assert.equal((await run.readIndexStatus(sql)).pending, 0);
  assert.equal((await functions.reindexContent!({ as: "ana", data: undefined })).ok, true);
  const status = await run.readIndexStatus(sql);
  assert.equal(status.pending, status.total);
  assert.ok(status.total >= 2);
});
