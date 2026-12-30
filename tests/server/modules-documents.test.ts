import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { withoutPauses, type Step } from "../../src/domain/desk/clock.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Tablas, Aplicaciones, Office, Firmas, Dibujos, Descubrimiento and Mesa off, and on again: what
 * they made is still read, not changed, and is as it was afterwards (docs/MODULES-DESIGN.md).
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.COLLABORA_URL = "http://office.test";

type Functions = Record<string, (call?: any) => Promise<any>>;
let door: typeof import("../../src/server/modules.ts");
let forget: () => void;
let tables: Functions;
let apps: Functions;
let links: Functions;
let drawings: Functions;
let latex: Functions;
let signatures: Functions;
let table = "";
let app = "";
let drawing = "";
let source = "";
let pdf = "";

const turn = async (id: string, on: boolean) => {
  await sql`update app_plugin set enabled = ${on} where id = ${id}`;
  forget();
};
const as = (who: string, data: object) => ({ as: who, data });
/** What the door and the function itself say, as the application would. */
const refuses = async (name: string) => {
  const [file, fn] = name.split("/");
  return (await door.functionRefusal(`src/server/${file}.functions.ts`, fn!)) !== null;
};
const SCENE = JSON.stringify({ type: "excalidraw", elements: [] });

before(async () => {
  door = (await loadFunctions("modules.ts")) as never;
  forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  tables = (await loadFunctions("table.functions.ts")) as Functions;
  apps = (await loadFunctions("app.functions.ts")) as Functions;
  links = (await loadFunctions("app-link.functions.ts")) as Functions;
  drawings = (await loadFunctions("drawing.functions.ts")) as Functions;
  latex = (await loadFunctions("latex.functions.ts")) as Functions;
  signatures = (await loadFunctions("signature.functions.ts")) as Functions;
  await sql`insert into app_setting (key, value) values ('clamav_enabled', 'false')
    on conflict (key) do update set value = excluded.value`;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  // Everything but what the modules of the documents ask for.
  await sql`insert into app_role (id, name) values ('solo', 'Solo notas')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    select 'solo', permission_key from app_role_permission where role_id = 'miembro'
      and permission_key not in ('tables.use', 'apps.use', 'office.use', 'signatures.use',
        'drawings.use', 'latex.use', 'discovery.use')`;
  await person("eva", "solo");
  await sql`update app_plugin set enabled = true`;
  forget();

  const { createTable } = (await loadFunctions("table.ts")) as any;
  const { createApp } = (await loadFunctions("app.ts")) as any;
  const { putBlob } = (await loadFunctions("blobs.ts")) as any;
  const { pushChanges } = (await loadFunctions("vault.ts")) as any;
  const made = { portfolioId: null, actor: "Root" };
  table = (await createTable(sql, "root", { title: "Inventario", ...made })).id;
  app = (await createApp(sql, "root", { title: "Panel", ...made })).id;
  const file = async (name: string, mime: string, text: string) => {
    const key = `vault/root/${name}`;
    const bytes = new TextEncoder().encode(text);
    await putBlob(sql, key, bytes, mime);
    const now = Date.now();
    const doc = {
      id: name.toLowerCase(),
      title: name,
      portfolioId: null,
      kind: "file",
      content: "",
      file: { name, mime, key, size: bytes.byteLength },
      links: [],
      pinned: false,
      createdAt: now,
      updatedAt: now,
      createdBy: "Root",
      updatedBy: "Root",
    };
    await pushChanges(sql, "root", {
      docs: [doc],
      deletedDocs: [],
      portfolios: [],
      deletedPortfolios: [],
    });
    return doc.id;
  };
  drawing = await file("Plano.excalidraw", "application/vnd.excalidraw+json", SCENE);
  source = await file("Tesis.tex", "application/x-tex", "\\documentclass{article}");
  pdf = await file("Acta.pdf", "application/pdf", "%PDF-1.4");
});
beforeEach(async () => {
  await sql`update app_plugin set enabled = true`;
  forget();
});
after(() => closeDatabase());

test("Tablas off: read and not changed, by the owner either; its form can be withdrawn", async () => {
  const where = { docId: table };
  const { rowId } = await addRow();
  const form = await tables.tableSaveForm!(
    as("root", {
      ...where,
      title: "Pedido",
      description: "",
      publish: true,
      fields: [{ id: "nombre", required: false }],
    }),
  );
  assert.equal(form.ok, true, form.error);
  await turn("tablas", false);
  const seen = await tables.tableOpen!(as("root", where));
  assert.deepEqual(
    [seen.ok, seen.canEdit, seen.canRevoke, seen.rows.length],
    [true, false, true, 1],
  );
  assert.equal((await tables.tableChanges!(as("root", { ...where, since: 0 }))).ok, true);
  assert.equal((await tables.tableRowHistory!(as("root", { ...where, rowId }))).ok, true);
  assert.equal((await addRow()).ok, false);
  for (const name of ["publicFormOpen", "publicFormSubmit", "invitedFormOpen", "tableAddRows"])
    assert.ok(await refuses(`table/${name}`), name);
  assert.equal((await door.pathRefusal(`/api/v1/tables/${table}`))?.status, 403);
  assert.ok(!(await refuses("table/tableRevokeForm")));
  assert.equal((await tables.tableRevokeForm!(as("root", where))).ok, true);
  await turn("tablas", true);
  const back = await tables.tableOpen!(as("root", where));
  assert.deepEqual([back.canEdit, back.rows.length], [true, 1]);
});
async function addRow() {
  const field = { id: "nombre", name: "Nombre", type: "text" };
  if ((await tables.tableOpen!(as("root", { docId: table }))).fields.length === 0)
    assert.equal((await tables.tableSaveField!(as("root", { docId: table, field }))).ok, true);
  const rows = [{ cells: { nombre: "Fila" } }];
  const answer = await tables.tableAddRows!(as("root", { docId: table, rows }));
  const now = await tables.tableOpen!(as("root", { docId: table }));
  return { ok: answer.ok, rowId: now.rows[0]?.id };
}

test("a form for chosen people: they are told, answer and attach; nobody else opens it", async () => {
  for (const who of ["ines", "leo"]) await person(who, "miembro");
  const where = { docId: table };
  const field = { id: "papel", name: "Papel", type: "file" };
  assert.equal((await tables.tableSaveField!(as("root", { ...where, field }))).ok, true);
  const asked = await tables.tableSaveForm!(
    as("root", {
      ...where,
      title: "Encuesta",
      description: "",
      publish: false,
      fields: [
        { id: "nombre", required: true },
        { id: "papel", required: false },
      ],
      userIds: ["ines"],
      orgIds: [],
    }),
  );
  assert.equal(asked.ok, true, asked.error);
  const token: string = asked.form.inviteToken;
  assert.ok(token && !(asked.form.enabled && asked.form.publicToken), "it is not a public link");
  const told = await sql<{ user_id: string }>`
    select user_id from notice where target ->> 'href' = ${`/forms/${token}`}`;
  assert.deepEqual(
    told.map((one) => one.user_id),
    ["ines"],
  );
  const open = (who: string) => tables.invitedFormOpen!(as(who, { token }));
  const send = (who: string, cells: object) => tables.invitedFormSubmit!(as(who, { token, cells }));
  assert.equal((await open("ines")).ok, true);
  assert.equal((await open("leo")).ok, false);
  assert.equal((await send("leo", { nombre: "Leo" })).ok, false);
  assert.equal((await send("ines", {})).ok, false, "what is required is asked for");
  const paper = await tables.invitedFormFile!(
    as("ines", { token, name: "acta.txt", mime: "text/plain", base64: btoa("Hola") }),
  );
  assert.equal(paper.ok, true, paper.error);
  const sent = await send("ines", {
    nombre: "Inés",
    papel: [{ kind: "document", id: paper.id }],
  });
  assert.equal(sent.ok, true, sent.error);
  const rows = (await tables.tableOpen!(as("root", where))).rows;
  const hers = rows.find((row: any) => row.cells.nombre === "Inés");
  assert.match(JSON.stringify(hers.cells.papel), new RegExp(paper.id));
  // Off it opens for nobody, and the same address is good again afterwards.
  await turn("tablas", false);
  for (const name of ["invitedFormOpen", "invitedFormSubmit", "invitedFormFile"])
    assert.ok(await refuses(`table/${name}`), name);
  await turn("tablas", true);
  assert.equal((await open("ines")).ok, true);
});

test("Aplicaciones goes with Tablas: opened, not changed; what is published can be withdrawn", async () => {
  const where = { docId: app };
  const saves = async () => {
    const { design } = await apps.appOpen!(as("root", where));
    return apps.appSave!(
      as("root", {
        ...where,
        rev: design.rev,
        pages: [{ id: "p1", title: "Uno", cards: [] }],
        tables: [],
      }),
    );
  };
  assert.equal((await saves()).ok, true);
  assert.equal((await links.appPublish!(as("root", where))).ok, true);
  for (const id of ["aplicaciones", "tablas"]) {
    await turn(id, false);
    const seen = await apps.appOpen!(as("root", where));
    assert.deepEqual(
      [seen.ok, seen.canEdit, seen.canPublish, seen.published],
      [true, false, true, true],
    );
    assert.equal((await saves()).ok, false);
    assert.equal((await links.appPublish!(as("root", where))).ok, false);
    assert.ok(await refuses("app-link/publicAppOpen"));
    await turn(id, true);
  }
  await turn("aplicaciones", false);
  // The tables are not of it.
  assert.equal((await tables.tableOpen!(as("root", { docId: table }))).canEdit, true);
  assert.equal((await links.appUnpublish!(as("root", where))).ok, true);
  assert.equal((await apps.appOpen!(as("root", where))).canPublish, false);
});

test("Dibujos off: seen and not saved, neither by the address for closing pages", async () => {
  const save = () => drawings.saveDrawing!(as("root", { docId: drawing, content: SCENE }));
  assert.equal((await save()).ok, true);
  await turn("dibujos", false);
  assert.equal((await drawings.readDrawing!(as("root", { docId: drawing }))).content, SCENE);
  assert.equal((await save()).ok, false);
  assert.ok(await refuses("drawing/saveDrawing"));
  assert.equal((await door.pathRefusal(`/api/drawings/${drawing}`))?.status, 403);
  await turn("dibujos", true);
  assert.equal((await save()).ok, true);
});

test("LaTeX off is only its compiler, as before; a role without it only reads", async () => {
  const content = "\\documentclass{article}\\begin{document}Hola\\end{document}";
  await turn("latex", false);
  assert.equal((await latex.saveLatex!(as("root", { docId: source, content }))).ok, true);
  assert.equal((await latex.readLatex!(as("root", { docId: source }))).content, content);
  const answer = await latex.compileLatexDoc!(as("root", { docId: source, source: content }));
  assert.equal(answer.error, "La extensión LaTeX está desactivada.");
});

test("Office off: it says there is no editor to open, and what was open does not save", async () => {
  const office = (await loadFunctions("office.functions.ts")) as Functions;
  await turn("office", false);
  assert.equal((await office.officeStatus!()).enabled, true);
  assert.ok(await refuses("office/officeSession"));
  for (const path of ["/wopi/files/x", "/wopi/files/x/contents"])
    assert.equal((await door.pathRefusal(path))?.status, 403, path);
});

test("Firmas off: nothing to sign nor asked for, and what was asked for comes back", async () => {
  const where = { docId: pdf };
  const box = { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.1 };
  const place = () => signatures.placeSignature!(as("root", { ...where, userId: "root", box }));
  await sql`insert into doc_signature (id, owner_id, doc_id, signer_id, signer_name, requested_by, requested_by_name,
    requested_at, status, page, box_x, box_y, box_w, box_h, fingerprint, note)
    values ('f1', 'root', ${pdf}, 'root', 'Root', 'root', 'Root', 0, 'pending', 1, 0.1, 0.1, 0.2, 0.1, '', '')`;
  const state = () => signatures.signatureState!(as("root", where));
  assert.deepEqual([(await state()).canRequest, (await state()).rows.length], [true, 1]);
  assert.equal((await signatures.myPendingSignatures!({ as: "root" })).length, 1);
  await turn("firmas", false);
  assert.deepEqual([(await state()).ok, (await state()).rows.length], [false, 0]);
  assert.deepEqual(await signatures.myPendingSignatures!({ as: "root" }), []);
  assert.deepEqual(await signatures.signaturePeople!(as("root", where)), []);
  assert.equal((await place()).ok, false);
  assert.ok(await refuses("signature/signPdf"));
  await turn("firmas", true);
  assert.equal((await state()).rows.length, 1);
});

test("Descubrimiento off: each part says there is nothing, and what was kept stays", async () => {
  const spaces = (await loadFunctions("smart-spaces.functions.ts")) as Functions;
  const topics = (await loadFunctions("topics.functions.ts")) as Functions;
  const feed = (await loadFunctions("discovery.functions.ts")) as Functions;
  const organize = (await loadFunctions("organize.functions.ts")) as Functions;
  const list = () => spaces.smartSpaces!(as("root", { action: "list" }));
  await spaces.smartSpaces!(
    as("root", { action: "create", name: "PDF", query: "ext:pdf", topic: false }),
  );
  await turn("descubrimiento", false);
  await assert.rejects(list());
  await assert.rejects(feed.discoveryFeed!(as("root", { action: "list" })));
  assert.equal((await topics.searchTopics!(as("root", { query: "agua" }))).state, "off");
  assert.equal(await organize.recommendFolder!(as("root", { source: pdf })), null);
  await turn("descubrimiento", true);
  assert.equal((await list()).length, 1);
});

test("a role without them reads what is its own, and makes nothing", async () => {
  await sql`update vault_doc set user_id = 'eva' where id = ${drawing}`;
  assert.equal((await drawings.readDrawing!(as("eva", { docId: drawing }))).ok, true);
  const answer = await drawings.saveDrawing!(as("eva", { docId: drawing, content: SCENE }));
  assert.equal(answer.error, "Tu rol no puede cambiar dibujos.");
  const mcp = (await loadFunctions("mcp/tools.ts")) as any;
  const { readUserProfile } = (await loadFunctions("profile.ts")) as any;
  const names = async (who: string) => {
    const { tools } = mcp.vaultTools(sql, who, await readUserProfile(sql, who), "es", {
      extensions: await mcp.activeExtensions(sql),
    });
    return tools.map((tool: any) => tool.spec.name) as string[];
  };
  const hers = await names("eva");
  for (const name of ["query_table", "read_app", "create_note"])
    assert.ok(hers.includes(name), name);
  for (const name of ["create_table", "set_table_cell", "save_app_card", "create_office_file"])
    assert.ok(!hers.includes(name), name);
  assert.ok((await names("root")).includes("create_table"));
});

test("Mesa off: its portal is closed and its time does not count; the projects go on", async () => {
  const { moduleOn } = door;
  const periods = () =>
    sql<{ from_at: number; to_at: number | null }>`select from_at, to_at from desk_pause`;
  await sql`delete from desk_pause`;
  await turn("mesa", false);
  assert.equal(await moduleOn(sql, "proyectos"), true);
  assert.ok(await refuses("desk/deskTickets"));
  // Turning off what it needs too is the same time, not another.
  await turn("proyectos", false);
  await turn("mesa", true);
  assert.deepEqual(
    (await periods()).map((one) => one.to_at),
    [null],
  );
  await turn("proyectos", true);
  const [one, ...more] = await periods();
  assert.equal(more.length, 0);
  assert.ok(Number(one!.to_at) >= Number(one!.from_at));
});

test("a clock without the time the service desk was off", () => {
  const open = (at: number): Step => ({ at, statusId: "new", closed: false });
  const done = (at: number): Step => ({ at, statusId: "done", closed: true });
  const runs = (steps: Step[]) => steps.map((step) => [step.at, !step.closed]);
  // Going on through it.
  assert.deepEqual(runs(withoutPauses([open(10)], [{ from: 20, to: 30 }])), [
    [10, true],
    [20, false],
    [30, true],
  ]);
  // Closed meanwhile, opened meanwhile, before it all, and still off.
  assert.deepEqual(runs(withoutPauses([open(10), done(25)], [{ from: 20, to: 30 }])), [
    [10, true],
    [20, false],
    [30, false],
  ]);
  assert.deepEqual(runs(withoutPauses([open(25)], [{ from: 20, to: 30 }])), [[30, true]]);
  assert.deepEqual(runs(withoutPauses([open(40)], [{ from: 20, to: 30 }])), [[40, true]]);
  assert.deepEqual(runs(withoutPauses([open(10)], [{ from: 20, to: null }])), [
    [10, true],
    [20, false],
  ]);
  assert.equal(
    withoutPauses(
      [open(10)],
      [
        { from: 20, to: 30 },
        { from: 40, to: 50 },
      ],
    ).filter((step) => !step.closed).length,
    3,
  );
});
