import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, beforeEach, test } from "node:test";
import { INDEX_CAP, READ_CAP } from "../../src/domain/search-text.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * A long file is searched and read whole (server/index, server/mcp/corpus.ts). The search engine
 * is stood in for: it keeps what it is given, and says when it is asked for fragments.
 */

type Texts = Map<string, { title: string; body: string }>;
const engine = { texts: new Map() as Texts, fragments: 0 };
(globalThis as Record<string, unknown>).__engine = {
  put: (records: { id: string; props: { title: string; body: string } }[]) => {
    for (const { id, props } of records) engine.texts.set(id, props);
  },
  find: (query: string, options: { fragments?: boolean }) => {
    if (options.fragments) engine.fragments += 1;
    const words = query.match(/[\p{L}\p{N}]+/gu)!;
    return [...engine.texts]
      .filter(([, { title, body }]) => words.every((word) => `${title} ${body}`.includes(word)))
      .map(([id, { body }]) => {
        const at = body.indexOf(words[0]!);
        const text = body.slice(at, at + 40);
        const matches = [[0, words[0]!.length]];
        return { id, fragments: options.fragments ? [{ field: "body", text, matches }] : [] };
      });
  },
};
registerHooks({
  resolve: (name, context, next) =>
    /index\/grafeno-text(\.ts)?$|^\.\/grafeno-text/.test(name)
      ? { url: "engine:", shortCircuit: true }
      : next(name, context),
  load: (url, context, next) =>
    url === "engine:"
      ? {
          format: "module",
          shortCircuit: true,
          source: `
            export class GrafenoUnavailable extends Error {}
            export const docSpace = (name) => name;
            export const putTexts = async (space, records) => globalThis.__engine.put(records);
            export const deleteTexts = async () => {};
            export const dropOrphanTextNamespaces = async () => {};
            export const findTexts = async (space, query, limit, options = {}) =>
              globalThis.__engine.find(query, options);
            export const grafenoSearchUp = async () => true;
            export const grafenoSearchConfigured = () => true;
          `,
        }
      : next(url, context),
});
after(closeDatabase);

const load = async <T>(name: string) => (await loadFunctions(name)) as unknown as T;
const { indexStep } = await load<typeof import("../../src/server/index/run.ts")>("index/run.ts");
const { queryContent } =
  await load<typeof import("../../src/server/index/query.ts")>("index/query.ts");
const { openCorpus } = await load<typeof import("../../src/server/mcp/corpus.ts")>("mcp/corpus.ts");

await person("owner", "miembro");
const long = (length: number) => "la ley dice algo. ".repeat(length / 18 + 1).slice(0, length);
let rev = 0;
async function file(id: string, text: string) {
  rev += 1;
  await sql`
    insert into vault_doc (user_id, id, title, kind, content, file_name, file_mime, file_data,
      created_at, updated_at, rev)
    values ('owner', ${id}, ${`Archivo ${id}`}, 'file', '', ${`${id}.txt`}, 'text/plain',
      ${`data:text/plain;base64,${Buffer.from(text).toString("base64")}`}, 1, 1, ${rev})
  `;
  await sql`insert into vault_state (user_id, revision) values ('owner', ${rev})
    on conflict (user_id) do update set revision = excluded.revision`;
}
type Read = {
  content: string;
  source: string;
  truncated: boolean;
  next_offset?: number;
  length: number;
  index_capped?: boolean;
};
async function read(id: string, offset: number) {
  const corpus = openCorpus(sql, "owner", { canShare: true, canWorkspaces: true } as never, "Ana");
  return (await corpus.readNote(id, offset)).result as unknown as Read;
}

beforeEach(async () => {
  engine.texts.clear();
  engine.fragments = 0;
  for (const table of ["vault_doc", "doc_index", "content_index", "index_state"])
    await sql.query(`delete from ${table}`);
});

test("what is at the end of a long file is found and read", async () => {
  await file("ley", `\n\n${long(400_000)} El faro verde abre a las siete.`);
  await indexStep(sql);
  const [hit] = (await queryContent(sql, "owner", "faro verde"))!;
  assert.equal(hit?.id, "ley");
  assert.match(hit!.snippet, /El faro verde abre/);
  assert.equal(engine.fragments, 0, "the engine is not asked to read the texts again");
  const end = await read("ley", 398_000);
  assert.equal(end.source, "índice");
  assert.match(end.content, /El faro verde abre a las siete\.$/);
  assert.equal(end.truncated, false);
});

test("words that are apart are shown where the engine says, with punctuation too", async () => {
  await file("uno", "El faro, verde, abre.");
  await file("dos", "El faro del puerto es verde.");
  await indexStep(sql);
  const hits = (await queryContent(sql, "owner", "faro verde"))!;
  assert.equal(engine.fragments, 1);
  const shown = new Map(hits.map((hit) => [hit.id, hit.passages.map((one) => one.match)]));
  assert.deepEqual(shown.get("uno"), ["faro, verde"]);
  assert.deepEqual(shown.get("dos"), ["faro"]);
});

test("past what is indexed, an assistant goes on in the file, without a gap", async () => {
  // Blank at the start, and at the very place where it is cut.
  const text = `${long(INDEX_CAP - 1)} ${"x".repeat(5000)} fin del archivo`;
  await file("enorme", `${"\n".repeat(40)}${text}`);
  await indexStep(sql);
  assert.equal(engine.texts.get("enorme")!.body.length, INDEX_CAP);
  let offset = INDEX_CAP - 9000;
  let got = "";
  for (let turn = 0; turn < 6; turn += 1) {
    const slice = await read("enorme", offset);
    got += slice.content;
    if (!slice.truncated) break;
    offset = slice.next_offset!;
  }
  assert.equal(got, text.slice(INDEX_CAP - 9000));
  assert.equal((await read("enorme", 0)).index_capped, undefined);
});

test("what is past the last limit is said, and what changed is read from the file", async () => {
  await file("sin-fin", long(READ_CAP + 100));
  const last = await read("sin-fin", READ_CAP - 100);
  assert.equal(last.content.length, 100);
  assert.equal(last.index_capped, true);
  await file("nota", "antes");
  await indexStep(sql);
  await sql`update vault_doc set rev = rev + 1, file_data = ${`data:text/plain;base64,${Buffer.from("ahora").toString("base64")}`} where id = 'nota'`;
  assert.equal((await read("nota", 0)).content, "ahora");
});

test("the update indexes again only what had been cut, and keeps finding it meanwhile", async () => {
  await file("corto", "breve");
  await file("largo", `${long(30_000)} faro verde`);
  await indexStep(sql);
  await sql`update content_index set chars = 24000 where doc_id = 'largo'`;
  engine.texts.clear();
  await sql`delete from index_state`;
  await sql`insert into index_state (user_id, rev) values ('owner', ${rev})`;
  const update = readFileSync(
    new URL("../../migrations/0098_index_whole_text.sql", import.meta.url),
    "utf8",
  );
  for (const part of update.split(";").filter((one) => /delete/.test(one))) await sql.query(part);
  assert.equal((await sql`select 1 from doc_index`).length, 2);
  await indexStep(sql);
  assert.deepEqual([...engine.texts.keys()], ["largo"]);
  assert.equal((await sql`select 1 from content_index where chars > 30000`).length, 1);
});

test("filtra el contenido por extensión y ruta antes del límite de la primera página", async () => {
  await file("fuera", "aviso de dengue");
  await file("dentro", "aviso de dengue");
  await sql`insert into vault_portfolio(user_id,id,name,parent_id,rev) values('owner','salud','Salud Pública',null,1), ('owner','loja','Loja','salud',1)`;
  await sql`update vault_doc set portfolio_id='loja' where id='dentro'`;
  await indexStep(sql);
  const scope = { root: "Personal", formats: ["txt"], folder: "salud publica" };
  const rows = await queryContent(sql, "owner", "dengue", 1, scope);
  assert.deepEqual(
    rows?.map((r) => r.id),
    ["dentro"],
  );
  assert.equal(rows?.[0]?.passages[0]?.match, "dengue");
  assert.deepEqual(
    await queryContent(sql, "owner", "dengue", 1, { ...scope, formats: ["pdf"] }),
    [],
  );
});
