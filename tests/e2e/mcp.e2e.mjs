/**
 * The MCP server (/api/mcp) against the local test stack (project grafito-e2e), as an MCP client
 * would call it, and the screens without the AI assistant in a real browser. Not part of
 * `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   node --test tests/e2e/mcp.e2e.mjs
 *
 * Each run creates fresh "e2emcp-" members with personal tokens.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:18080").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const PASSWORD = "Prueba-Mcp-2026";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito";
const stamp = Date.now();

async function query(text, values = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** A member with a role and a personal token; returns its id, login and token. */
async function member(name, role = "miembro") {
  const login = `e2emcp-${name}-${stamp}`;
  const id = `e2emcp-${randomUUID()}`;
  await query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, false, now(), now())`,
    [id, login, `${login}@grafito.app`],
  );
  await query(
    `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, await hashPassword(PASSWORD)],
  );
  await query(`insert into app_user_role (user_id, role_id, login_name) values ($1, $2, $3)`, [
    id,
    role,
    login,
  ]);
  const token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [randomUUID(), id, token.slice(0, 10), createHash("sha256").update(token).digest("hex")],
  );
  return { id, login, token };
}

let nextId = 1;
async function rpc(token, method, params, raw = false) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  if (raw) return response;
  assert.equal(response.status, 200, `${method} answered ${response.status}`);
  return response.json();
}

/** Call a tool; returns { error, data } with the tool's JSON answer. */
async function tool(token, name, args = {}) {
  const answer = await rpc(token, "tools/call", { name, arguments: args });
  assert.ok(answer.result, `${name}: ${JSON.stringify(answer.error)}`);
  return {
    error: answer.result.isError,
    data: JSON.parse(answer.result.content[0].text),
  };
}

describe("MCP server", () => {
  let owner;
  let viewer;
  let stranger;
  let reader;
  before(async () => {
    owner = await member("owner");
    viewer = await member("viewer");
    stranger = await member("stranger");
    // A role that can only read through the API.
    const role = `e2emcp-lector-${stamp}`;
    await query(`insert into app_role (id, name, fixed) values ($1, $1, false)`, [role]);
    await query(
      `insert into app_role_permission (role_id, permission_key) values ($1, 'notes.read'), ($1, 'api.use'), ($1, 'mcp.use')`,
      [role],
    );
    reader = await member("reader", role);
  });

  test("only a personal token signs in, with the API permission", async () => {
    const none = await rpc(null, "ping", {}, true);
    assert.equal(none.status, 401);
    assert.match(none.headers.get("www-authenticate") ?? "", /Bearer/);
    assert.equal((await rpc("gft_no-es-un-token", "ping", {}, true)).status, 401);
    assert.equal((await rpc("una-sesion-del-navegador", "ping", {}, true)).status, 401);
    assert.equal((await fetch(`${base}/api/mcp`)).status, 405);
    const role = `e2emcp-sinapi-${stamp}`;
    await query(`insert into app_role (id, name, fixed) values ($1, $1, false)`, [role]);
    await query(
      `insert into app_role_permission (role_id, permission_key) values ($1, 'notes.read')`,
      [role],
    );
    const noApi = await member("noapi", role);
    assert.equal((await rpc(noApi.token, "ping", {}, true)).status, 403);
  });

  test("initialize, notifications and the tool list", async () => {
    const init = await rpc(owner.token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "e2e", version: "1" },
    });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "grafito");
    const note = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(note.status, 202);
    const names = (await rpc(owner.token, "tools/list", {})).result.tools.map((item) => item.name);
    for (const name of [
      "whoami",
      "list_portfolios",
      "list_notes",
      "search_notes",
      "read_note",
      "note_outline",
      "markdown_guide",
      "create_note",
      "update_note",
      "update_note_section",
      "create_portfolio",
      "update_portfolio",
      "move_document",
      "delete_note",
      "delete_file",
      "delete_portfolio",
      "list_trash",
      "restore_from_trash",
      "list_versions",
      "read_version",
      "list_comments",
      "add_comment",
      "link_documents",
      "link_pdf_phrase",
      "create_table",
      "create_office_file",
      "create_latex",
      "update_latex",
      "save_latex_pdf",
      "query_table",
      "add_table_row",
      "set_table_cell",
      "delete_table_row",
      "graph_overview",
      "graph_neighbors",
      "graph_path",
      "graph_related",
    ])
      assert.ok(names.includes(name), name);
    const deletion = (await rpc(owner.token, "tools/list", {})).result.tools.find(
      (item) => item.name === "delete_note",
    );
    assert.equal(deletion.annotations.destructiveHint, true);
    assert.deepEqual(deletion.inputSchema.required, ["id", "confirm"]);
    const who = await tool(owner.token, "whoami");
    assert.equal(who.data.login, owner.login);
    assert.ok(who.data.permissions.includes("api.use"));
    assert.ok(!who.data.permissions.includes("ai.use"));
  });

  test("notes and portfolios: create, read, rename, move, comment, versions, links", async () => {
    const folder = await tool(owner.token, "create_portfolio", { name: "Proyecto MCP" });
    assert.equal(folder.error, false, JSON.stringify(folder.data));
    const archive = await tool(owner.token, "create_portfolio", { name: "Archivo MCP" });
    const note = await tool(owner.token, "create_note", {
      title: "Acta MCP",
      content: "# Acta MCP\n\nPalabra clave quetzal.",
      portfolio_id: folder.data.id,
    });
    assert.equal(note.error, false, JSON.stringify(note.data));
    const other = await tool(owner.token, "create_note", {
      title: "Destino MCP",
      content: "Otra.",
    });
    const read = await tool(owner.token, "read_note", { id: "Acta MCP" });
    assert.match(read.data.content, /quetzal/);
    assert.equal(read.data.access, "edición");

    const renamed = await tool(owner.token, "update_note", {
      id: note.data.id,
      title: "Acta MCP final",
      content: "# Acta MCP final\n\nSegunda versión.",
    });
    assert.equal(renamed.data.title, "Acta MCP final");
    const moved = await tool(owner.token, "move_document", {
      id: note.data.id,
      portfolio_id: "Archivo MCP",
    });
    assert.equal(moved.error, false, JSON.stringify(moved.data));
    const row = await query(`select portfolio_id from vault_doc where user_id = $1 and id = $2`, [
      owner.id,
      note.data.id,
    ]);
    assert.equal(row[0].portfolio_id, archive.data.id);

    // A portfolio cannot go inside itself; renaming and moving work.
    const loop = await tool(owner.token, "update_portfolio", {
      id: folder.data.id,
      parent_id: folder.data.id,
    });
    assert.equal(loop.error, true);
    const nested = await tool(owner.token, "update_portfolio", {
      id: folder.data.id,
      name: "Proyecto MCP 2026",
      parent_id: archive.data.id,
    });
    assert.equal(nested.error, false, JSON.stringify(nested.data));
    const portfolios = await query(
      `select name, parent_id from vault_portfolio where user_id = $1 and id = $2`,
      [owner.id, folder.data.id],
    );
    assert.deepEqual(portfolios[0], { name: "Proyecto MCP 2026", parent_id: archive.data.id });

    const commented = await tool(owner.token, "add_comment", {
      id: note.data.id,
      body: "Revisado desde MCP",
    });
    assert.equal(commented.error, false);
    const comments = await tool(owner.token, "list_comments", { id: note.data.id });
    assert.equal(comments.data.comments.at(-1).body, "Revisado desde MCP");
    assert.equal(comments.data.comments.at(-1).mine, true);

    const versions = await tool(owner.token, "list_versions", { id: note.data.id });
    assert.equal(versions.error, false);
    if (versions.data.versions.length > 0) {
      const old = await tool(owner.token, "read_version", {
        id: note.data.id,
        version_id: versions.data.versions.at(-1).id,
      });
      assert.equal(old.error, false, JSON.stringify(old.data));
      assert.equal(typeof old.data.content, "string");
    }

    const linked = await tool(owner.token, "link_documents", {
      from: note.data.id,
      to: other.data.id,
    });
    assert.equal(linked.error, false, JSON.stringify(linked.data));
    const links = await query(`select links_json from vault_doc where user_id = $1 and id = $2`, [
      owner.id,
      note.data.id,
    ]);
    assert.match(links[0].links_json, new RegExp(other.data.id));
  });

  test("the graph through Grafeno: neighbours, a path and the overview", async () => {
    const who = await member("grafo");
    for (const [title, content] of [
      ["Grafo A", "Va a [[Grafo B]]."],
      ["Grafo B", "Sigue en [[Grafo C]]."],
      ["Grafo C", "Fin."],
    ]) {
      const made = await tool(who.token, "create_note", { title, content });
      assert.equal(made.error, false, JSON.stringify(made.data));
    }
    // The copy into the engine runs in the background: ask until it holds the links.
    const deadline = Date.now() + 60_000;
    let around;
    for (;;) {
      around = await tool(who.token, "graph_neighbors", { id: "Grafo B" });
      if (!around.error && around.data.found >= 2) break;
      assert.ok(Date.now() < deadline, `graph copied: ${JSON.stringify(around.data)}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const near = around.data.around.map((item) => item.title).sort();
    assert.deepEqual(near, ["Grafo A", "Grafo C"]);
    const path = await tool(who.token, "graph_path", { from: "Grafo A", to: "Grafo C" });
    assert.equal(path.error, false, JSON.stringify(path.data));
    assert.equal(path.data.connected, true);
    assert.equal(path.data.hops, 2);
    const overview = await tool(who.token, "graph_overview");
    assert.equal(overview.error, false, JSON.stringify(overview.data));
  });

  test("a note whose writing ends after the graph was copied reaches it too", async () => {
    const who = await member("grafotarde");
    const first = await tool(who.token, "create_note", { title: "Grafo tarde A", content: "." });
    assert.equal(first.error, false, JSON.stringify(first.data));
    // A long import: the revision is reserved, and the copy goes by before the note is written.
    const [{ revision }] = await query(
      `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
      [who.id],
    );
    const wait = async (check, label, ms) => {
      for (const end = Date.now() + ms; !(await check());) {
        assert.ok(Date.now() < end, label);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    };
    const copied = async () =>
      (
        await query(`select 1 from graph_sync where owner_id = $1 and rev >= $2`, [
          who.id,
          revision,
        ])
      ).length > 0;
    await wait(copied, "the copy went by", 60_000);
    await query(
      `insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at,
         created_by, updated_by, rev)
       values ($1, $2, 'Grafo tarde B', 'markdown', 'Va a [[Grafo tarde A]].', $3, $3, $1, $1, $4)`,
      [who.id, `${who.id}-tarde`, Date.now(), revision],
    );
    const linked = async () => {
      const around = await tool(who.token, "graph_neighbors", { id: "Grafo tarde A" });
      return !around.error && around.data.found === 1;
    };
    await wait(linked, "the late note is in the graph", 120_000);
  });

  test("search_notes limited to a portfolio: its subfolders, and nothing lost or added", async () => {
    const who = await member("ambito");
    const word = `colibri${stamp}`;
    const make = async (name, args) => {
      const made = await tool(who.token, name, args);
      assert.equal(made.error, false, JSON.stringify(made.data));
      return made.data;
    };
    const atlas = await make("create_portfolio", { name: "Atlas" });
    const inner = await make("create_portfolio", { name: "Interior", parent_id: atlas.id });
    const noise = await make("create_portfolio", { name: "Ruido" });
    // 120 short notes elsewhere rank above the long ones in Atlas, past the 100 best matches.
    const filler = "relleno sin nada que ver ".repeat(400);
    const top = await make("create_note", {
      title: "Plan",
      content: `${filler} ${word}`,
      portfolio_id: atlas.id,
    });
    const deep = await make("create_note", {
      title: "Detalle",
      content: `${filler} ${word}`,
      portfolio_id: inner.id,
    });
    const loose = await make("create_note", { title: "Suelta", content: `${filler} ${word}` });
    // Ten at a time: a note saved at the same moment as others is indexed with them.
    for (let start = 0; start < 120; start += 10)
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          make("create_note", {
            title: `Ruido ${start + i}`,
            content: word,
            portfolio_id: noise.id,
          }),
        ),
      );
    const search = (args) => tool(who.token, "search_notes", { query: word, ...args });
    const ids = (answer) => answer.data.documents.map((item) => item.id).sort();
    // Indexing runs in the background: wait until it holds every note.
    const deadline = Date.now() + 120_000;
    for (;;) {
      const [{ n }] = await query(
        `select count(*)::int as n from content_index where user_id = $1`,
        [who.id],
      );
      if (n >= 123) break;
      assert.ok(Date.now() < deadline, `indexed ${n} of 123`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const everything = await search({});
    assert.equal(everything.data.truncated, true);
    assert.ok(!ids(everything).includes(top.id), "the noise hides it without the filter");
    for (const ref of [atlas.id, "Atlas"]) {
      const scoped = await search({ portfolio_id: ref });
      assert.equal(scoped.error, false, JSON.stringify(scoped.data));
      assert.deepEqual(ids(scoped), [top.id, deep.id].sort());
      assert.equal(scoped.data.searched_in, "Atlas");
      assert.match(scoped.data.documents[0].snippet, new RegExp(word));
    }
    assert.deepEqual(ids(await search({ portfolio_id: "Atlas › Interior" })), [deep.id]);
    assert.equal((await search({ portfolio_id: "root" })).data.total, 100);
    // An unknown portfolio is an error, never a search of everything.
    const unknown = await search({ portfolio_id: "No existe" });
    assert.equal(unknown.error, true);
    assert.equal(unknown.data.documents, undefined);
    // list_notes lists one level, and does not lose matches either.
    const list = (portfolio_id) => tool(who.token, "list_notes", { query: word, portfolio_id });
    assert.deepEqual(ids(await list("Atlas")), [top.id]);
    assert.deepEqual(ids(await list("root")), [loose.id]);

    // A shared portfolio: the same filter, within what was shared.
    const guest = await member("invitado");
    const share = randomUUID();
    await query(
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       values ($1, $2, 'portfolio', $3, 'Atlas', 'shared', 'read')`,
      [share, who.id, atlas.id],
    );
    await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
      share,
      guest.id,
      Date.now(),
    ]);
    const theirs = (portfolio_id) =>
      tool(guest.token, "search_notes", { query: word, portfolio_id });
    assert.deepEqual(ids(await theirs(atlas.id)), [top.id, deep.id].sort());
    assert.deepEqual(ids(await theirs(inner.id)), [deep.id]);
    assert.deepEqual(ids(await theirs("root")), [], "the guest's own vault holds none");
    assert.equal((await theirs(noise.id)).error, true, "what is not shared cannot be named");
  });

  test("a note written after a later revision was indexed is found within seconds", async () => {
    // Many other vaults changed just before: each pass looks at a few, and this one gets its turn.
    // Another suite may have had everything indexed again, which takes a few minutes: not measured.
    await query(
      `update vault_state set revision = revision + 1
       where user_id in (select user_id from vault_state order by user_id limit 60)`,
    );
    for (let tries = 0; ; tries += 1) {
      const [{ unread }] = await query(
        `select count(*)::int as unread from vault_state s
         left join index_state i on i.user_id = s.user_id
         where i.user_id is null or s.revision > i.rev and s.revision > i.read_rev`,
      );
      if (unread === 0) break;
      assert.ok(tries < 900, `${unread} vaults unread`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const who = await member("tarde");
    const word = `tucan${stamp}`;
    await tool(who.token, "create_note", { title: "Primera", content: word });
    const bump = async () =>
      (
        await query(
          `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
          [who.id],
        )
      )[0].revision;
    // A slow save: its revision is reserved, and others are saved and indexed before it is written.
    const slow = await bump();
    await tool(who.token, "create_note", { title: "Segunda", content: word });
    const found = async () =>
      (await tool(who.token, "search_notes", { query: word })).data.documents.length;
    const reaches = async (count, ms) => {
      const deadline = Date.now() + ms;
      while ((await found()) < count) {
        assert.ok(Date.now() < deadline, `${count} notes found`);
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    };
    await reaches(2, 30_000);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await query(
      `insert into vault_doc (user_id, id, title, kind, content, links_json, created_at, updated_at, created_by, updated_by, rev)
       values ($1, $2, 'Tardía', 'markdown', $3, '[]', $4, $4, 'e2e', 'e2e', $5)`,
      [who.id, randomUUID(), word, Date.now(), slow],
    );
    await reaches(3, 15_000);
  });

  test("the server speaks the owner's language: English descriptions and messages", async () => {
    const who = await member("english");
    await query(
      `insert into app_profile (user_id, locale) values ($1, 'en')
       on conflict (user_id) do update set locale = 'en'`,
      [who.id],
    );
    const init = await rpc(who.token, "initialize", { protocolVersion: "2025-06-18" });
    assert.match(init.result.instructions, /^Grafito: notes, files/);
    const tools = (await rpc(who.token, "tools/list", {})).result.tools;
    const outline = tools.find((item) => item.name === "note_outline");
    assert.match(outline.description, /^Sections of a Markdown note/);
    assert.equal(outline.inputSchema.properties.id.description, "Id of the note, or its title");
    const missing = await tool(who.token, "read_note", { id: "No existe en ningún sitio" });
    assert.equal(missing.error, true);
    assert.equal(missing.data.error, "I did not find it among what you can open.");
    // The person's own content is never translated.
    await tool(who.token, "create_note", { title: "Nota", content: "Ya no está." });
    const read = await tool(who.token, "read_note", { id: "Nota" });
    assert.equal(read.data.content, "Ya no está.");
  });

  test("long documents: the outline, one section replaced, the Markdown guide", async () => {
    const content = [
      "# Manual MCP",
      "",
      "[TOC]",
      "",
      "## Instalación",
      "Paso antiguo.",
      "",
      "### Docker",
      "docker compose up",
      "",
      "## Uso",
      "Se usa así.",
    ].join("\n");
    const created = await tool(owner.token, "create_note", { title: "Manual MCP", content });
    assert.equal(created.error, false, JSON.stringify(created.data));
    const outline = await tool(owner.token, "note_outline", { id: "Manual MCP" });
    assert.equal(outline.error, false, JSON.stringify(outline.data));
    assert.deepEqual(
      outline.data.sections.map((section) => [section.level, section.title, section.anchor]),
      [
        [1, "Manual MCP", "manual-mcp"],
        [2, "Instalación", "instalación"],
        [3, "Docker", "docker"],
        [2, "Uso", "uso"],
      ],
    );
    // read_note from a section offset starts at its heading.
    const install = outline.data.sections[1];
    const read = await tool(owner.token, "read_note", {
      id: created.data.id,
      offset: String(install.offset),
    });
    assert.match(read.data.content, /^## Instalación\nPaso antiguo\./);
    // One section changes; its heading and the rest of the note stay.
    const changed = await tool(owner.token, "update_note_section", {
      id: created.data.id,
      section: "instalación",
      content: "Paso nuevo.\n\n### Docker\ndocker compose up -d",
    });
    assert.equal(changed.error, false, JSON.stringify(changed.data));
    const after = await tool(owner.token, "read_note", { id: created.data.id });
    assert.equal(
      after.data.content,
      "# Manual MCP\n\n[TOC]\n\n## Instalación\n\nPaso nuevo.\n\n### Docker\ndocker compose up -d\n\n## Uso\nSe usa así.",
    );
    const missing = await tool(owner.token, "update_note_section", {
      id: created.data.id,
      section: "No existe",
      content: "x",
    });
    assert.equal(missing.error, true);
    assert.ok(missing.data.sections.some((section) => section.anchor === "uso"));
    const guide = await tool(owner.token, "markdown_guide");
    assert.match(guide.data.guide, /\[TOC\]/);
    assert.match(guide.data.guide, /update_note_section/);
  });

  test("changes sent together to one note are all kept", async () => {
    const { data: note } = await tool(owner.token, "create_note", {
      title: `A la vez ${stamp}`,
      content: "# Uno\n\nx\n\n# Dos\n\ny\n\n# Tres\n\nz",
    });
    const answers = await Promise.all([
      ...Array.from({ length: 8 }, (_, index) =>
        tool(owner.token, "update_note", {
          id: note.id,
          content: `añadido-${index}.`,
          append: true,
        }),
      ),
      ...["Uno", "Dos", "Tres"].map((section) =>
        tool(owner.token, "update_note_section", {
          id: note.id,
          section,
          content: `nuevo-${section}.`,
        }),
      ),
    ]);
    for (const answer of answers) assert.ok(!answer.error, JSON.stringify(answer.data));
    const [{ content }] = await query(`select content from vault_doc where id = $1`, [note.id]);
    // The last section goes to the end of the note, so it may replace what was added before.
    for (const text of ["nuevo-Uno.", "nuevo-Dos.", "nuevo-Tres."])
      assert.ok(content.includes(text), `${text} in\n${content}`);

    const { data: plain } = await tool(owner.token, "create_note", {
      title: `Diario ${stamp}`,
      content: "Primera línea.",
    });
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        tool(owner.token, "update_note", {
          id: plain.id,
          content: `añadido-${index}.`,
          append: true,
        }),
      ),
    );
    const [{ content: diary }] = await query(`select content from vault_doc where id = $1`, [
      plain.id,
    ]);
    assert.equal(diary.match(/añadido-/g)?.length, 10, diary);
  });

  test("charts sent together to one table are all kept", async () => {
    const { data: table } = await tool(owner.token, "create_table", { title: `Tablero ${stamp}` });
    await tool(owner.token, "add_table_column", { table: table.id, name: "Tipo", type: "texto" });
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        tool(owner.token, "save_table_chart", {
          table: table.id,
          title: `Gráfico ${index}`,
          kind: "bars",
          group_by: "Tipo",
        }),
      ),
    );
    for (const answer of answers) assert.ok(!answer.error, JSON.stringify(answer.data));
    const { data } = await tool(owner.token, "list_table_charts", { table: table.id });
    assert.equal(data.charts.length, 6, JSON.stringify(data.charts.map((chart) => chart.title)));
  });

  test("deleting needs the exact name in confirm; the trash restores it", async () => {
    const note = await tool(owner.token, "create_note", { title: "Borrador MCP", content: "x" });
    const unconfirmed = await tool(owner.token, "delete_note", { id: note.data.id, confirm: "sí" });
    assert.equal(unconfirmed.error, true);
    assert.equal(
      (
        await query(`select deleted from vault_doc where user_id = $1 and id = $2`, [
          owner.id,
          note.data.id,
        ])
      )[0].deleted,
      false,
    );
    const deleted = await tool(owner.token, "delete_note", {
      id: note.data.id,
      confirm: "Borrador MCP",
    });
    assert.equal(deleted.error, false, JSON.stringify(deleted.data));
    const trash = await tool(owner.token, "list_trash");
    assert.ok(trash.data.items.some((item) => item.id === note.data.id));
    const restored = await tool(owner.token, "restore_from_trash", { id: note.data.id });
    assert.equal(restored.error, false, JSON.stringify(restored.data));
    assert.equal(
      (
        await query(`select deleted from vault_doc where user_id = $1 and id = $2`, [
          owner.id,
          note.data.id,
        ])
      )[0].deleted,
      false,
    );
  });

  test("a portfolio goes to the trash with what it holds", async () => {
    const call = async (name, args) => {
      const answer = await tool(owner.token, name, args);
      assert.ok(!answer.error, `${name}: ${JSON.stringify(answer.data)}`);
    };
    const top = `Entera ${stamp}`;
    await call("create_portfolio", { name: top });
    await call("create_portfolio", { name: `Interior ${stamp}`, parent_id: top });
    await call("create_note", {
      title: `En el fondo ${stamp}`,
      content: "texto",
      portfolio_id: `Interior ${stamp}`,
    });
    await call("delete_portfolio", { id: top, confirm: top });
    const live = await query(
      `select name from vault_portfolio where user_id = $1 and not deleted and name like $2
       union all
       select title from vault_doc where user_id = $1 and not deleted and title like $2`,
      [owner.id, `%${stamp}`],
    );
    assert.deepEqual(
      live.map((row) => row.name).filter((name) => /^(Entera|Interior|En el fondo)/.test(name)),
      [],
    );
  });

  test("tables: rows are added, read and deleted with confirmation", async () => {
    const table = await tool(owner.token, "create_table", {
      title: "Inventario MCP",
      columns: "Nombre, Cantidad",
    });
    assert.equal(table.error, false, JSON.stringify(table.data));
    const added = await tool(owner.token, "add_table_row", {
      table: table.data.id,
      cells: JSON.stringify({ Nombre: "Tornillos", Cantidad: "12" }),
    });
    assert.equal(added.error, false, JSON.stringify(added.data));
    const rows = await tool(owner.token, "query_table", { table: table.data.id });
    assert.equal(rows.data.rows[0].Nombre, "Tornillos");
    const refused = await tool(owner.token, "delete_table_row", {
      table: table.data.id,
      row_id: added.data.rowId,
      confirm: "",
    });
    assert.equal(refused.error, true);
    const removed = await tool(owner.token, "delete_table_row", {
      table: table.data.id,
      row_id: added.data.rowId,
      confirm: added.data.rowId,
    });
    assert.equal(removed.error, false, JSON.stringify(removed.data));
    assert.equal(
      (await tool(owner.token, "query_table", { table: table.data.id })).data.rows.length,
      0,
    );
  });

  test("Office files: blank .docx, .xlsx and .pptx are created in a portfolio", async () => {
    const folder = await tool(owner.token, "create_portfolio", { name: "Office MCP" });
    const doc = await tool(owner.token, "create_office_file", {
      kind: "document",
      title: "Informe MCP.docx",
      portfolio_id: folder.data.id,
    });
    assert.equal(doc.error, false, JSON.stringify(doc.data));
    // A title that already ends in the extension keeps it once.
    assert.equal(doc.data.file_name, "Informe MCP.docx");
    const sheet = await tool(owner.token, "create_office_file", {
      kind: "spreadsheet",
      language: "en",
    });
    assert.equal(sheet.data.file_name, "Spreadsheet.xlsx");
    const deck = await tool(owner.token, "create_office_file", { kind: "presentation" });
    assert.equal(deck.data.file_name, "Presentación.pptx");
    const rows = await query(
      `select id, portfolio_id, file_name, file_mime, file_size, created_by from vault_doc
       where user_id = $1 and id = any($2)`,
      [owner.id, [doc.data.id, sheet.data.id, deck.data.id]],
    );
    assert.equal(rows.length, 3);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    assert.equal(byId[doc.data.id].portfolio_id, folder.data.id);
    assert.equal(
      byId[doc.data.id].file_mime,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    assert.match(byId[deck.data.id].created_by, /\(MCP\)/);
    for (const row of rows) assert.ok(Number(row.file_size) > 1000, row.file_name);
    // The text extractor reads the English workbook's single sheet.
    const read = await tool(owner.token, "read_note", { id: sheet.data.id });
    assert.equal(read.error, false, JSON.stringify(read.data));
    assert.match(JSON.stringify(read.data), /Sheet1/);
    const wrong = await tool(owner.token, "create_office_file", { kind: "pdf" });
    assert.equal(wrong.error, true);
    // A role without file uploads does not get the tool.
    const names = (await rpc(reader.token, "tools/list", {})).result.tools.map((item) => item.name);
    assert.ok(!names.includes("create_office_file"));
  });

  test("LaTeX: a document with a C4 diagram, a long table and an appendix, and its PDF", async () => {
    const folder = await tool(owner.token, "create_portfolio", { name: "LaTeX MCP" });
    const source = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage[spanish]{babel}
\usepackage{longtable,booktabs,tikz,hyperref}
\usepackage[toc]{appendix}
\usetikzlibrary{positioning,arrows.meta,fit}
\title{Arquitectura}
\begin{document}
\maketitle
\tableofcontents
\section{Contexto}
\begin{tikzpicture}[box/.style={draw,rounded corners,align=center,minimum width=3.5cm}]
\node[box] (person) {\textbf{Persona}\\{[Actor]}};
\node[box,right=3cm of person] (app) {\textbf{Aplicación}\\{[Contenedor]}};
\node[draw,dashed,fit=(app),label=above:Sistema] {};
\draw[-{Latex}] (person) -- node[above]{\small Usa} (app);
\end{tikzpicture}
\section{Servicios}
\begin{longtable}{lp{8cm}}
\toprule Servicio & Para qué \\ \midrule \endhead
app & La aplicación \\ \bottomrule
\end{longtable}
\begin{appendices}
\section{Variables}
Pendiente \noexiste
\end{appendices}
\end{document}
`;
    const made = await tool(owner.token, "create_latex", {
      title: "Arquitectura",
      content: source,
      portfolio_id: folder.data.id,
    });
    assert.equal(made.error, false, JSON.stringify(made.data));
    assert.equal(made.data.file_name, "Arquitectura.tex");
    assert.equal(made.data.compiles, false);
    assert.match(made.data.compile_error, /Línea \d+: Undefined control sequence/);
    const mended = await tool(owner.token, "update_latex", {
      id: made.data.id,
      find: "Pendiente \\noexiste",
      replace: "Ninguna.",
    });
    assert.equal(mended.error, false, JSON.stringify(mended.data));
    assert.equal(mended.data.compiles, true, JSON.stringify(mended.data));
    const pdf = await tool(owner.token, "save_latex_pdf", { id: made.data.id });
    assert.equal(pdf.error, false, JSON.stringify(pdf.data));
    const read = await tool(owner.token, "read_note", { id: pdf.data.id });
    assert.match(JSON.stringify(read.data), /Contenedor/);
    const names = (await rpc(reader.token, "tools/list", {})).result.tools.map((item) => item.name);
    for (const name of ["create_latex", "update_latex", "save_latex_pdf"])
      assert.ok(!names.includes(name), name);
  });

  test("roles and access: a read-only role gets no write tools; others' notes stay private", async () => {
    const names = (await rpc(reader.token, "tools/list", {})).result.tools.map((item) => item.name);
    assert.ok(names.includes("read_note"));
    for (const name of ["create_note", "delete_note", "move_document", "add_table_row"])
      assert.ok(!names.includes(name), name);
    const blocked = await rpc(reader.token, "tools/call", {
      name: "create_note",
      arguments: { title: "No", content: "No" },
    });
    assert.equal(blocked.error.code, -32602);

    const secret = await tool(owner.token, "create_note", {
      title: "Privada MCP",
      content: "clave zafiro",
    });
    const peek = await tool(stranger.token, "read_note", { id: secret.data.id });
    assert.equal(peek.error, true);
    assert.doesNotMatch(JSON.stringify(peek.data), /zafiro/);
    const steal = await tool(stranger.token, "delete_note", {
      id: secret.data.id,
      confirm: "Privada MCP",
    });
    assert.equal(steal.error, true);
  });

  test("a read-only share: read and comment, but no edits", async () => {
    const folder = await tool(owner.token, "create_portfolio", { name: "Compartida MCP" });
    const note = await tool(owner.token, "create_note", {
      title: "Nota compartida MCP",
      content: "Texto para quien lo vea.",
      portfolio_id: folder.data.id,
    });
    const shareId = `e2emcp-share-${stamp}`;
    await query(
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       values ($1, $2, 'portfolio', $3, 'Compartida MCP', 'shared', 'read')`,
      [shareId, owner.id, folder.data.id],
    );
    await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
      shareId,
      viewer.id,
      Date.now(),
    ]);
    const read = await tool(viewer.token, "read_note", { id: note.data.id });
    assert.equal(read.error, false, JSON.stringify(read.data));
    assert.equal(read.data.access, "lectura");
    const edit = await tool(viewer.token, "update_note", { id: note.data.id, content: "cambio" });
    assert.equal(edit.error, true);
    const comment = await tool(viewer.token, "add_comment", {
      id: note.data.id,
      body: "Comentario de lectura",
    });
    assert.equal(comment.error, false, JSON.stringify(comment.data));
    const ownerSees = await tool(owner.token, "list_comments", { id: note.data.id });
    assert.ok(
      ownerSees.data.untrusted_content.comments.some(
        (item) => item.body === "Comentario de lectura",
      ),
    );
    const move = await tool(viewer.token, "move_document", {
      id: note.data.id,
      portfolio_id: "root",
    });
    assert.equal(move.error, true);
  });

  describe("screens without the assistant", () => {
    let browser;
    let page;
    before(async () => {
      browser = await playwright.chromium.launch({ channel: process.env.E2E_CHANNEL ?? "chrome" });
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      page = await context.newPage();
      page.setDefaultTimeout(60_000);
      await page.goto(`${base}/login`);
      const token = await page.evaluate(
        async ({ email, password }) =>
          (
            await fetch("/api/auth/sign-in/email", {
              method: "POST",
              credentials: "omit",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ email, password }),
            })
          ).headers.get("set-auth-token"),
        { email: `${owner.login}@grafito.app`, password: PASSWORD },
      );
      await context.addInitScript((value) => {
        localStorage.setItem("grafito-auth.bearer-token", value);
      }, token);
    });
    after(async () => {
      await browser?.close();
    });

    test("no chat in the vault, and Ctrl+B opens nothing", async () => {
      await page.goto(`${base}/`);
      await page.locator('[data-ui="taskbar"]').waitFor();
      await page.keyboard.press("Control+b");
      await page.waitForTimeout(800);
      assert.equal(await page.getByRole("button", { name: /Chat de IA|AI chat/ }).count(), 0);
      assert.equal(await page.getByLabel(/Mensaje para la IA|Message to the AI/).count(), 0);
    });

    test("Account shows the MCP address and no AI connections", async () => {
      await page.goto(`${base}/account`);
      await page.getByRole("button", { name: /API/ }).first().waitFor();
      assert.equal(await page.getByText("Conexiones de IA").count(), 0);
      await page.getByRole("button", { name: /API/ }).first().click();
      const url = page.locator('[data-ui="mcp-url"] code');
      await page.waitForFunction(() =>
        document.querySelector('[data-ui="mcp-url"] code')?.textContent?.endsWith("/api/mcp"),
      );
      assert.equal(await url.innerText(), `${base}/api/mcp`);
      await page.screenshot({ path: process.env.E2E_SHOT ?? "mcp-account.png" });
    });
  });
});
