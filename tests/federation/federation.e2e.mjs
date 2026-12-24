/**
 * Two and more Grafitos that talk to each other: a Hub and nodes A, B and C, each with its own
 * network, database and secrets (compose.yml), joined through their screens. Not part of
 * `npm test`. It starts the stack, makes a certificate authority for it and removes everything.
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome \
 *   node --test tests/federation/federation.e2e.mjs
 *
 * FEDERATION_KEEP=1 leaves it running. Needs docker and openssl.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const engine = (process.env.E2E_BROWSERS ?? "chromium").split(",")[0];
const PASSWORD = randomBytes(12).toString("base64url");
const certs = mkdtempSync(join(tmpdir(), "grafito-federation-certs-"));
const project = "grafito-federation-test";
const compose = (...args) =>
  execFileSync("docker", ["compose", "-f", "tests/federation/compose.yml", ...args], {
    env: { ...process.env, FEDERATION_TEST_CERTS: certs.replaceAll("\\", "/") },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const SITES = {
  hub: { port: 28080, db: 25430 },
  a: { port: 28081, db: 25431 },
  b: { port: 28082, db: 25432 },
  c: { port: 28083, db: 25433 },
};

function certificates() {
  const ssl = (...args) => execFileSync("openssl", args, { cwd: certs, stdio: "pipe" });
  const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  writeFileSync(
    join(certs, "ca.cnf"),
    "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:true\n",
  );
  writeFileSync(join(certs, "san.cnf"), "subjectAltName=DNS:hub.test\n");
  const config = ["-config", "ca.cnf"];
  ssl(
    "req",
    "-x509",
    ...config,
    "-extensions",
    "ca",
    ...curve,
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    "-subj",
    "/CN=Test CA",
  );
  ssl("req", ...config, ...curve, "-keyout", "hub.key", "-out", "hub.csr", "-subj", "/CN=hub.test");
  ssl(
    "x509",
    "-req",
    "-in",
    "hub.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "hub.pem",
    "-days",
    "2",
    "-extfile",
    "san.cnf",
  );
}

async function query(site, text, values = []) {
  const client = new pg.Client(`postgres://grafito:test@127.0.0.1:${SITES[site].db}/grafito`);
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function until(check, label, ms = 40_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** The administrator of an installation that was just made, signed in. */
async function administrator(site) {
  const id = randomUUID();
  const email = `admin@grafito.app`;
  await query(
    site,
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, 'admin', $2, false, now(), now())`,
    [id, email],
  );
  await query(
    site,
    `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, await hashPassword(PASSWORD)],
  );
  await query(
    site,
    `insert into app_user_role (user_id, role_id, login_name) values ($1, 'admin', $2)`,
    [id, `admin-${site}`],
  );
  await query(
    site,
    `insert into app_admin (user_id, must_change_password, login_name, chosen) values ($1, false, $2, true)`,
    [id, `admin-${site}`],
  );
  const base = `http://127.0.0.1:${SITES[site].port}`;
  const response = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(response.status, 200, `sign-in ${site}`);
  const token = response.headers.get("set-auth-token");
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript((value) => {
    localStorage.setItem("grafito-auth.bearer-token", value);
  }, token);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
  await page.goto(`${base}/admin`);
  await page.getByRole("button", { name: "Federación" }).first().click();
  await page.locator(`[data-ui="federation-${site === "hub" ? "hub" : "node"}"]`).waitFor();
  pages[site] = page;
}

let browser;
const pages = {};
const ids = {};

async function invite(label) {
  const page = pages.hub;
  await page.locator('[name="invite-label"]').fill(label);
  await page.locator('[name="invite-url"]').fill("https://hub.test");
  const shown = page.locator('[data-ui="join-code"]');
  const before = (await shown.count()) ? await shown.textContent() : "";
  await page.getByRole("button", { name: "Crear código" }).click();
  return until(async () => {
    const code = (await shown.count()) ? await shown.textContent() : "";
    return code !== before && code;
  }, "a joining code");
}

async function fillJoin(site, code, { ca = true, inside = true } = {}) {
  const page = pages[site];
  await page.locator('[name="join-code"]').fill(code);
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await page.locator('[data-ui="join-hub"]').waitFor();
  await page.locator('[name="join-name"]').fill(`Sede ${site.toUpperCase()}`);
  await page.getByText("Red y certificado").click();
  await page.locator('[name="allow-private"]').setChecked(inside);
  await page.locator('[name="ca-pem"]').fill(ca ? readFileSync(join(certs, "ca.pem"), "utf8") : "");
}
const sendJoin = (site) =>
  pages[site].getByRole("button", { name: "Vincular", exact: true }).click();

const row = (label) => pages.hub.locator(`[data-node="${label}"]`);
const trust = (site, state, ms) =>
  until(
    async () =>
      (await query("hub", `select trust from federation_node where id = $1`, [ids[site]]))[0]
        ?.trust === state,
    `${site} ${state} on the Hub`,
    ms,
  );
const link = (site, state) =>
  until(
    async () => (await query(site, `select state from federation_link`))[0]?.state === state,
    `${site} ${state} on the node`,
  );

async function joined(site, label) {
  await fillJoin(site, await invite(label));
  await sendJoin(site);
  await link(site, "enrolling");
  ids[site] = (await query(site, `select instance_id from federation_self`))[0].instance_id;
  await row(label).getByRole("button", { name: "Aprobar" }).click();
  await link(site, "active");
}

before(
  async () => {
    certificates();
    compose("up", "-d", "--wait", "--no-build");
    const launch = engine === "chrome" ? { channel: "chrome" } : {};
    browser = await playwright[engine === "chrome" ? "chromium" : engine].launch(launch);
    await Promise.all(Object.keys(SITES).map(administrator));
  },
  { timeout: 240_000 },
);

after(async () => {
  await browser?.close();
  if (!process.env.FEDERATION_KEEP) compose("down", "-v", "--remove-orphans");
  rmSync(certs, { recursive: true, force: true });
});

test("the certificate and a private network are refused until the administrator says so", async () => {
  const code = await invite("Prueba");
  await fillJoin("a", code, { inside: false });
  await sendJoin("a");
  await pages.a.getByText("El Hub está en una red privada.").waitFor();
  await pages.a.locator('[name="allow-private"]').check();
  await pages.a.locator('[name="ca-pem"]').fill("");
  await sendJoin("a");
  await pages.a.getByText("El certificado del Hub no es válido").waitFor();
  assert.equal((await query("a", `select 1 from federation_link`)).length, 0);
  assert.equal((await query("hub", `select 1 from federation_node`)).length, 0);
});

test("A joins: the same fingerprint on both screens, delegation, and approval", async () => {
  const code = await invite("Sede A");
  await fillJoin("a", code);
  await pages.a.locator('[name="federation.users.read"]').check();
  await pages.a.locator('[name="federation.roles.manage"]').check();
  await sendJoin("a");
  await link("a", "enrolling");
  ids.a = (await query("a", `select instance_id from federation_self`))[0].instance_id;
  const there = await row("Sede A").locator('[data-ui="fingerprint"]').textContent();
  await pages.a.getByText("Esta instancia", { exact: true }).waitFor();
  const prints = await pages.a.locator('[data-ui="fingerprint"]').allTextContents();
  assert.ok(prints.includes(there), `${there} in ${prints}`);
  await row("Sede A").getByText("Delega 2 permisos").waitFor();
  await row("Sede A").getByRole("button", { name: "Aprobar" }).click();
  await link("a", "active");
  await row("Sede A").getByText("En línea").waitFor();
  await pages.a.locator('[data-link="active"]').waitFor();
});

test("B and C join too", async () => {
  await joined("b", "Sede B");
  await joined("c", "Sede C");
  await row("Sede C").getByText("En línea").waitFor();
});

const saveDelegation = (page) =>
  page
    .locator("section", { has: page.getByRole("heading", { name: "Lo que delego" }) })
    .last()
    .getByRole("button", { name: "Guardar" })
    .click();

test("A reports what it delegates: the same figures on both sides, and what is unknown says so", async () => {
  const page = pages.a;
  for (const name of ["monitoring", "storage", "backups", "security"])
    await page.locator(`[name="federation.${name}.read"]`).check();
  await saveDelegation(page);
  const report = async () =>
    (await query("hub", `select report from federation_status where node_id = $1`, [ids.a]))[0]
      ?.report;
  const got = await until(async () => {
    const found = await report();
    return found?.security && found.backups?.database && found;
  }, "the report of A");
  const [own] = await query("a", `select count(*)::int n from "user"`);
  assert.equal(got.security.people, own.n);
  const [size] = await query("a", `select pg_database_size('grafito')::bigint n`);
  assert.ok(Math.abs(got.storage.database - Number(size.n)) < 5_000_000);
  const memory = docker("exec", `${project}-a-app-1`, "node", "-p", "os.totalmem()").trim();
  assert.equal(got.monitoring.memory.total, Number(memory));
  assert.equal(got.storage.files, null);
  assert.equal(got.services, undefined);
  assert.deepEqual([got.backups.database.ok, got.backups.database.encrypted], [true, true]);

  await row("Sede A").getByRole("button", { name: "Detalles" }).click();
  const part = (name) => row("Sede A").locator(`[data-section="${name}"]`);
  await part("services").getByText("No delegado").waitFor();
  await part("storage").getByText("Sin datos").waitFor();
  await part("security").getByText(`de ${own.n} personas`).waitFor();
  await row("Sede A").locator('[data-ui="federation-history"] tbody tr').first().waitFor();
  await page.getByText("Lo último que se envió").click();
  await page.locator('[data-section="security"]').getByText(`de ${own.n} personas`).waitFor();
  const people = pages.hub.locator('[data-figure="people"]');
  await people.getByText("Según 1 de 3 instancias").waitFor();

  // It has no antivirus container, and says so.
  await pages.hub
    .locator('[data-ui="federation-alerts"] [data-alert="service"]')
    .getByText("Sede A")
    .waitFor();
  await row("Sede A").getByText("Con alertas").waitFor();
  if (process.env.FEDERATION_SHOTS)
    for (const site of ["hub", "a"])
      await pages[site].screenshot({
        path: join(process.env.FEDERATION_SHOTS, `report-${site}.png`),
      });

  // What is withdrawn goes from the Hub with the next report.
  await page.locator('[name="federation.security.read"]').uncheck();
  await saveDelegation(page);
  await until(async () => !(await report()).security, "the section withdrawn");
  await part("security").getByText("No delegado").waitFor();
  await pages.hub
    .locator('[data-ui="federation-alerts"] [data-alert="service"]')
    .waitFor({ state: "detached" });
});

test("a backup that fails is told, and the hour of the last good one stays", async () => {
  const status = async () =>
    JSON.parse(
      (await query("a", `select value from app_setting where key = 'backup_database'`))[0].value,
    );
  const good = await status();
  // Its folder can no longer be written.
  docker(
    "exec",
    "-e",
    "BACKUP_PASSWORD=",
    `${project}-a-backup-1`,
    "sh",
    "-c",
    "sed 's#^ROOT=.*#ROOT=/proc/none#' /usr/local/bin/grafito-backup >/tmp/broken && ! sh /tmp/broken now",
  );
  const failed = await status();
  assert.equal(failed.ok, false);
  assert.equal(failed.okAt, good.okAt);
  assert.ok(failed.at > good.at);
  assert.match(docker("exec", `${project}-a-backup-1`, "grafito-backup", "check"), /check OK/);
  const [check] = await query("a", `select value from app_setting where key = 'backup_check'`);
  assert.equal(JSON.parse(check.value).ok, true);
  await row("Sede A").locator('[data-section="backups"]').getByText("Falló").waitFor();
});

test("a used code is of no use, on the screen as well", async () => {
  const code = await invite("Otra");
  await query("hub", `update federation_invite set used_at = now() where used_at is null`);
  await pages.b.getByRole("button", { name: "Desvincular" }).click();
  await pages.b.getByRole("dialog").getByRole("button", { name: "Desvincular" }).click();
  await link("b", "disconnected");
  await trust("b", "disconnected");
  await fillJoin("b", code);
  await sendJoin("b");
  await pages.b.getByText("La invitación venció, ya se usó o se canceló.").waitFor();
  await joined("b", "Sede B");
});

test("from A there is no way to B, and nodes answer nothing", async () => {
  const reach = (url) =>
    docker(
      "exec",
      `${project}-a-app-1`,
      "node",
      "-e",
      `fetch("${url}",{method:"POST",body:"x",signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.status),()=>console.log("none"))`,
    ).trim();
  assert.equal(reach("http://b-app:8080/api/health"), "none");
  assert.equal(reach("http://hub-app:8080/api/health"), "none");
  assert.equal(reach("http://127.0.0.1:8080/api/federation/v1/heartbeat"), "404");
  assert.equal(
    (
      await fetch("http://127.0.0.1:28080/api/federation/v1/heartbeat", {
        method: "POST",
        body: "x",
      })
    ).status,
    400,
  );
});

test("the keys of both sides change and the link goes on", async () => {
  const kid = async (site, id) =>
    (
      await query(
        site,
        `select key_id from federation_key where instance_id = $1 and state = 'active'`,
        [id],
      )
    )[0]?.key_id;
  const hubId = (await query("hub", `select instance_id from federation_self`))[0].instance_id;
  const before = { node: await kid("hub", ids.a), hub: await kid("a", hubId) };
  await pages.a.getByRole("button", { name: "Cambiar la clave" }).click();
  await pages.hub.getByRole("button", { name: "Cambiar la clave" }).click();
  await until(async () => (await kid("hub", ids.a)) !== before.node, "the key of A on the Hub");
  await until(async () => (await kid("a", hubId)) !== before.hub, "the key of the Hub on A");
  assert.equal(await kid("hub", ids.a), await kid("a", ids.a));
});

test("without the Hub, A works, suspends it at once, and tells it later", async () => {
  compose("stop", "hub-app");
  try {
    await pages.a.getByRole("button", { name: "Suspender", exact: true }).click();
    await pages.a.getByText("Suspendida aquí").waitFor();
    assert.equal((await fetch("http://127.0.0.1:28081/api/health")).status, 200);
    await until(
      async () => (await query("a", `select error from federation_link`))[0].error,
      "A notes that the Hub is away",
    );
  } finally {
    compose("start", "hub-app");
  }
  await until(
    async () =>
      (await fetch("http://127.0.0.1:28080/api/health").catch(() => null))?.status === 200,
    "the Hub is back",
  );
  // Its waits double with each failure, and the gateway of the Hub takes a while to find it again.
  await trust("a", "suspended", 100_000);
  await pages.hub.reload();
  await row("Sede A").getByText("Suspendida por la instancia").waitFor();
  await pages.a.getByRole("button", { name: "Reanudar", exact: true }).click();
  await trust("a", "active");
});

test("a node restarted that nobody visits calls the Hub by itself, and offline shows", async () => {
  compose("stop", "c-app");
  await row("Sede C").getByText("Sin conexión").waitFor({ timeout: 40_000 });
  // The Hub was started a moment ago: it waits for the limit before it takes anybody for silent.
  await pages.hub
    .locator('[data-ui="federation-alerts"] [data-alert="offline"]')
    .getByText("Sede C")
    .waitFor({ timeout: 40_000 });
  const [bell] = await query(
    "hub",
    `select count(*)::int n from notice where kind = 'federation' and title = 'Sede C'`,
  );
  assert.ok(bell.n >= 1);
  compose("start", "c-app");
  await row("Sede C").getByText("En línea").waitFor({ timeout: 40_000 });
});

test("a copy of the volume of the keys and the database of C is noticed, and both stop", async () => {
  const dump = docker("exec", `${project}-c-db-1`, "pg_dump", "-U", "grafito", "grafito");
  docker("network", "create", `${project}-copy`);
  try {
    docker(
      "run",
      "-d",
      "--name",
      `${project}-copy-db`,
      "--network",
      `${project}-copy`,
      "--tmpfs",
      "/var/lib/postgresql/data",
      "-e",
      "POSTGRES_USER=grafito",
      "-e",
      "POSTGRES_PASSWORD=test",
      "-e",
      "POSTGRES_DB=grafito",
      "postgres:16-alpine",
    );
    await until(() => {
      try {
        docker("exec", `${project}-copy-db`, "pg_isready", "-h", "127.0.0.1", "-U", "grafito");
        return true;
      } catch {
        return false;
      }
    }, "the database of the copy");
    execFileSync("docker", ["exec", "-i", `${project}-copy-db`, "psql", "-q", "-U", "grafito"], {
      input: dump,
      stdio: ["pipe", "ignore", "pipe"],
    });
    docker(
      "create",
      "--name",
      `${project}-copy-app`,
      "--network",
      `${project}-copy`,
      "-v",
      `${project}_c_secrets:/app/.data/secrets`,
      "-e",
      "FEDERATION_MODE=node",
      "-e",
      `DATABASE_URL=postgres://grafito:test@${project}-copy-db:5432/grafito`,
      process.env.FEDERATION_TEST_IMAGE ?? project,
    );
    docker("network", "connect", `${project}_c`, `${project}-copy-app`);
    docker("start", `${project}-copy-app`);
    await trust("c", "suspended");
    await link("c", "suspended");
    await row("Sede C").getByText("Posible copia").waitFor();
    assert.equal(await row("Sede C").getByRole("button", { name: "Reanudar" }).count(), 0);
    await pages.c.getByText("mensajes de dos copias").waitFor();
  } finally {
    try {
      docker("rm", "-fv", `${project}-copy-app`, `${project}-copy-db`);
    } finally {
      docker("network", "rm", `${project}-copy`);
    }
  }
});

test("the Hub revokes: A knows it in its next call, keeps its data and can come back", async () => {
  await row("Sede A").getByRole("button", { name: "Revocar" }).click();
  await pages.hub.getByRole("dialog").getByRole("button", { name: "Revocar" }).click();
  await link("a", "revoked");
  await pages.a.locator('[data-link="revoked"]').waitFor();
  assert.equal((await query("a", `select 1 from federation_delegation`)).length, 0);
  assert.equal((await query("a", `select 1 from "user"`)).length > 0, true);
  await joined("a", "Sede A");
});

test("what the Hub keeps has no private key, and its log says nothing of the messages", async () => {
  const key = docker("exec", `${project}-a-app-1`, "cat", "/app/.data/secrets/federation-key");
  const dump = docker("exec", `${project}-hub-db-1`, "pg_dump", "-U", "grafito", "grafito");
  assert.ok(!dump.includes(key.trim().slice(-64)));
  const log = compose("logs", "hub-app", "hub-gateway", "hub-tls", "a-app");
  assert.ok(!/eyJ[A-Za-z0-9_-]{20}/.test(log));
  assert.ok(!log.includes("grafito-join1-"));
});

test("on a narrow screen both boards fit", async () => {
  for (const site of ["hub", "a"]) {
    await pages[site].setViewportSize({ width: 390, height: 800 });
    const board = pages[site].locator('[data-ui^="federation-"]').first();
    await board.waitFor();
    const { inside, outside } = await board.evaluate((element) => ({
      inside: element.scrollWidth,
      outside: element.clientWidth,
    }));
    assert.ok(inside <= outside + 1, `${site}: ${inside} in ${outside}`);
    if (process.env.FEDERATION_SHOTS)
      await pages[site].screenshot({ path: join(process.env.FEDERATION_SHOTS, `${site}-390.png`) });
    await pages[site].setViewportSize({ width: 1280, height: 900 });
    if (process.env.FEDERATION_SHOTS)
      await pages[site].screenshot({ path: join(process.env.FEDERATION_SHOTS, `${site}.png`) });
  }
});
