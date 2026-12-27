/**
 * The bench of the federation: a Hub and nodes A, B and C, each with its own network, database and
 * secrets (compose.yml), joined through their screens. Whoever imports it gets them running before
 * its tests, with an administrator signed in on each, and removed after them.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";

const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const engine = (process.env.E2E_BROWSERS ?? "chromium").split(",")[0];
const PASSWORD = randomBytes(12).toString("base64url");
const certs = mkdtempSync(join(tmpdir(), "grafito-federation-certs-"));
const LIGHT_ENV = {
  GRAFITO_PORT: "28080",
  BETTER_AUTH_URL: "http://127.0.0.1:28080",
  POSTGRES_PASSWORD: "test",
  BACKUP_PASSWORD: "only-for-this-test-bench",
  BETTER_AUTH_SECRET: "",
  GRAFITO_ENCRYPTION_KEY: "",
  GRAFITO_TRUSTED_PROXY: "",
  FEDERATION_HEARTBEAT_INTERVAL_SECONDS: process.env.FEDERATION_HEARTBEAT ?? "5",
  FEDERATION_OFFLINE_TIMEOUT_SECONDS: process.env.FEDERATION_HEARTBEAT ? "180" : "15",
};
/** The light Hub, as it is installed, with one node: docker-compose.hub.yml and light.yml. */
const light = process.env.FEDERATION_LIGHT === "1";
const project = light ? "grafito-federation-light" : "grafito-federation-test";
/** Other files over compose.yml (FEDERATION_FILES, by commas). */
const files = light
  ? ["../../docker-compose.hub.yml", "light.yml"]
  : ["compose.yml", ...(process.env.FEDERATION_FILES?.split(",") ?? [])];
// Not the .env of whoever runs it.
writeFileSync(join(certs, "empty.env"), "");
const compose = (...args) =>
  execFileSync(
    "docker",
    [
      "compose",
      ...["-p", project, "--env-file", join(certs, "empty.env")],
      ...files.flatMap((name) => ["-f", `tests/federation/${name}`]),
      ...args,
    ],
    {
      env: {
        ...process.env,
        FEDERATION_TEST_CERTS: certs.replaceAll("\\", "/"),
        ...(light ? LIGHT_ENV : {}),
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    },
  );
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });

const SITES = {
  hub: { port: 28080, db: 25430 },
  a: { port: 28081, db: 25431 },
  b: { port: 28082, db: 25432 },
  c: { port: 28083, db: 25433 },
};
if (light) for (const site of ["b", "c"]) delete SITES[site];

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

/** A session of somebody, on the page of the federation. */
async function enter(site, email) {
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
  return page;
}

/** Somebody in front of a browser, who has not been anywhere yet. */
async function visitor(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
}

/** Somebody with a role, and the password of the bench. */
async function account(site, name, roleId) {
  const id = randomUUID();
  const email = `${name.toLowerCase().replaceAll(" ", ".")}@grafito.app`;
  await query(
    site,
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $3, $2, false, now(), now())`,
    [id, email, name],
  );
  await query(
    site,
    `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, await hashPassword(PASSWORD)],
  );
  await query(
    site,
    `insert into app_user_role (user_id, role_id, login_name) values ($1, $2, $3)`,
    [id, roleId, `${name}-${site}`],
  );
  return { id, email };
}

/** The administrator of an installation that was just made, signed in. */
async function administrator(site) {
  const { id, email } = await account(site, "admin", "admin");
  await query(
    site,
    `insert into app_admin (user_id, must_change_password, login_name, chosen) values ($1, false, $2, true)`,
    [id, `admin-${site}`],
  );
  pages[site] = await enter(site, email);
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
  await page.getByRole("button", { name: "Crear código", exact: true }).click();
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
    const launch =
      engine === "chrome"
        ? {
            channel: "chrome",
            // An invented camera and microphone, for the calls.
            args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
          }
        : {};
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

const saveDelegation = (page) =>
  page
    .locator("section", { has: page.getByRole("heading", { name: "Lo que delego" }) })
    .last()
    .getByRole("button", { name: "Guardar" })
    .click();

export {
  account,
  certs,
  compose,
  docker,
  enter,
  fillJoin,
  ids,
  invite,
  joined,
  link,
  pages,
  PASSWORD,
  project,
  query,
  row,
  saveDelegation,
  sendJoin,
  SITES,
  trust,
  until,
  visitor,
};
