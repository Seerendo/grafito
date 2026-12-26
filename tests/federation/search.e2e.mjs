/**
 * Somebody of A searches at B and at C from their own search box, through a browser: a tab for
 * each instance, nothing sent before it is asked, only what they may read there, and what they
 * find opened with their account of A (docs/FEDERATION-SEARCH-DESIGN.md). Each instance has a
 * search engine of its own:
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,search.yml E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome node --test tests/federation/search.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of before Phase 9, C is an instance that does not
 * answer searches: it has no tab, and the rest is the same.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import {
  account,
  compose,
  docker,
  ids,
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
const old = Boolean(process.env.FEDERATION_TEST_OLD_IMAGE);
const hosts = old ? ["b"] : ["b", "c"];

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run(context);
    } catch (error) {
      for (const [index, page] of (context0?.pages() ?? []).entries())
        await shot(page, `failed-${index}`);
      throw error;
    }
    broken = false;
  });

const URLS = Object.fromEntries(
  ["a", "b", "c"].map((site, index) => [site, `http://${site}.localhost:${28081 + index}`]),
);
/** What is searched. Nobody but the instance that is asked may ever have it. */
const WORD = `palabra${randomBytes(5).toString("hex")}`;
const LEVELS = ["public", "internal", "confidential", "restricted"];
let context0;
let page;
let ana;
const owners = {};
/** Every request of Ana's browser to another instance. */
const sent = [];
after(() => context0?.close());

async function shot(from, name) {
  if (process.env.FEDERATION_SHOTS)
    await from.screenshot({ path: join(process.env.FEDERATION_SHOTS, `search-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function doc(site, id, title, folder, text) {
  await query(
    site,
    `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at, updated_at, rev)
     values ($1, $2, $3, 'markdown', $4, $5, 1, 1, 1)`,
    [owners[site].id, id, title, text, folder],
  );
}
const folder = (site, id, name, parent) =>
  query(
    site,
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
    [owners[site].id, id, name, parent],
  );
const indexed = (site, n) =>
  until(
    async () =>
      (await query(site, `select count(*)::int n from content_index`).catch(() => [{ n: 0 }]))[0]
        .n >= n,
    `the index of ${site}`,
    90_000,
  );

test("three instances, with documents at B and C", async () => {
  for (const site of ["a", "b", "c"]) await joined(site, `Sede ${site.toUpperCase()}`);
  for (const site of ["a", "b", "c"]) await pages[site].locator('[name="people-on"]').click();
  const one = pages.hub.locator('[name="introduce-one"]');
  await one
    .locator("option", { hasText: "Sede A" })
    .waitFor({ state: "attached", timeout: 60_000 });
  for (const other of ["Sede B", "Sede C"]) {
    await one.selectOption({ label: "Sede A" });
    await pages.hub.locator('[name="introduce-other"]').selectOption({ label: other });
    await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
    await pages.hub.locator('[data-ui="introduction"]', { hasText: other }).waitFor();
  }
  for (const site of ["b", "c"]) {
    const name = `Sede ${site.toUpperCase()}`;
    await peer("a", name).waitFor({ timeout: 60_000 });
    await peer("a", name).locator('[name="outgoing"]').check();
    await peer("a", name).getByRole("button", { name: "Aceptar" }).click();
    await peer(site, "Sede A").waitFor({ timeout: 60_000 });
    await peer(site, "Sede A").locator('[name="incoming"]').check();
    await peer(site, "Sede A").getByRole("button", { name: "Aceptar" }).click();
    await until(
      async () => (await query(site, `select incoming from federation_peer`))[0]?.incoming,
      `${site} accepts`,
    );
    await query(site, `update federation_peer set approval = false`);
  }
  await query("a", `insert into app_role (id, name) values ('goes', 'Viaja')`);
  await query(
    "a",
    `insert into app_role_permission (role_id, permission_key) values
       ('goes', 'notes.read'), ('goes', 'federation.travel')`,
  );
  ana = await account("a", "Ana Ruiz", "goes");
  for (const site of ["b", "c"]) {
    owners[site] = await account(site, "Beatriz Soler", "miembro");
    await query(
      site,
      `insert into app_role_permission (role_id, permission_key) values ('miembro', 'federation.share')
       on conflict do nothing`,
    );
    await folder(site, "obra", "Obra", null);
    for (const level of LEVELS) {
      await folder(site, level, `Carpeta ${level}`, "obra");
      await query(
        site,
        `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, $3)`,
        [owners[site].id, level, level],
      );
      await doc(site, `note-${level}`, `Nota ${level}`, level, `Aquí hay ${WORD} de ${level}.`);
    }
    // Better matches than what is shared, and not shared: they hide nothing.
    for (let index = 0; index < 60; index += 1)
      await doc(site, `own-${index}`, `${WORD} ${index}`, null, `${WORD} ${WORD} ${WORD}`);
    await query(
      site,
      `insert into vault_state (user_id, revision) values ($1, 2)
       on conflict (user_id) do update set revision = vault_state.revision + 1`,
      [owners[site].id],
    );
  }
});

async function signIn(where) {
  await where.getByLabel("Usuario", { exact: true }).fill(ana.email.split("@")[0]);
  await where.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await where.getByRole("button", { name: "Entrar", exact: true }).click();
}
const box = () => page.locator('[data-ui="dialog"]').filter({ has: page.locator("[cmdk-input]") });
const tabs = () => box().getByRole("tab");
const part = (name) => box().locator(`[data-place="${name}"]`);
async function openSearch() {
  if (await box().count()) await page.keyboard.press("Escape");
  await box().waitFor({ state: "detached" });
  await page.keyboard.press("Control+k");
  await box().waitFor();
}

test("before going anywhere there is nothing new in the search box", async () => {
  page = await visitor();
  context0 = page.context();
  await page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
  await page.goto(`${URLS.a}/login`);
  await signIn(page);
  await page.locator('[data-ui="start"]').waitFor();
  await openSearch();
  await page.waitForTimeout(1500);
  assert.equal(await tabs().count(), 0);
  await page.keyboard.press("Escape");
});

test("whoever was at B and at C has a tab for each one", async () => {
  for (const site of ["b", "c"]) {
    const there = await context0.newPage();
    there.setDefaultTimeout(20_000);
    await there.goto(`${URLS[site]}/login`);
    await there.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede A" }).click();
    await there.getByRole("button", { name: "Continuar" }).click();
    await until(
      async () => (await query(site, `select user_id from federation_guest`))[0]?.user_id,
      `Ana at ${site}`,
    );
    await there.waitForURL(`${URLS[site]}/`);
    await there.close();
    const [{ user_id: guest }] = await query(site, `select user_id from federation_guest`);
    await query(
      site,
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       values ('s-obra', $1, 'portfolio', 'obra', 'Obra', 'shared', 'read')`,
      [owners[site].id],
    );
    await query(
      site,
      `insert into share_grant (share_id, user_id, granted_at) values ('s-obra', $1, 1)`,
      [guest],
    );
    await query(site, `update vault_state set revision = revision + 1`);
    await indexed(site, 64);
  }
  await openSearch();
  await tabs().first().waitFor();
  assert.deepEqual(
    (await tabs().allTextContents()).map((name) => name.trim()),
    old ? ["Esta instancia", "Sede B"] : ["Esta instancia", "Sede B", "Sede C", "Todas"],
  );
});

test("nothing leaves until it is asked, and then only what they may read comes", async () => {
  context0.on("request", (request) => {
    if (/\/\/[bc]\.localhost/.test(request.url())) sent.push(request.url());
  });
  await page.keyboard.type(WORD);
  await box().getByRole("tab", { name: "Sede B" }).click();
  await box().getByText("Lo que busques aquí lo recibe «Sede B».").waitFor();
  await page.waitForTimeout(1500);
  assert.deepEqual(sent, []);
  await shot(page, "before");
  await box().getByRole("button", { name: "Buscar en «Sede B»" }).click();
  await part("Sede B").and(box().locator('[data-state="done"]')).waitFor({ timeout: 30_000 });
  const found = await part("Sede B").locator("[cmdk-item]").allTextContents();
  await shot(page, "found");
  assert.equal(found.length, 2, JSON.stringify(found));
  assert.ok(found.some((text) => text.includes("Nota public") && text.includes(WORD)));
  assert.ok(found.some((text) => text.includes("Nota internal")));
  // The words go in the body, never in an address.
  assert.ok(
    sent.every((url) => url === `${URLS.b}/api/federation/search`),
    sent.join(),
  );
  // With the keyboard, Enter on a tab changes to it and asks nothing.
  const before = sent.length;
  await box().getByRole("tab", { name: "Esta instancia" }).press("Enter");
  assert.equal(await part("Sede B").count(), 0);
  await box().getByRole("tab", { name: "Sede B" }).press("Enter");
  assert.equal(await part("Sede B").locator("[cmdk-item]").count(), 2, "what was found is kept");
  assert.equal(sent.length, before);
  await box().locator("input").focus();
  // Other words are asked again.
  await page.keyboard.type("x");
  await box().getByRole("button", { name: "Buscar en «Sede B»" }).waitFor();
  assert.equal(await part("Sede B").count(), 0);
  await page.keyboard.press("Enter");
  await part("Sede B").getByText("Sin resultados entre lo que puedes leer allí.").waitFor();
  await page.keyboard.press("Backspace");
});

test("a result opens that document, also without a session at B", async () => {
  // The session of B, away.
  const there = await context0.newPage();
  await there.goto(`${URLS.b}/login`);
  await there.evaluate(() => localStorage.clear());
  await there.close();
  await context0.clearCookies({ domain: "b.localhost" });
  for (const _ of ["without a session", "with it"]) {
    await openSearch();
    await page.keyboard.type(WORD);
    await box().getByRole("tab", { name: "Sede B" }).click();
    await page.keyboard.press("Enter");
    const item = part("Sede B").locator("[cmdk-item]", { hasText: "Nota internal" });
    await item.waitFor({ timeout: 30_000 });
    const [opened] = await Promise.all([context0.waitForEvent("page"), item.click()]);
    await opened.waitForURL(`${URLS.b}/shared/s-obra?doc=note-internal`, { timeout: 30_000 });
    await opened.getByText(`${WORD} de internal`).first().waitFor({ timeout: 20_000 });
    await shot(opened, "opened");
    await opened.close();
  }
});

test("in all of them, each one in its part, and one that fails does not hold the rest", async (context) => {
  if (old) return context.skip("C does not answer searches");
  const search = async (state) => {
    await openSearch();
    await page.keyboard.type(WORD);
    await box().getByRole("tab", { name: "Todas" }).click();
    await box().getByText("Lo que busques aquí lo recibe «Sede B», «Sede C».").waitFor();
    await box().getByText("Nada en esta instancia.").waitFor();
    await page.keyboard.press("Enter");
    await part("Sede B").and(box().locator('[data-state="done"]')).waitFor({ timeout: 30_000 });
    await part("Sede C")
      .and(box().locator(`[data-state="${state}"]`))
      .waitFor({ timeout: 30_000 });
    assert.equal(await part("Sede B").locator("[cmdk-item]").count(), 2);
  };
  await search("done");
  assert.equal(await part("Sede C").locator("[cmdk-item]").count(), 2);
  await shot(page, "all");
  compose("stop", "c-grafeno");
  await search("unavailable");
  await shot(page, "unavailable");
  // Without the Hub it goes on.
  compose("stop", "c-app", "hub-app");
  await search("unreached");
  await shot(page, "unreached");
  compose("start", "c-grafeno", "c-app", "hub-app");
});

test("an instance that answers badly does the page no harm", async () => {
  const answers = [
    ["strange", { status: 200, contentType: "text/html", body: "<img src=x onerror=alert(1)>" }],
    [
      "strange",
      { status: 200, body: JSON.stringify({ hits: [], partial: false, pad: "x".repeat(70_000) }) },
    ],
    [
      "strange",
      { status: 200, body: JSON.stringify({ hits: [{ title: "<b>" }], partial: false }) },
    ],
    ["late", null],
  ];
  for (const [state, answer] of answers) {
    await context0.route(`${URLS.b}/api/federation/search`, (route) =>
      answer
        ? route.fulfill({
            ...answer,
            headers: {
              "access-control-allow-origin": URLS.a,
              "access-control-allow-headers": "authorization, content-type",
            },
          })
        : undefined,
    );
    await openSearch();
    await page.keyboard.type(WORD);
    await box().getByRole("tab", { name: "Sede B" }).click();
    await page.keyboard.press("Enter");
    await part("Sede B")
      .and(box().locator(`[data-state="${state}"]`))
      .waitFor({ timeout: 15_000 });
    await context0.unroute(`${URLS.b}/api/federation/search`);
  }
});

test("what is closed or taken back at B is no longer found, with a pass of before", async () => {
  const count = async (n) => {
    await openSearch();
    await page.keyboard.type(WORD);
    await box().getByRole("tab", { name: "Sede B" }).click();
    await page.keyboard.press("Enter");
    await part("Sede B").and(box().locator('[data-state="done"]')).waitFor({ timeout: 30_000 });
    assert.equal(await part("Sede B").locator("[cmdk-item]").count(), n);
  };
  const passes = async () =>
    (await query("a", `select 1 from federation_event where operation = 'search.pass'`)).length;
  await count(2);
  const before = await passes();
  await query(
    "b",
    `update folder_class set level = 'restricted' where owner_id = $1 and portfolio_id = 'public'`,
    [owners.b.id],
  );
  await count(1);
  await query("b", `delete from share_grant`);
  await count(0);
  assert.equal(await passes(), before);
});

test("the page itself still talks only to its server", async () => {
  const tried = await page.evaluate(
    (url) =>
      fetch(url, { method: "POST" }).then(
        () => "went",
        () => "refused",
      ),
    `${URLS.b}/api/federation/search`,
  );
  assert.equal(tried, "refused");
  const worker = (to) => fetch(`http://127.0.0.1:28081/api/federation/search-worker?to=${to}`);
  const good = await worker(ids.b);
  assert.equal(
    good.headers.get("content-security-policy"),
    `default-src 'none'; connect-src ${URLS.b}`,
  );
  assert.equal((await worker(crypto.randomUUID())).status, 404);
  // Another site is not let read anything, nor asks before.
  const evil = await fetch(`http://127.0.0.1:28082/api/federation/search`, {
    method: "OPTIONS",
    headers: { origin: "https://evil.test" },
  });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
});

test("the words are in no database or log, but that of whoever has the documents", async () => {
  for (const [site, services] of [
    ["hub", ["hub-app", "hub-gateway", "hub-tls"]],
    ["a", ["a-app"]],
  ]) {
    const dump = docker("exec", `${project}-${site}-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_"));
    assert.ok(!dump.includes(WORD), `the database of ${site}`);
    assert.ok(!compose("logs", ...services).includes(WORD), `the logs of ${site}`);
  }
  assert.ok(!compose("logs", ...hosts.map((site) => `${site}-app`)).includes(WORD), "logs");
  const events = JSON.stringify(await query("b", `select * from federation_event`));
  assert.ok(events.includes("search.answer"));
  assert.ok(!events.includes(WORD));
});

test("on a phone it fits", async () => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openSearch();
  await page.keyboard.type(WORD);
  await box().getByRole("tab", { name: "Sede B" }).click();
  await page.keyboard.press("Enter");
  await part("Sede B").and(box().locator('[data-state="done"]')).waitFor({ timeout: 30_000 });
  await shot(page, "390");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
});
