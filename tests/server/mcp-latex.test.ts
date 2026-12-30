import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";
import { translate } from "../../src/domain/i18n.ts";

/**
 * LaTeX documents from an assistant (server/mcp/tools/latex.ts): a .tex file and not a note,
 * compiled when it is saved. The compiler here is one that answers as docker/latex does.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

const service = createServer((request, response) => {
  if (request.url === "/health") return void response.end("ok");
  let source = "";
  request.setEncoding("utf8");
  request.on("data", (part: string) => (source += part));
  request.on("end", () => {
    if (source.includes("\\end{document}")) return void response.end(`%PDF ${source.length}`);
    response.statusCode = 422;
    response.end(JSON.stringify({ error: "Línea 2: Emergency stop.", log: "x".repeat(9000) }));
  });
});

let mcp: typeof import("../../src/server/mcp/tools.ts");
let forget: () => void;
let profileOf: (sql: unknown, id: string) => Promise<any>;

before(async () => {
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  process.env.LATEX_URL = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  mcp = (await loadFunctions("mcp/tools.ts")) as never;
  forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  profileOf = ((await loadFunctions("profile.ts")) as any).readUserProfile;
  await sql`insert into app_role (id, name) values ('autor', 'Autor'), ('lector', 'Lector')`;
  await sql`insert into app_role_permission (role_id, permission_key) values
    ('autor', 'notes.read'), ('autor', 'notes.create'), ('autor', 'notes.edit'),
    ('autor', 'files.upload'), ('autor', 'portfolios.manage'), ('autor', 'latex.use'), ('lector', 'notes.read')`;
  // There is no antivirus here: with it on, nothing is saved without its answer.
  await sql`insert into app_setting (key, value) values ('clamav_enabled', '0')
    on conflict (key) do update set value = '0'`;
  await person("ana", "autor");
  await person("blas", "autor");
  await person("leo", "lector");
});
after(async () => {
  service.close();
  await closeDatabase();
});

async function assistant(who: string) {
  const tools = mcp.vaultTools(sql, who, await profileOf(sql, who), "es", {
    extensions: await mcp.activeExtensions(sql),
  });
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const outcome = await tools.run({ name, arguments: args });
    return { ...JSON.parse(outcome.text), isError: outcome.isError };
  };
  return { names: tools.tools.map((one) => one.spec.name), run };
}

const TOOLS = ["create_latex", "update_latex", "save_latex_pdf"];
const SOURCE = "\\documentclass{article}\n\\begin{document}\nHola $x$, hola.\n\\end{document}\n";
const files = (name: string) => sql<{
  id: string;
  kind: string;
  file_mime: string;
  folder: string;
}>`
  select id, kind, file_mime, portfolio_id as folder from vault_doc where file_name = ${name}`;

test("a document is a .tex file where it was asked for, and says it compiles", async () => {
  const ana = await assistant("ana");
  const folder = await ana.run("create_portfolio", { name: "Arquitectura" });
  const made = await ana.run("create_latex", {
    title: "Arquitectura.tex",
    content: SOURCE,
    portfolio_id: folder.id,
  });
  assert.equal(made.isError, false, JSON.stringify(made));
  assert.equal(made.file_name, "Arquitectura.tex");
  assert.equal(made.compiles, true);
  const [row] = await files("Arquitectura.tex");
  assert.deepEqual(
    { kind: row!.kind, mime: row!.file_mime, folder: row!.folder },
    { kind: "file", mime: "application/x-tex", folder: folder.id },
  );
  assert.match((await ana.run("read_note", { id: made.id })).content, /Hola \$x\$, hola\./);
});

test("one that does not compile is kept, and says why; mending a piece makes it compile", async () => {
  const ana = await assistant("ana");
  const made = await ana.run("create_latex", { title: "Roto", content: "\\begin{document}\nA A" });
  assert.equal(made.isError, false);
  assert.equal(made.compiles, false);
  assert.match(made.compile_error, /Línea 2/);
  assert.equal(made.log.length, 3000);

  const twice = await ana.run("update_latex", { id: made.id, find: "A", replace: "B" });
  assert.match(twice.error, /varias veces/);
  const none = await ana.run("update_latex", { id: made.id, find: "Z", replace: "B" });
  assert.match(none.error, /no está en el documento/);
  const empty = await ana.run("update_latex", { id: made.id });
  assert.equal(empty.isError, true);

  // What goes in is put as it is: $& is not a pattern.
  const mended = await ana.run("update_latex", {
    id: made.id,
    find: "A A",
    replace: "$& \\end{document}",
  });
  assert.equal(mended.isError, false, JSON.stringify(mended));
  assert.equal(mended.compiles, true);
  const read = await ana.run("read_note", { id: made.id });
  assert.equal(read.content, "\\begin{document}\n$& \\end{document}");
  assert.equal((await ana.run("list_versions", { id: made.id })).versions.length, 2);
});

test("its PDF is kept beside it, and over the one there only when asked", async () => {
  const ana = await assistant("ana");
  const [tex] = await files("Arquitectura.tex");
  const made = await ana.run("save_latex_pdf", { id: tex!.id });
  assert.equal(made.isError, false, JSON.stringify(made));
  const [pdf] = await files("Arquitectura.pdf");
  assert.equal(pdf!.folder, tex!.folder);
  assert.equal(pdf!.file_mime, "application/pdf");

  const again = await ana.run("save_latex_pdf", { id: tex!.id });
  assert.match(again.error, /Ya hay un PDF/);
  const over = await ana.run("save_latex_pdf", { id: tex!.id, replace: true });
  assert.equal(over.id, pdf!.id);
  assert.equal((await files("Arquitectura.pdf")).length, 1);

  const broken = await ana.run("create_latex", { title: "Sin fin", content: "x" });
  const no = await ana.run("save_latex_pdf", { id: broken.id });
  assert.match(no.error, /no compila/);
  assert.equal((await files("Sin fin.pdf")).length, 0);
});

test("only LaTeX, only one's own, and only with the role and the extension", async () => {
  const ana = await assistant("ana");
  const note = await ana.run("create_note", { title: "Nota suelta", content: "Hola" });
  assert.match((await ana.run("update_latex", { id: note.id, content: SOURCE })).error, /LaTeX/);
  const [tex] = await files("Arquitectura.tex");
  const blas = await assistant("blas");
  for (const [name, args] of [
    ["update_latex", { content: "otro" }],
    ["save_latex_pdf", {}],
  ] as const)
    assert.equal((await blas.run(name, { id: tex!.id, ...args })).isError, true, name);
  assert.match((await ana.run("read_note", { id: tex!.id })).content, /Hola/);

  assert.deepEqual(
    (await assistant("leo")).names.filter((name) => TOOLS.includes(name)),
    [],
  );
  assert.deepEqual(
    ana.names.filter((name) => TOOLS.includes(name)),
    TOOLS,
  );
  await sql`update app_plugin set enabled = false where id = 'latex'`;
  forget();
  assert.deepEqual(
    (await assistant("ana")).names.filter((name) => TOOLS.includes(name)),
    [],
  );
});

test("what the tools say is also in English", () => {
  for (const { spec } of mcp.ALL_TOOLS.filter((tool) => TOOLS.includes(tool.spec.name))) {
    assert.notEqual(translate("en", spec.description), spec.description, spec.name);
    for (const [key, property] of Object.entries(spec.parameters.properties))
      assert.notEqual(translate("en", property.description), property.description, key);
  }
});
