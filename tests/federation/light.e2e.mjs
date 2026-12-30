/**
 * A light Hub as it is installed (docker-compose.hub.yml, four containers) and node A: what it has
 * and what it does not, and its way back from a backup without linking A again, on the same server
 * and on another one. Run by hand, with the images of compose.yml built:
 *
 *   docker compose -f tests/federation/compose.yml build
 *   node --test tests/federation/light.e2e.mjs
 *
 * FEDERATION_SHOTS=folder keeps pictures of the screens.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

process.env.FEDERATION_LIGHT = "1";
const { compose, docker, enter, ids, joined, link, pages, project, query, SITES, trust, until } =
  await import("./bench.mjs");

const BASE = `http://127.0.0.1:${SITES.hub.port}`;
const REASON = /Este Hub es ligero/;
const HUB = ["app", "backup", "gateway", "postgres"];
const shot = async (name, page = pages.hub) =>
  process.env.FEDERATION_SHOTS &&
  page.screenshot({ path: `${process.env.FEDERATION_SHOTS}/${name}.png`, fullPage: true });
const back = async () =>
  until(
    async () => {
      const [node] = await query(
        "hub",
        `select trust, continuity_hash is not null as spoke,
      seen_at > now() - interval '8 seconds' as now from federation_node where id = $1`,
        [ids.a],
      );
      return node?.trust === "active" && node.spoke && node.now;
    },
    "A speaks with the Hub again",
    60_000,
  );
const linkedAt = async () =>
  (await query("a", `select joined_at from federation_link`))[0].joined_at;
const errors = [];
let code;

test("four containers, and nothing of them looks for a service of the documents", async () => {
  const running = compose("ps", "--services").split("\n").filter(Boolean);
  assert.deepEqual(running.filter((name) => !/^a-|tls$/.test(name)).sort(), HUB);
  const [{ n }] = await query("hub", `select count(*)::int n from _migrations`);
  assert.ok(n >= 93);
});

test("the screen: the administration and the account, without documents", async () => {
  const page = pages.hub;
  page.on("console", (item) => item.type() === "error" && errors.push(item.text()));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.reload();
  await page.locator('[data-ui="light-hub"]').waitFor();
  // It opens where it matters.
  await page.locator('[data-ui="federation-hub"]').waitFor();
  assert.equal(await page.locator('[data-ui="taskbar"], [data-ui="desktop"]').count(), 0);
  const nav = page.locator('nav[aria-label="Ajustes"]');
  const labels = (await nav.getByRole("button").allTextContents()).map((item) => item.trim());
  for (const name of [
    "Usuarios y permisos",
    "Autenticación",
    "Correo electrónico",
    "Sesión",
    "Monitorización y logs",
    "Federación",
  ])
    assert.ok(labels.includes(name), `${name} in ${labels}`);
  for (const name of ["Seguridad", "Extensiones"]) assert.ok(!labels.includes(name), name);
  // Every board that is left opens, and none asks for something this Hub refuses.
  const boards = {
    "Usuarios y permisos": ["Usuarios", "Roles", "Organizaciones"],
    Autenticación: ["LDAP", "OAuth", "SSO"],
    "Correo electrónico": [],
    Sesión: [],
    "Monitorización y logs": ["Monitor de sistema", "Logs de sistema", "Auditoría"],
  };
  for (const [section, leaves] of Object.entries(boards)) {
    await nav.getByRole("button", { name: section, exact: true }).click();
    await page.getByRole("heading", { level: 1, name: section }).waitFor();
    for (const leaf of leaves) {
      await nav.getByRole("button", { name: leaf, exact: true }).click();
      await page.getByRole("heading", { level: 1, name: leaf }).waitFor();
      await page.waitForLoadState("networkidle");
      await page.waitForFunction(() => !/Leyendo…|Cargando…/.test(document.body.innerText));
      if (leaf === "Monitor de sistema") await shot("light-system");
    }
    assert.equal(await page.getByText(REASON).count(), 0, section);
  }
  await shot("light-monitor");
  await page.goto(`${BASE}/account`);
  await page.getByRole("heading", { level: 1, name: "Cuenta" }).waitFor();
  const account = page.locator('nav[aria-label="Cuenta"]');
  for (const name of [
    "Preferencias de usuario",
    "Apariencia",
    "Contraseña",
    "Datos de la cuenta",
  ]) {
    await account.getByRole("button", { name, exact: true }).click();
    await page.getByRole("heading", { level: 1, name }).waitFor();
  }
  assert.equal(await account.getByRole("button", { name: "API", exact: true }).count(), 0);
  await shot("light-account");
  await page.goto(`${BASE}/admin`);
  await page
    .locator('nav[aria-label="Ajustes"]')
    .getByRole("button", { name: "Federación" })
    .click();
  await page.locator('[data-ui="federation-hub"]').waitFor();
  assert.deepEqual(errors, []);
});

test("no way into the documents: neither files, nor WebDAV, MCP, the API or a server function", async () => {
  const token = await pages.hub.evaluate(() => localStorage.getItem("grafito-auth.bearer-token"));
  const headers = { authorization: `Bearer ${token}`, origin: BASE };
  const ask = async (path, method = "POST") => {
    const reply = await fetch(BASE + path, { method, headers, redirect: "manual" });
    return { status: reply.status, text: await reply.text() };
  };
  for (const [path, method] of [
    ["/api/files/uploads"],
    ["/api/files/x", "GET"],
    ["/api/v1/notes", "GET"],
    ["/api/mcp"],
    ["/api/live", "GET"],
    ["/api/chat/stream", "GET"],
    ["/api/calls/hook"],
    ["/dav/", "PROPFIND"],
    ["/p/token", "GET"],
    ["/shared/x", "GET"],
  ]) {
    const { status, text } = await ask(path, method);
    assert.deepEqual([path, status], [path, 403]);
    assert.match(JSON.parse(text).error, REASON, path);
  }
  // The gateway already keeps this one from outside.
  assert.equal((await ask("/wopi/files/x", "GET")).status, 404);
  assert.equal((await ask("/api/health", "GET")).status, 200);
  // A server function by its address, as the browser of a full Grafito calls it.
  const call = (file, name) => {
    const entry = `src/server/${file}.functions.ts--${name}_createServerFn_handler`;
    const id = createHash("sha256").update(entry).digest("hex");
    return fetch(`${BASE}/_serverFn/${id}`, {
      headers: { ...headers, "x-tsr-serverfn": "true", accept: "application/json" },
    }).then(async (reply) => ({ ok: reply.ok, text: await reply.text() }));
  };
  const state = await call("admin", "adminState");
  assert.ok(state.ok && state.text.includes("actorPermissions"), state.text.slice(0, 200));
  for (const [file, name] of [
    ["vault", "pullVault"],
    ["chat", "chatList"],
    ["files", "fileLink"],
  ]) {
    // An error of a server function travels inside an answer that went well.
    assert.match((await call(file, name)).text, REASON, name);
  }
  const [{ n }] = await query("hub", `select count(*)::int n from vault_doc`);
  assert.equal(n, 0);
});

test("A is linked, and the Hub gets a recovery code", async () => {
  await joined("a", "Sede A");
  const page = pages.hub;
  await page.getByRole("button", { name: "Crear código de recuperación" }).click();
  code = await page.locator('[data-ui="hub-recovery-code"]').textContent();
  assert.match(code, /^grafito-hr1(-[0-9a-f]{8}){9}$/);
  await shot("light-code");
  // Nothing is written until it is kept.
  const held = async () =>
    (await query("hub", `select recovery_public_key k from federation_self`))[0].k;
  assert.equal(await held(), null);
  await page.getByRole("button", { name: "Ya lo guardé" }).click();
  await page.locator('[name="hub-recovery"]').waitFor();
  assert.ok(await held());
  await until(
    async () => (await query("a", `select recovery_key k from federation_link`))[0].k,
    "A knows the recovery code",
  );
});

test("what another instance shares with somebody of the Hub is in their account", async () => {
  await query("hub", `update federation_self set people = true`);
  await query(
    "hub",
    `insert into federation_peer (instance_id, name, url, card_key, public_key, outgoing)
     values ($1, 'Sede A', 'https://a.test', 'k', 'k', true)
     on conflict (instance_id) do update set outgoing = true, public_key = 'k'`,
    [ids.a],
  );
  await query(
    "hub",
    `insert into federation_remote_reference (instance_id, offer_id, user_id, kind, title, shared_by)
     select $1, gen_random_uuid(), user_id, 'document', 'Acta', 'Beatriz' from app_admin`,
    [ids.a],
  );
  const page = await pages.hub.context().newPage();
  await page.goto(`${BASE}/account`);
  await page
    .locator('nav[aria-label="Cuenta"]')
    .getByRole("button", { name: "Datos de la cuenta", exact: true })
    .click();
  await page.locator('[data-instance="Sede A"]').getByRole("link", { name: "Acta" }).waitFor();
  await shot("light-shared", page);
  await page.close();
  await query("hub", `delete from federation_remote_reference`);
  await query("hub", `delete from federation_peer`);
  await query("hub", `update federation_self set people = false`);
});

test("restored on the same server: the Hub notices, and A goes on by itself", async () => {
  const since = await linkedAt();
  assert.match(compose("exec", "-T", "backup", "grafito-backup", "now"), /encrypted/);
  compose("exec", "-T", "backup", "grafito-backup", "check");
  // What happens after the copy: heartbeats, another key on each side.
  await pages.a.getByRole("button", { name: "Cambiar la clave" }).click();
  await until(
    async () =>
      (
        await query(
          "hub",
          `select 1 from federation_key where instance_id = $1 and state = 'retiring'`,
          [ids.a],
        )
      ).length,
    "the Hub has the new key of A",
  );
  await pages.hub.getByRole("button", { name: "Cambiar la clave" }).click();
  await until(
    async () =>
      (await query("a", `select 1 from federation_event where operation = 'link.hubkey'`)).length,
    "A follows the new key of the Hub",
  );

  compose("stop", "app");
  compose("exec", "-T", "backup", "grafito-backup", "restore-db");
  compose("up", "-d", "--wait", "--no-build", "app");
  await back();
  await link("a", "active");
  assert.equal(+(await linkedAt()), +since);
  // The gateway looks for the app again every ten seconds: until then, 502.
  await until(async () => (await pages.hub.reload())?.ok(), "the gateway finds the Hub again");
  const card = pages.hub.locator('[data-ui="hub-restored"]');
  await card.waitFor();
  await until(async () => /1 de 1/.test(await card.textContent()), "the screen counts A");
  await shot("light-restored");
  await pages.hub.getByRole("button", { name: "Ya lo revisé" }).click();
  await card.waitFor({ state: "detached" });
});

test("on another server, with only the copy and the code: another key, and A goes on", async () => {
  const since = await linkedAt();
  compose("rm", "-sf", ...HUB);
  const volumes = docker(
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
  )
    .split("\n")
    .filter((name) => /_grafito_(pg|secrets)$/.test(name));
  assert.equal(volumes.length, 2);
  docker("volume", "rm", ...volumes);
  compose("up", "-d", "--wait", "--no-build", "postgres", "backup");
  compose("exec", "-T", "backup", "grafito-backup", "restore-db");
  compose("up", "-d", "--wait", "--no-build", ...HUB);
  compose("restart", "hub-tls");
  await pages.hub.context().close();
  pages.hub = await enter("hub", "admin@grafito.app");
  const page = pages.hub;
  await page.getByText("La clave del Hub no está en este servidor").waitFor();
  await shot("light-no-key");
  await page
    .locator('[name="hub-recovery"]')
    .fill(`${code.slice(0, -1)}${code.endsWith("0") ? 1 : 0}`);
  await page.getByRole("button", { name: "Dar otra clave al Hub" }).click();
  await page.getByText("El código de recuperación no es válido.").waitFor();
  await page.locator('[name="hub-recovery"]').fill(code.toUpperCase());
  await page.getByRole("button", { name: "Dar otra clave al Hub" }).click();
  await until(
    async () =>
      (
        await query(
          "a",
          `select 1 from federation_event where operation = 'link.hubkey'
        and reason = 'recovery'`,
        )
      ).length,
    "A takes the key the code signed",
    60_000,
  );
  await back();
  await link("a", "active");
  await trust("a", "active");
  assert.equal(+(await linkedAt()), +since);
  await shot("light-recovered");
});

test("the record of the Hub is whole, and its log has no errors nor secrets", async () => {
  const log = compose("logs", "--no-log-prefix", "app");
  assert.ok(!log.includes(code) && !log.toLowerCase().includes(code.slice(12)));
  const bad = log.split("\n").filter((line) => /error|ECONN|ENOTFOUND/i.test(line));
  assert.deepEqual(bad, []);
  const operations = (
    await query("hub", `select operation from federation_event order by seq`)
  ).map((item) => item.operation);
  for (const name of ["hub.recovery", "hub.restored", "hub.recover"])
    assert.ok(operations.includes(name), name);
});
