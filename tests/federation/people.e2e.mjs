/**
 * Somebody of A signs in on B with their account of A, through a browser: introduced by the Hub,
 * accepted on both sides and approved on B. The same bench as federation.e2e.mjs, and as there:
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome node --test tests/federation/people.e2e.mjs
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import { account, ids, joined, pages, PASSWORD, query, until, visitor } from "./bench.mjs";

assert.equal(process.env.FEDERATION_FILES, "people.yml", "run it with FEDERATION_FILES=people.yml");

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    await run();
    broken = false;
  });

const A = "http://a.localhost:28081";
const B = "http://b.localhost:28082";
let person;
let guest;
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));

/** The card, and not the window around it. */
const card = (site) =>
  pages[site]
    .locator("section", {
      has: pages[site].getByRole("heading", { name: "Personas de otras instancias", exact: true }),
    })
    .last();
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);
/** A page, or a part of one. */
async function shot(what, name) {
  if (process.env.FEDERATION_SHOTS)
    await what.screenshot({ path: join(process.env.FEDERATION_SHOTS, `people-${name}.png`) });
}
const guestOf = async () => (await query("b", `select * from federation_guest`))[0];
async function newVisitor() {
  const made = await visitor();
  contexts.push(made.context());
  return made;
}
/** From the sign-in page of B to the one of A, or straight through it. */
async function fromB(page) {
  await page.goto(`${B}/login`);
  await page.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede A" }).click();
}

test("the Hub introduces two instances that take part, and each accepts the other", async () => {
  await joined("a", "Sede A");
  await joined("b", "Sede B");
  for (const site of ["a", "b"]) await pages[site].locator('[name="people-on"]').click();
  const one = pages.hub.locator('[name="introduce-one"]');
  await one
    .locator("option", { hasText: "Sede B" })
    .waitFor({ state: "attached", timeout: 60_000 });
  await one.selectOption({ label: "Sede A" });
  await pages.hub.locator('[name="introduce-other"]').selectOption({ label: "Sede B" });
  await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
  await pages.hub.locator('[data-ui="introduction"]').waitFor();

  await peer("a", "Sede B").waitFor({ timeout: 60_000 });
  await peer("b", "Sede A").waitFor({ timeout: 60_000 });
  const shown = await peer("b", "Sede A").locator('[data-ui="fingerprint"]').textContent();
  const own = await pages.a.locator('[data-ui="fingerprint"]').allTextContents();
  assert.ok(own.includes(shown), "the same fingerprint on both screens");

  await peer("a", "Sede B").locator('[name="outgoing"]').check();
  await peer("a", "Sede B").getByRole("button", { name: "Aceptar" }).click();
  await peer("b", "Sede A").locator('[name="incoming"]').check();
  assert.equal(await peer("b", "Sede A").locator('[name="approval"]').isChecked(), true);
  await peer("b", "Sede A").getByRole("button", { name: "Aceptar" }).click();
  await until(async () => {
    const [row] = await query("b", `select incoming, outgoing, approval from federation_peer`);
    return row?.incoming && !row.outgoing && row.approval;
  }, "B accepts A");
  // The role of its people is there, with the least.
  const roles = await query("b", `select id, name from app_role where id = $1`, [`guest:${ids.a}`]);
  assert.equal(roles[0]?.name, "Personas de Sede A");
});

test("without the permission nobody goes, and with it they are asked first", async () => {
  await query(
    "a",
    `insert into app_role (id, name) values ('stays', 'Se queda'), ('goes', 'Viaja')`,
  );
  await query(
    "a",
    `insert into app_role_permission (role_id, permission_key) values
      ('stays', 'notes.read'), ('goes', 'notes.read'), ('goes', 'federation.travel')`,
  );
  const stays = await account("a", "Luis Queda", "stays");
  person = await account("a", "Ana Viaja", "goes");

  const other = await newVisitor();
  await fromB(other);
  await signInOn(other, stays.email);
  await other.getByText("Desde aquí no se puede entrar en esa instancia.").waitFor();
  assert.equal((await query("b", `select 1 from federation_guest`)).length, 0);
});

/** The page of A asks who they are, and stays where they were going. */
async function signInOn(page, email) {
  await page.waitForURL(`${A}/federation/go**`);
  await page.getByLabel("Usuario", { exact: true }).fill(email.split("@")[0]);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

test("the person comes from A, waits, is approved and is in", async () => {
  guest = await newVisitor();
  const asked = [];
  guest.on("request", (request) => asked.push(request.url()));
  await fromB(guest);
  await signInOn(guest, person.email);
  await guest.getByRole("heading", { name: "Entrar en Sede B" }).waitFor();
  await guest.getByText("«Ana Viaja»").waitFor();
  await shot(guest, "asked");
  await guest.getByRole("button", { name: "Continuar" }).click();
  await guest.getByRole("heading", { name: "Falta la aprobación" }).waitFor();
  assert.equal(guest.url(), `${B}/federation/in`);
  await shot(guest, "waiting");
  // Who they are never goes in an address that a server sees.
  assert.ok(asked.length && !asked.some((url) => url.split("#")[0].includes("id_token")));
  assert.equal(
    (await query("b", `select 1 from "user" where email like '%federation%'`)).length,
    0,
  );

  const waiting = card("b").locator('[data-guest="Ana Viaja · Sede A"]');
  await waiting.waitFor({ timeout: 30_000 });
  await shot(card("b"), "card");
  await waiting.getByRole("button", { name: "Aprobar" }).click();
  await until(async () => (await guestOf()).state === "admitted", "admitted");

  // The second time nothing is asked: they already said yes, and A knows them.
  await fromB(guest);
  await guest.waitForURL(`${B}/`);
  const row = await until(async () => {
    const found = await guestOf();
    return found.user_id && found;
  }, "an account on B");
  const [made] = await query(
    "b",
    `select u.name, u.email, r.role_id, r.source, a."providerId" as provider from "user" u
     join app_user_role r on r.user_id = u.id join account a on a."userId" = u.id where u.id = $1`,
    [row.user_id],
  );
  assert.deepEqual(made, {
    name: "Ana Viaja · Sede A",
    email: `${row.id}@federation.grafito.app`,
    role_id: `guest:${ids.a}`,
    source: "federation",
    provider: `federation:${ids.a}`,
  });
  const hours = (new Date(row.until) - Date.now()) / 3_600_000;
  assert.ok(hours > 7.9 && hours <= 8, `${hours} hours`);
});

const pulse = (page) =>
  page.evaluate(async () => {
    const token = localStorage.getItem("grafito-auth.bearer-token");
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const response = await fetch("/api/auth/get-session", { headers });
    return (await response.json())?.user?.name ?? null;
  });
const post = (page, path, body) =>
  page.evaluate(
    async ([to, data]) => {
      const token = localStorage.getItem("grafito-auth.bearer-token");
      const response = await fetch(to, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(data),
      });
      return response.status;
    },
    [path, body],
  );

test("they cannot call themselves something else, nor come in another way", async () => {
  assert.equal(await pulse(guest), "Ana Viaja · Sede A");
  assert.equal(await post(guest, "/api/auth/update-user", { name: "Administrador" }), 403);
  assert.equal(await pulse(guest), "Ana Viaja · Sede A");
  assert.notEqual(await post(guest, "/api/auth/link-social", { provider: "google" }), 200);
  assert.equal(await post(guest, "/api/auth/federation/sign-in", { token: "x", state: "x" }), 400);
  await guest.goto(`${B}/account?section=profile`);
  await guest.locator('[data-ui="account-content"]').getByText("Ana Viaja · Sede A").waitFor();
  assert.equal(await guest.getByText("Contraseña", { exact: true }).count(), 0);
  // Somebody of B changes theirs as always.
  const local = await account("b", "Eva Local", "miembro");
  const page = await newVisitor();
  await page.goto(`${B}/login`);
  await page.getByLabel("Usuario", { exact: true }).fill(local.email.split("@")[0]);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await until(() => pulse(page), "Eva in B");
  assert.equal(await post(page, "/api/auth/update-user", { name: "Eva Otra" }), 200);
});

test("the administration of B shows where they are from, and their role has a limit", async () => {
  const page = pages.b;
  const open = async (...names) => {
    for (const name of names) await page.getByRole("button", { name, exact: true }).first().click();
  };
  await open("Usuarios y permisos", "Usuarios");
  await page.getByText("Ana Viaja · Sede A").waitFor();
  await page.getByText("Otra instancia", { exact: true }).waitFor();
  await open("Roles");
  await page.getByText("Personas de Sede A").click();
  const share = page.getByRole("button", { name: /^Compartir/ }).first();
  await share.waitFor();
  assert.equal(await share.isDisabled(), true);
  await shot(page, "role");
  await open("Federación");
  await page.locator('[data-ui="federation-node"]').waitFor();
});

const out = (page) => until(async () => (await pulse(page)) === null, "out of B", 90_000);

test("the visit ends after its hours, and coming back is one press", async () => {
  await query("b", `update federation_guest set until = now()`);
  await out(guest);
  await fromB(guest);
  await guest.waitForURL(`${B}/`);
  assert.equal(await pulse(guest), "Ana Viaja · Sede A");
});

test("closed on B, they are out and do not come back until somebody admits them", async () => {
  const row = card("b").locator('[data-guest="Ana Viaja · Sede A"]');
  await row.getByRole("button", { name: "Cerrar", exact: true }).click();
  await out(guest);
  await guest.setViewportSize({ width: 390, height: 780 });
  await guest.goto(`${B}/login`);
  await guest.locator('[data-ui="guest-homes"]').waitFor();
  await shot(guest, "sign-in-390");
  await fromB(guest);
  await guest.getByText("Esta instancia cerró tu acceso.").waitFor();
  await shot(guest, "closed-390");
  await guest.setViewportSize({ width: 1280, height: 800 });
  await row.getByRole("button", { name: "Volver a admitir" }).click();
  await until(async () => (await guestOf()).state === "admitted", "admitted again");
  await fromB(guest);
  await guest.waitForURL(`${B}/`);
});

test("deleted on A, they are out of B by itself", async () => {
  assert.equal(await pulse(guest), "Ana Viaja · Sede A");
  await query("a", `delete from "user" where id = $1`, [person.id]);
  await out(guest);
  // Both wrote every visit with the same number.
  const of = async (site, operation) =>
    (
      await query(
        site,
        `select correlation_id from federation_event where operation = $1 and outcome = 'ok' order by 1`,
        [operation],
      )
    ).map((item) => item.correlation_id);
  const entered = [...(await of("b", "people.enter")), ...(await of("b", "people.wait"))].sort();
  const went = await of("a", "people.go");
  assert.ok(entered.length >= 4 && entered.every((id) => went.includes(id)));
});

test("without the introduction B no longer offers A", async () => {
  await pages.hub
    .locator('[data-ui="introduction"]')
    .getByRole("button", { name: "Quitar" })
    .click();
  await pages.hub.getByRole("dialog").getByRole("button", { name: "Quitar", exact: true }).click();
  await until(async () => {
    const [row] = await query("b", `select introduced from federation_peer`);
    return row?.introduced === false;
  }, "B hears of it");
  const page = await newVisitor();
  await page.goto(`${B}/login`);
  await page.getByRole("button", { name: "Entrar", exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator('[data-ui="guest-homes"]').count(), 0);
});
