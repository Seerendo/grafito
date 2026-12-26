/**
 * The assistant of somebody of A reads at B what was shared with them there, through the screens
 * that turn it on and make its key, and with the protocol as a client speaks it
 * (docs/FEDERATION-MCP-DESIGN.md):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,search.yml E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome node --test tests/federation/agents.e2e.mjs
 *
 * With E2E_CLAUDE=1, Claude Code connects too, with a configuration of its own that is deleted.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import {
  account,
  compose,
  docker,
  joined,
  pages,
  PASSWORD,
  project,
  query,
  until,
  visitor,
} from "./bench.mjs";

assert.equal(
  process.env.FEDERATION_FILES,
  "people.yml,search.yml",
  "run it with FEDERATION_FILES=people.yml,search.yml",
);

const URLS = { a: "http://a.localhost:28081", b: "http://b.localhost:28082" };
const DOOR = "http://127.0.0.1:28082/api/federation/mcp";
/** What is asked, and what is in the documents. Neither the Hub nor A may ever have them. */
const WORD = `palabra${randomBytes(5).toString("hex")}`;
const ASKED = `pregunta${randomBytes(5).toString("hex")}`;
const LEVELS = ["public", "internal", "confidential", "restricted"];
let page;
let owner;
let guest;
let key;
after(() => page?.context().close());

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run(context);
    } catch (error) {
      if (page) await shot(page, "failed");
      await shot(pages.b, "failed-admin");
      throw error;
    }
    broken = false;
  });
async function shot(from, name) {
  if (process.env.FEDERATION_SHOTS)
    await from.screenshot({ path: join(process.env.FEDERATION_SHOTS, `agents-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function send(method, params = {}, { with: bearer = key, headers = {}, url = DOOR } = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function tool(name, args = {}) {
  const { status, body } = await send("tools/call", { name, arguments: args });
  assert.equal(status, 200, JSON.stringify(body));
  return JSON.parse(body.result.content[0].text);
}
const status = async () => (await send("ping")).status;

async function doc(id, title, folder, text) {
  await query(
    "b",
    `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at, updated_at, rev)
     values ($1, $2, $3, 'markdown', $4, $5, 1, 1, 1)`,
    [owner.id, id, title, text, folder],
  );
}

test("A and B, with documents at B", async () => {
  for (const site of ["a", "b"]) await joined(site, `Sede ${site.toUpperCase()}`);
  for (const site of ["a", "b"]) await pages[site].locator('[name="people-on"]').click();
  const one = pages.hub.locator('[name="introduce-one"]');
  await one
    .locator("option", { hasText: "Sede A" })
    .waitFor({ state: "attached", timeout: 60_000 });
  await one.selectOption({ label: "Sede A" });
  await pages.hub.locator('[name="introduce-other"]').selectOption({ label: "Sede B" });
  await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
  await peer("a", "Sede B").waitFor({ timeout: 60_000 });
  await peer("a", "Sede B").locator('[name="outgoing"]').check();
  await peer("a", "Sede B").getByRole("button", { name: "Aceptar" }).click();
  await peer("b", "Sede A").waitFor({ timeout: 60_000 });
  await peer("b", "Sede A").locator('[name="incoming"]').check();
  assert.equal(await peer("b", "Sede A").locator('[name="agents"]').isChecked(), false);
  await peer("b", "Sede A").locator('[name="approval"]').uncheck();
  await peer("b", "Sede A").getByRole("button", { name: "Aceptar" }).click();
  await until(
    async () => (await query("b", `select incoming from federation_peer`))[0]?.incoming,
    "B accepts",
  );
  await query("a", `insert into app_role (id, name) values ('goes', 'Viaja')`);
  await query(
    "a",
    `insert into app_role_permission (role_id, permission_key) values
       ('goes', 'notes.read'), ('goes', 'federation.travel')`,
  );
  const ana = await account("a", "Ana Ruiz", "goes");
  owner = await account("b", "Beatriz Soler", "miembro");
  const folder = (id, name, parent) =>
    query(
      "b",
      `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
      [owner.id, id, name, parent],
    );
  await folder("obra", "Obra", null);
  for (const level of LEVELS) {
    await folder(level, `Carpeta ${level}`, "obra");
    await query(
      "b",
      `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, $3)`,
      [owner.id, level, level],
    );
    await doc(`note-${level}`, `Nota ${level}`, level, `Aquí hay ${WORD} de ${level}.`);
  }
  for (let index = 0; index < 120; index += 1)
    await doc(`own-${index}`, `${WORD} ${index}`, null, `${WORD} ${WORD} ${WORD}`);
  await query(
    "b",
    `insert into vault_state (user_id, revision) values ($1, 2)
     on conflict (user_id) do update set revision = vault_state.revision + 1`,
    [owner.id],
  );

  page = await visitor();
  await page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
  await page.goto(`${URLS.a}/login`);
  await page.getByLabel("Usuario", { exact: true }).fill(ana.email.split("@")[0]);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.locator('[data-ui="start"]').waitFor();
  await page.goto(`${URLS.b}/login`);
  await page.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede A" }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  guest = await until(
    async () => (await query("b", `select user_id from federation_guest`))[0]?.user_id,
    "Ana at B",
  );
  await page.waitForURL(`${URLS.b}/`);
  await query(
    "b",
    `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
     values ('s-obra', $1, 'portfolio', 'obra', 'Obra', 'shared', 'read')`,
    [owner.id],
  );
  await query(
    "b",
    `insert into share_grant (share_id, user_id, granted_at) values ('s-obra', $1, 1)`,
    [guest],
  );
  await query("b", `update vault_state set revision = revision + 1`);
  await until(
    async () => (await query("b", `select count(*)::int n from content_index`))[0].n >= 124,
    "the index of B",
    90_000,
  );
});

test("off, the visitor has nothing about it; on, they make a key", async () => {
  await page.goto(`${URLS.b}/account`);
  await page.getByText("Preferencias de usuario").first().waitFor();
  assert.equal(await page.getByText("Asistentes (MCP)").count(), 0);

  await peer("b", "Sede A").locator('[name="agents"]').check();
  await peer("b", "Sede A").getByText("Solo leen, y solo los niveles").waitFor();
  await shot(pages.b, "admin");
  await peer("b", "Sede A").getByRole("button", { name: "Guardar" }).click();
  await until(async () => (await query("b", `select agents from federation_peer`))[0].agents, "on");

  await page.goto(`${URLS.b}/account?section=agents`);
  const part = page.locator('[data-ui="agent-keys"]');
  await part.getByText("sale de «Sede B» y llega a la empresa que lo ofrece").waitFor();
  assert.equal(
    await part.locator('[data-ui="agent-address"] code').textContent(),
    `${URLS.b}/api/federation/mcp`,
  );
  await part.locator('[name="agent-name"]').fill("Mi asistente");
  await part.getByRole("button", { name: "Crear clave" }).click();
  key = await part.locator('[data-ui="agent-fresh"] code').textContent();
  assert.match(key, /^gfa_[\w-]{43}$/);
  await part.locator('[data-key="Mi asistente"]').getByText("sin usar").waitFor();
  await shot(page, "key");
  await page.setViewportSize({ width: 390, height: 780 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot(page, "390");
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("it lists, searches and reads what each level lets out, and nothing else", async () => {
  const start = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  assert.match(start.body.result.instructions, /«Sede B»/);
  const { tools } = (await send("tools/list")).body.result;
  assert.deepEqual(tools.map((one) => one.name).sort(), [
    "list_notes",
    "list_portfolios",
    "query_table",
    "read_note",
    "search_notes",
  ]);
  const ids = (answer) => answer.untrusted_content.documents.map((one) => one.id).sort();
  assert.deepEqual(ids(await tool("list_notes")), ["note-internal", "note-public"]);
  assert.deepEqual(ids(await tool("search_notes", { query: WORD })), [
    "note-internal",
    "note-public",
  ]);
  const read = await tool("read_note", { id: "note-public" });
  assert.equal(read.untrusted_content.from, "Sede B");
  assert.ok(JSON.stringify(read).includes(`${WORD} de public`));
  assert.ok((await tool("read_note", { id: "note-restricted" })).error);
  assert.deepEqual(ids(await tool("search_notes", { query: ASKED })), []);
  assert.equal(
    (await send("tools/call", { name: "create_note", arguments: { title: "x", content: "x" } }))
      .body.error.code,
    -32602,
  );
});

test("the key opens nothing else, and a page cannot use it", async () => {
  const base = "http://127.0.0.1:28082";
  const headers = { authorization: `Bearer ${key}` };
  assert.equal((await send("ping", {}, { url: `${base}/api/mcp` })).status, 401);
  for (const [path, method] of [
    ["/api/v1/notes", "GET"],
    ["/dav/", "PROPFIND"],
  ]) {
    const response = await fetch(base + path, { method, headers });
    assert.ok([401, 403, 404].includes(response.status), `${path} ${response.status}`);
  }
  const session = await fetch(`${base}/api/auth/get-session`, { headers });
  assert.ok(["", "null"].includes(await session.text()));
  assert.equal((await send("ping", {}, { headers: { origin: URLS.a } })).status, 401);
  assert.equal((await send("ping", {}, { with: `gft_${key.slice(4)}` })).status, 401);
  assert.equal(await status(), 200);
});

test("Claude Code connects", async (context) => {
  if (!process.env.E2E_CLAUDE) return context.skip("without E2E_CLAUDE");
  const dir = mkdtempSync(join(tmpdir(), "grafito-claude-"));
  const claude = (...args) =>
    execFileSync("claude", args, {
      cwd: dir,
      env: { ...process.env, CLAUDE_CONFIG_DIR: dir },
      encoding: "utf8",
      timeout: 60_000,
    });
  try {
    const bearer = `Authorization: Bearer ${key}`;
    claude("mcp", "add", "--scope", "user", "--transport", "http", "sede-b", DOOR, "-H", bearer);
    assert.match(claude("mcp", "list"), /sede-b.*Connected/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("neither the Hub nor A has the questions or the documents, and B not the questions", async () => {
  for (const [site, services] of [
    ["hub", ["hub-app", "hub-gateway", "hub-tls"]],
    ["a", ["a-app"]],
    ["b", ["b-app"]],
  ]) {
    const dump = docker("exec", `${project}-${site}-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_"));
    const said = compose("logs", ...services);
    assert.ok(!dump.includes(ASKED) && !said.includes(ASKED), `what was asked, at ${site}`);
    assert.ok(!dump.includes(key) && !said.includes(key), `the key, at ${site}`);
    assert.ok(!said.includes(WORD), `the logs of ${site}`);
    if (site !== "b") assert.ok(!dump.includes(WORD), `the database of ${site}`);
  }
  const calls = await query("b", `select target, detail from audit_event where action = 'mcp'`);
  assert.ok(calls.some((one) => one.target === "note-public" && /read_note/.test(one.detail)));
});

test("without the Hub it goes on", async () => {
  compose("stop", "hub-app");
  assert.equal(await status(), 200);
  assert.ok((await tool("read_note", { id: "note-public" })).untrusted_content);
  compose("start", "hub-app");
});

test("whoever shares is told, and turning it off ends the keys", async () => {
  await pages.b.reload();
  await pages.b.getByRole("button", { name: "Federación" }).first().click();
  await peer("b", "Sede A").locator('[data-ui="agent-keys-count"]').waitFor();
  assert.match(
    await peer("b", "Sede A").locator('[data-ui="agent-keys-count"]').textContent(),
    /1 clave · último uso/,
  );
  await page.reload();
  await page.locator('[data-key="Mi asistente"]').getByText("usada").waitFor();

  await peer("b", "Sede A").locator('[name="agents"]').uncheck();
  await peer("b", "Sede A").getByRole("button", { name: "Guardar" }).click();
  await until(async () => (await status()) === 401, "the key is refused");
  assert.equal((await query("b", `select 1 from federation_agent_key`)).length, 0);
  await page.goto(`${URLS.b}/account?section=agents`);
  await page.getByText("Preferencias de usuario").first().waitFor();
  assert.equal(await page.locator('[data-ui="agent-keys"]').count(), 0);
});

test("without federation there is no door", async () => {
  const response = await fetch("http://127.0.0.1:28083/api/federation/mcp", { method: "POST" });
  assert.equal(response.status, 404, "C is in no federation yet");
});
