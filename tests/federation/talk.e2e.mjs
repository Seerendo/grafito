/**
 * Somebody of B invites to talk somebody of A who has never been there, and A hears of what is
 * written at B with the page of B closed, through a browser (docs/FEDERATION-TOGETHER-DESIGN.md,
 * 11.1 and 11.2):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,sharing.yml,talk.yml \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome node --experimental-strip-types --test tests/federation/talk.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of before Phase 11, C is an instance that neither says
 * what is new nor takes invitations.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import { findInstanceKey } from "../../src/server/federation/instance-key.ts";
import { signStatement } from "../../src/server/federation/signing.ts";
import {
  account,
  certs,
  compose,
  docker,
  ids,
  joined,
  pages,
  PASSWORD,
  project,
  query,
  SITES,
  until,
  visitor,
} from "./bench.mjs";

assert.equal(
  process.env.FEDERATION_FILES,
  "people.yml,sharing.yml,talk.yml",
  "run it with FEDERATION_FILES=people.yml,sharing.yml,talk.yml",
);
const old = Boolean(process.env.FEDERATION_TEST_OLD_IMAGE);

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run(context);
    } catch (error) {
      const open = contexts.flatMap((one) => one.pages());
      for (const [index, page] of open.entries()) await shot(page, `failed-${index}`);
      throw error;
    }
    broken = false;
  });

const URLS = Object.fromEntries(
  ["a", "b", "c"].map((site, index) => [site, `http://${site}.localhost:${28081 + index}`]),
);
const NEWS = `${URLS.b}/api/federation/news`;
/** Of what is written. Only the two browsers may ever have it. */
const MARK = `marca${randomBytes(6).toString("hex")}`;
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
let ana;
let beatriz;
let anaPage;
let beatrizPage;
let guestPage;
let talk;
/** What Ana's browser asked of B from the page of A, and what it was answered. */
const asked = [];
const answers = [];

async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({ path: join(process.env.FEDERATION_SHOTS, `talk-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function signIn(page, login) {
  await page.getByLabel("Usuario", { exact: true }).fill(login);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}
const protects = (page) =>
  page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
async function someone(site, who) {
  const page = await visitor();
  contexts.push(page.context());
  await protects(page);
  await page.goto(`${URLS[site]}/login`);
  await signIn(page, who.email.split("@")[0]);
  await until(() => page.evaluate(() => !document.querySelector("form")), `${who.email} in`);
  return page;
}
const may = (site, role, ...keys) =>
  Promise.all(
    keys.map((key) =>
      query(
        site,
        `insert into app_role_permission (role_id, permission_key) values ($1, $2)
         on conflict do nothing`,
        [role, key],
      ),
    ),
  );
const messages = (page) => page.locator('[data-ui="chat-messages"]');
async function write(page, text) {
  await page.locator('[data-ui="chat-text"]').fill(text);
  await page.keyboard.press("Enter");
  await messages(page).getByText(text).first().waitFor();
  await until(
    async () => (await page.locator('[data-ui="chat-pending"]').count()) === 0,
    "it is sent",
  );
}
const dialog = () => beatrizPage.getByRole("dialog");
const outside = () => dialog().locator('[data-ui="invite-outside"]');
async function newTalk() {
  if (!(await beatrizPage.locator('[data-ui="chat"]').count()))
    await beatrizPage.goto(`${URLS.b}/chat`);
  await beatrizPage.getByRole("button", { name: "Nueva conversación" }).first().click();
  await dialog().waitFor();
}

test("three instances, A and C with B", async () => {
  for (const site of ["a", "b", "c"]) await joined(site, `Sede ${site.toUpperCase()}`);
  for (const site of ["a", "b", "c"]) await pages[site].locator('[name="people-on"]').click();
  const one = pages.hub.locator('[name="introduce-one"]');
  for (const from of ["Sede A", "Sede C"]) {
    await one.locator("option", { hasText: from }).waitFor({ state: "attached", timeout: 60_000 });
    await one.selectOption({ label: from });
    await pages.hub.locator('[name="introduce-other"]').selectOption({ label: "Sede B" });
    await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
    await pages.hub.locator('[data-ui="introduction"]', { hasText: from }).waitFor();
  }
  for (const [site, name] of [
    ["a", "Sede A"],
    ["c", "Sede C"],
  ]) {
    await peer(site, "Sede B").waitFor({ timeout: 60_000 });
    await peer("b", name).waitFor({ timeout: 60_000 });
    await peer(site, "Sede B").locator('[name="outgoing"]').check();
    await peer(site, "Sede B").getByRole("button", { name: "Aceptar" }).click();
    await peer("b", name).locator('[name="incoming"]').check();
    await peer("b", name).getByRole("button", { name: "Aceptar" }).click();
    await until(
      async () =>
        (
          await query("b", `select incoming from federation_peer where instance_id = $1`, [
            ids[site],
          ])
        )[0]?.incoming,
      `B accepts ${name}`,
    );
  }
  await query("b", `update federation_peer set approval = false`);
  await query("a", `insert into app_role (id, name) values ('goes', 'Viaja')`);
  await may("a", "goes", "notes.read", "federation.travel");
  await may("b", `guest:${ids.a}`, "chat.use", "calls.use");
  await query("b", `insert into app_role (id, name) values ('talks', 'Conversa')`);
  await may("b", "talks", "notes.read", "chat.use");
  ana = await account("a", "Ana Ruiz", "goes");
  await query("a", `update app_user_role set login_name = 'ana.ruiz' where user_id = $1`, [ana.id]);
  beatriz = await account("b", "Beatriz Soler", "talks");
  await until(
    async () =>
      (await query("b", `select news from federation_peer where instance_id = $1`, [ids.a]))[0]
        ?.news &&
      (await query("a", `select news from federation_peer where instance_id = $1`, [ids.b]))[0]
        ?.news,
    "each one knows that the other says what is new",
    60_000,
  );
});

test("inviting asks for its permission, and says nothing of whether the user exists", async () => {
  beatrizPage = await someone("b", beatriz);
  await newTalk();
  await beatrizPage.waitForTimeout(1500);
  assert.equal(await outside().count(), 0);
  await may("b", "talks", "federation.share");
  await until(
    async () => {
      await beatrizPage.goto(`${URLS.b}/chat`);
      await newTalk();
      return outside()
        .waitFor({ timeout: 4000 })
        .then(
          () => true,
          () => false,
        );
    },
    "the permission counts",
    70_000,
  );
  if (old) await outside().getByText("Sede C tiene que actualizar Grafito").waitFor();
  else {
    await outside().getByText("Las personas de Sede C no pueden usar el chat aquí.").waitFor();
  }
  for (const login of ["nadie-de-alli", "ana.ruiz"]) {
    await outside().locator('[name="invite-login"]').fill(login);
    await outside().getByRole("button", { name: "Invitar", exact: true }).click();
    await outside().locator('[data-invitation="sent"]', { hasText: login }).waitFor();
  }
  await outside().scrollIntoViewIfNeeded();
  await shot(beatrizPage, "invite");
  await beatrizPage.setViewportSize({ width: 375, height: 760 });
  await outside().scrollIntoViewIfNeeded();
  await shot(beatrizPage, "invite-375");
  assert.ok(
    await beatrizPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  );
  await beatrizPage.setViewportSize({ width: 1280, height: 900 });
  await beatrizPage.keyboard.press("Escape");
});

test("A tells that person, and the conversation is there when they come", async () => {
  anaPage = await someone("a", ana);
  await anaPage.locator('[data-ui="bell"] [data-ui="count"]').waitFor({ timeout: 60_000 });
  await anaPage.locator('[data-ui="bell"]').click();
  const notice = anaPage
    .locator('[data-ui="notices"]')
    .getByText("Beatriz Soler · Sede B te invita a conversar");
  await notice.waitFor();
  await shot(anaPage, "notice");
  // The notice goes there, and it is in the list too.
  [guestPage] = await Promise.all([anaPage.context().waitForEvent("page"), notice.click()]);
  await anaPage.goto(`${URLS.a}/shared`);
  await anaPage
    .locator('[data-instance="Sede B"]')
    .getByRole("link", { name: "Invitación a conversar" })
    .waitFor();
  await shot(anaPage, "list");
  guestPage.setDefaultTimeout(20_000);
  await protects(guestPage);
  await guestPage.getByRole("button", { name: "Continuar" }).click();
  await guestPage.locator('[data-ui="chat-kept-here"]').waitFor({ timeout: 40_000 });
  [talk] = await query(
    "b",
    `select conversation_id as id from federation_invitation
    where state = 'taken'`,
  );
  assert.ok(talk.id);
  await beatrizPage
    .locator('[data-ui="fresh-notices"]')
    .getByText("Ana Ruiz · Sede A aceptó tu invitación a conversar")
    .waitFor();
  await shot(beatrizPage, "joined");
});

test("both write, encrypted, and whoever comes makes no groups nor calls of their own", async () => {
  await beatrizPage.goto(`${URLS.b}/chat?conversation=${talk.id}`);
  await write(guestPage, `hola ${MARK}`);
  await messages(beatrizPage).getByText(`hola ${MARK}`).waitFor();
  await write(beatrizPage, `buenas ${MARK}`);
  await messages(guestPage).getByText(`buenas ${MARK}`).waitFor();
  await shot(guestPage, "talk");
  await until(
    async () =>
      (
        await query(
          "b",
          `select 1 from chat_member m where m.conversation_id = $1 and m.read_seq <
             (select max(seq) from chat_message c where c.conversation_id = m.conversation_id)`,
          [talk.id],
        )
      ).length === 0,
    "both have read it",
  );
  const rows = await query("b", `select epoch from chat_message where conversation_id = $1`, [
    talk.id,
  ]);
  assert.ok(rows.length >= 2 && rows.every((row) => row.epoch === 1), JSON.stringify(rows));
  await guestPage.getByRole("button", { name: "Nueva conversación" }).first().click();
  await guestPage.getByRole("dialog").getByRole("searchbox").waitFor();
  assert.equal(await guestPage.getByRole("button", { name: "Nuevo grupo" }).count(), 0);
  await guestPage.keyboard.press("Escape");
  await guestPage.goto(`${URLS.b}/calls`);
  await guestPage
    .getByRole("heading", { name: /Videollamadas/ })
    .first()
    .waitFor();
  await guestPage.getByText("Entrar con un enlace").waitFor();
  await guestPage.waitForTimeout(1500);
  await shot(guestPage, "calls");
  assert.equal(await guestPage.getByText("Las videollamadas no están").count(), 0);
  assert.equal(await guestPage.getByRole("button", { name: "Nueva videollamada" }).count(), 0);
  await guestPage.close();
});

const bell = () => anaPage.locator('[data-ui="bell"]');
const heard = () => anaPage.locator('[data-ui="heard"]');
const toast = () => anaPage.locator('[data-heard="Sede B"]');
const listen = async (on) => {
  await anaPage.goto(`${URLS.a}/account?section=profile`);
  const box = anaPage.locator('[data-travel="Sede B"]').getByRole("checkbox");
  await box.waitFor();
  assert.equal(await box.isChecked(), !on);
  await box.click();
  await until(
    async () => (await query("a", `select 1 from federation_listen`)).length === (on ? 1 : 0),
    "it is saved",
  );
};

test("until it is chosen nothing is asked of B; then what was unread is there", async () => {
  anaPage.context().on("request", (request) => {
    if (request.url().startsWith(URLS.b) && request.method() === "POST")
      asked.push({ url: request.url(), at: Date.now() });
  });
  anaPage.context().on("response", async (response) => {
    if (response.url() === NEWS && response.request().method() === "POST")
      answers.push(await response.text().catch(() => ""));
  });
  await write(beatrizPage, `antes ${MARK}`);
  await anaPage.reload();
  await anaPage.waitForTimeout(4000);
  assert.deepEqual(asked, []);
  await listen(true);
  await until(() => asked.length, "B is asked");
  await bell().click();
  await heard().getByText("Beatriz Soler · Sede B: 1 mensaje sin leer").waitFor();
  await anaPage.locator('[data-travel="Sede B"]').scrollIntoViewIfNeeded();
  await shot(anaPage, "heard");
  // What there was is counted, and is not told as if it had just come.
  assert.equal(await toast().count(), 0);
  await anaPage.keyboard.press("Escape");
});

test("a message is told at home at once, without its text, and they do not look connected", async () => {
  const delays = [];
  for (const n of [2, 3, 4]) {
    const started = Date.now();
    await beatrizPage.locator('[data-ui="chat-text"]').fill(`${n} ${MARK}`);
    await beatrizPage.keyboard.press("Enter");
    await toast().getByText(`Beatriz Soler · Sede B: ${n} mensajes sin leer`).waitFor();
    delays.push(Date.now() - started);
    if (n === 2) await shot(anaPage, "toast");
    await anaPage.waitForTimeout(3500);
  }
  console.log("told after (ms):", delays.join(", "));
  assert.ok(
    delays.every((ms) => ms < 3000),
    delays.join(),
  );
  assert.ok(answers.length && answers.every((text) => !text.includes(MARK)));
  assert.ok(asked.every((one) => one.url === NEWS));
  // Their visit of before counts for a little, and what they listen to does not.
  await beatrizPage
    .locator('[data-ui="chat-online"]')
    .waitFor({ state: "detached", timeout: 150_000 });
});

test("of two pages open at home only one asks, and both show it", async () => {
  const second = await anaPage.context().newPage();
  await second.goto(`${URLS.a}/`);
  await second.locator('[data-ui="bell"] [data-ui="count"]').waitFor();
  const from = asked.length;
  await second.waitForTimeout(8000);
  // One held question, answered once at most in that time.
  assert.ok(asked.length - from <= 1, `${asked.length - from}`);
  await second.locator('[data-ui="bell"]').click();
  await second.locator('[data-ui="heard"]').getByText("4 mensajes sin leer").waitFor();
  await second.close();
});

test("it opens that conversation, and what is read there goes from home", async () => {
  await bell().click();
  await shot(anaPage, "bell");
  await anaPage.setViewportSize({ width: 375, height: 760 });
  await shot(anaPage, "bell-375");
  assert.ok(
    await anaPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  );
  await anaPage.setViewportSize({ width: 1280, height: 900 });
  [guestPage] = await Promise.all([
    anaPage.context().waitForEvent("page"),
    heard().getByRole("button").first().click(),
  ]);
  guestPage.setDefaultTimeout(20_000);
  await messages(guestPage).getByText(`4 ${MARK}`).waitFor({ timeout: 40_000 });
  await bell().click();
  await heard().waitFor({ state: "detached", timeout: 15_000 });
  await anaPage.keyboard.press("Escape");
  await guestPage.close();
});

test("with the Hub stopped it goes on, and after B restarts too", async () => {
  compose("stop", "hub-app");
  await write(beatrizPage, `sin hub ${MARK}`);
  await toast().getByText("1 mensaje sin leer").waitFor();
  compose("restart", "b-app");
  compose("up", "-d", "--wait", "--no-build", "b-app", "hub-app");
  await beatrizPage.goto(`${URLS.b}/chat?conversation=${talk.id}`);
  await write(beatrizPage, `de vuelta ${MARK}`);
  await toast().getByText("2 mensajes sin leer").waitFor({ timeout: 90_000 });
});

test("with 200 questions held B answers its own as before", async (context) => {
  const secrets = join(certs, "a-secrets");
  docker("cp", `${project}-a-app-1:/app/.data/secrets`, secrets);
  const [{ key_id: keyId }] = await query("a", `select key_id from federation_self`);
  const key = findInstanceKey(keyId, secrets);
  rmSync(secrets, { recursive: true, force: true });
  assert.ok(key, "the key of A");
  const people = Array.from({ length: 70 }, (_, index) => ({
    id: randomUUID(),
    sub: randomUUID(),
    name: `Persona ${index} · Sede A`,
  }));
  for (const one of people) {
    await query(
      "b",
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, false, now(), now())`,
      [one.id, one.name, `${one.id}@guest.test`],
    );
    await query(
      "b",
      `insert into app_user_role (user_id, role_id, login_name, source)
       values ($1, $2, $1, 'federation')`,
      [one.id, `guest:${ids.a}`],
    );
    await query(
      "b",
      `insert into federation_guest (id, instance_id, sub, user_id, name, state)
       values ($1, $2, $3, $4, $5, 'admitted')`,
      [randomUUID(), ids.a, one.sub, one.id, one.name],
    );
    const iat = Math.floor(Date.now() / 1000);
    one.pass = await signStatement(
      key,
      "news",
      JSON.stringify({
        iss: ids.a,
        aud: ids.b,
        sub: one.sub,
        jti: randomUUID(),
        iat,
        exp: iat + 300,
        amr: ["pwd"],
      }),
    );
  }
  const base = `http://127.0.0.1:${SITES.b.port}`;
  const ask = (one, seen) =>
    fetch(`${base}/api/federation/news`, {
      method: "POST",
      headers: { origin: URLS.a, authorization: `Bearer ${one.pass}` },
      body: JSON.stringify({ seen }),
    });
  const own = async () => {
    const times = [];
    for (let index = 0; index < 30; index += 1) {
      const started = performance.now();
      assert.equal((await fetch(`${base}/login`)).status, 200);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    return { p50: times[14], p95: times[28] };
  };
  await own();
  const before = await own();
  const [{ mark }] = await Promise.all(people.map((one) => ask(one, "").then((r) => r.json())));
  const statuses = [];
  const held = people
    .flatMap((one) => [one, one, one])
    .map((one) =>
      ask(one, mark).then(async (answer) => {
        await answer.text();
        statuses.push(answer.status);
      }),
    );
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const refused = statuses.length;
  const during = await own();
  const started = Date.now();
  await write(beatrizPage, `con doscientas ${MARK}`);
  const wrote = Date.now() - started;
  await Promise.all(held);
  const round = (x) => Math.round(x);
  context.diagnostic(
    `login p50/p95 ${round(before.p50)}/${round(before.p95)} ms, with ${held.length - refused} held ` +
      `${round(during.p50)}/${round(during.p95)} ms; a message written in ${wrote} ms`,
  );
  // Ana's own is held as well: 200 in all, and the rest is told to come later.
  assert.ok(refused >= 10 && refused <= 11, `${refused}`);
  assert.equal(statuses.filter((status) => status === 200).length, held.length - refused);
  assert.ok(during.p95 < Math.max(250, before.p95 * 3), JSON.stringify({ before, during }));
  assert.ok(wrote < 3000);
});

test("nothing of it in the Hub nor at A, but whom they hear", async () => {
  for (const site of ["hub", "a", "b"]) {
    const dump = docker("exec", `${project}-${site}-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_"));
    assert.ok(!dump.includes(MARK), `the text, in the database of ${site}`);
    if (site === "hub") assert.ok(!dump.includes("Beatriz Soler"));
  }
  for (const service of ["hub-app", "a-app", "b-app"])
    assert.ok(!compose("logs", service).includes(MARK), service);
  const count = async (site, operation) =>
    (await query(site, `select 1 from federation_event where operation = $1`, [operation])).length;
  assert.equal(await count("a", "news.pass"), 1);
  // Ana, and those seventy.
  assert.equal(await count("b", "news.answer"), 71);
  assert.equal(await count("b", "invite.take"), 1);
});

test("without the chat for A nothing more is told; closed, B refuses; and it is turned off", async () => {
  await query(
    "b",
    `delete from app_role_permission where role_id = $1 and permission_key = 'chat.use'`,
    [`guest:${ids.a}`],
  );
  await bell().click();
  await heard().waitFor({ state: "detached", timeout: 90_000 });
  await anaPage.keyboard.press("Escape");
  await query(
    "b",
    `update federation_guest set state = 'closed' where user_id in
    (select user_id from chat_member where conversation_id = $1)`,
    [talk.id],
  );
  const [response] = await Promise.all([
    anaPage.context().waitForEvent("response", {
      predicate: (one) => one.url() === NEWS && one.request().method() === "POST",
      timeout: 60_000,
    }),
    anaPage.reload(),
  ]);
  assert.equal(response.status(), 403);
  await listen(false);
  await anaPage.waitForTimeout(1000);
  const from = asked.length;
  await anaPage.waitForTimeout(12_000);
  assert.equal(asked.length, from);
});
