/**
 * Beatriz, of B, calls Ana, of A, who has only the page of A open: it rings there, and she answers
 * at B, with picture and sound. Carla, of C, comes with the link. Through a browser with an invented
 * camera, and with the real server of the calls (docs/FEDERATION-TOGETHER-DESIGN.md, 11.4):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,sharing.yml,calls.yml \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome node --experimental-strip-types --test tests/federation/calls.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of Phase 11.1, C hears of messages and not of calls.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  "people.yml,sharing.yml,calls.yml",
  "run it with FEDERATION_FILES=people.yml,sharing.yml,calls.yml",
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
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
let ana;
let beatriz;
let carla;
let anaPage;
let beatrizPage;
let carlaPage;
let guestPage;
let call;

async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({ path: join(process.env.FEDERATION_SHOTS, `calls-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);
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
  await page.getByLabel("Usuario", { exact: true }).fill(who.email.split("@")[0]);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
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
const guestAt = async (site) =>
  (await query("b", `select user_id from federation_guest where instance_id = $1`, [ids[site]]))[0]
    ?.user_id;
/** A direct conversation, as it would be after an invitation (talk.e2e.mjs). */
async function conversation(guest) {
  const id = randomUUID();
  const both = [beatriz.id, guest].sort();
  await query(
    "b",
    `insert into chat_conversation (id, kind, direct_key, last_at, created_at)
     values ($1, 'direct', $2, $3, $3)`,
    [id, both.join("\n"), Date.now()],
  );
  for (const who of both)
    await query(
      "b",
      `insert into chat_member (conversation_id, user_id, role, read_seq, joined_at)
       values ($1, $2, 'member', 0, $3)`,
      [id, who, Date.now()],
    );
  return id;
}
const room = (page) => page.locator('[data-ui="call-room"]');
const tool = (page, name) =>
  page.getByRole("toolbar", { name: "Controles de la videollamada" }).getByRole("button", { name });
const tile = (page, id) => page.locator(`[data-ui="call-tile"][data-person="${id}"]`);
/** The picture moves: its time goes on and it has a size. */
const moves = (page, id) =>
  until(
    () =>
      tile(page, id)
        .locator("video")
        .evaluate((video) => video.videoWidth > 0 && video.currentTime > 0.3)
        .catch(() => false),
    "a picture",
    20_000,
  );
const sounds = (page) =>
  until(
    () =>
      page.evaluate(() =>
        [...document.querySelectorAll("body > div[hidden] audio")].some(
          (audio) => !audio.paused && audio.currentTime > 0,
        ),
      ),
    "sound",
    20_000,
  );
/** Beatriz calls, and the number of the call. */
async function callFrom(talk) {
  await beatrizPage.goto(`${URLS.b}/chat?conversation=${talk}`);
  await beatrizPage.locator('[data-ui="call-start"]').click();
  await room(beatrizPage).waitFor();
  return (await query("b", `select id from call_room where ended_at is null`))[0].id;
}
async function hangUp(page) {
  await tool(page, "Colgar").click();
  await room(page).waitFor({ state: "detached" });
}
const ringing = (page) => page.locator('[data-ui="call-ringing-there"]');
/** As the recorder would write it: there is none on this bench. */
const record = (id) =>
  query(
    "b",
    `insert into call_recording (id, call_id, user_id, owner_id, title, storage_key, upload_id,
       secret_hash, state, started_at, beat_at)
     values ($1, $2, $3, $3, 'x', $1, 'x', 'x', 'going', $4, $4::bigint + 3600000)`,
    [randomUUID(), id, beatriz.id, Date.now()],
  );
const talks = {};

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
  for (const site of ["a", "c"]) {
    await query(site, `insert into app_role (id, name) values ('goes', 'Viaja')`);
    await may(site, "goes", "notes.read", "federation.travel");
    await may("b", `guest:${ids[site]}`, "calls.use", "chat.use");
  }
  await query("b", `insert into app_role (id, name) values ('calls', 'Llama')`);
  await may("b", "calls", "notes.read", "calls.use", "chat.use");
  ana = await account("a", "Ana Ruiz", "goes");
  carla = await account("c", "Carla Gil", "goes");
  beatriz = await account("b", "Beatriz Soler", "calls");
  for (const site of ["a", "c"])
    await until(
      async () =>
        (await query(site, `select news from federation_peer where instance_id = $1`, [ids.b]))[0]
          ?.news,
      `${site} knows that B says what is new`,
      60_000,
    );
});

test("a call rings at home at once, and is declined from there", async () => {
  for (const [site, who] of [
    ["a", ana],
    ["c", carla],
  ]) {
    const page = await someone(site, who);
    const there = await page.context().newPage();
    there.setDefaultTimeout(20_000);
    await there.goto(`${URLS.b}/login`);
    const name = `Sede ${site.toUpperCase()}`;
    await there.locator('[data-ui="guest-homes"]').getByRole("button", { name }).click();
    await there.getByRole("button", { name: "Continuar" }).click();
    await there.waitForURL(`${URLS.b}/`, { timeout: 40_000 });
    await there.close();
    talks[site] = await conversation(await guestAt(site));
    await query(site, `insert into federation_listen (user_id, instance_id) values ($1, $2)`, [
      who.id,
      ids.b,
    ]);
    const heard = page.waitForResponse(`${URLS.b}/api/federation/news`);
    await page.goto(`${URLS[site]}/`);
    assert.equal((await heard).status(), 200);
    if (site === "a") anaPage = page;
    else carlaPage = page;
  }
  beatrizPage = await someone("b", beatriz);
  await callFrom(talks.a);
  const [{ state_at: at }] = await query(
    "b",
    `select state_at from call_person where state = 'invited'`,
  );
  await ringing(anaPage).getByText("Beatriz Soler · Sede B te llama").waitFor();
  const took = Date.now() - Number(at);
  console.log("rang after (ms):", took);
  assert.ok(took < 4000, `${took}`);
  await shot(anaPage, "ringing");
  await anaPage.setViewportSize({ width: 375, height: 760 });
  await shot(anaPage, "ringing-375");
  assert.ok(
    await anaPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  );
  await anaPage.setViewportSize({ width: 1280, height: 900 });
  await ringing(anaPage).getByRole("button", { name: "Rechazar" }).click();
  await ringing(anaPage).waitFor({ state: "detached" });
  await beatrizPage.getByText("Ana Ruiz · Sede A no puede unirse").waitFor();
  assert.equal(
    (await query("b", `select state from call_person where state <> 'in'`))[0].state,
    "declined",
  );
  await hangUp(beatrizPage);
});

test("what is no longer going on stops ringing", async () => {
  await callFrom(talks.a);
  await ringing(anaPage).waitFor();
  await hangUp(beatrizPage);
  await ringing(anaPage).waitFor({ state: "detached", timeout: 5000 });
});

test("answered, it ends in the call, with picture and sound at both sides", async () => {
  call = await callFrom(talks.a);
  await ringing(anaPage).waitFor();
  [guestPage] = await Promise.all([
    anaPage.context().waitForEvent("page"),
    ringing(anaPage).getByRole("button", { name: "Contestar en Sede B" }).click(),
  ]);
  guestPage.setDefaultTimeout(20_000);
  await protects(guestPage);
  const before = guestPage.locator('[data-ui="call-before"]');
  await before.waitFor({ timeout: 40_000 });
  // The test of the network has its time to say that it does not reach.
  await guestPage.waitForTimeout(5000);
  assert.equal(await before.locator('[data-ui="call-far"]').count(), 0);
  assert.equal(await before.locator('[data-ui="call-recorded-note"]').count(), 0);
  // It does not ring again where they came to answer.
  assert.equal(await guestPage.locator('[data-ui="call-ringing"]').count(), 0);
  await shot(guestPage, "before");
  await guestPage.getByRole("button", { name: "Entrar ahora" }).click();
  await room(guestPage).waitFor();
  const guest = await guestAt("a");
  await Promise.all([
    moves(guestPage, beatriz.id),
    moves(beatrizPage, guest),
    sounds(guestPage),
    sounds(beatrizPage),
  ]);
  await shot(guestPage, "in");
  assert.equal(await ringing(anaPage).count(), 0);
  assert.equal(await tool(guestPage, "Grabar").count(), 0);
});

test("with the link, somebody of C waits at the door, and is told that it is being recorded", async () => {
  const link = await carlaPage.context().newPage();
  await link.context().clearCookies({ domain: "b.localhost" });
  link.setDefaultTimeout(20_000);
  await protects(link);
  await link.goto(`${URLS.b}/calls?call=${call}`);
  await link.evaluate(() => localStorage.clear());
  await link.goto(`${URLS.b}/calls?call=${call}`);
  await link.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede C" }).click();
  await link.locator('[data-ui="call-before"]').waitFor({ timeout: 40_000 });
  assert.equal(await link.locator('[data-ui="call-recorded-note"]').count(), 0);
  await link.getByRole("button", { name: "Entrar ahora" }).click();
  await link.locator('[data-ui="call-door"]').waitFor();
  // It starts while they wait: they say yes to that before they are heard.
  await record(call);
  await beatrizPage.getByRole("button", { name: "1 persona quiere entrar" }).click();
  await beatrizPage
    .getByRole("button", { name: "Dejar entrar a Carla Gil · Sede C", exact: true })
    .click();
  const told = link.locator('[data-ui="call-recorded"]');
  await told.getByText("La grabación se queda en esta instancia, no en la tuya.").waitFor();
  await shot(link, "recorded");
  assert.equal(
    (
      await query("b", `select state from call_person where call_id = $1 and user_id = $2`, [
        call,
        await guestAt("c"),
      ])
    )[0].state,
    "out",
  );
  await told.getByRole("button", { name: "Entrar ahora" }).click();
  await room(link).waitFor();
  await moves(link, beatriz.id);
  // Whoever comes later sees it before entering.
  const late = await link.context().newPage();
  await late.goto(`${URLS.b}/calls?call=${call}`);
  await late.locator('[data-ui="call-before"] [data-ui="call-recorded-note"]').waitFor();
  await shot(late, "before-recorded");
  await late.setViewportSize({ width: 375, height: 760 });
  await shot(late, "before-recorded-375");
  await late.close();
  await link.close();
});

test("closed by B in the middle, they are out", async () => {
  const row = pages.b.locator('[data-guest="Ana Ruiz · Sede A"]');
  await pages.b.reload();
  await pages.b.getByRole("button", { name: "Federación" }).first().click();
  const started = Date.now();
  await row.getByRole("button", { name: "Cerrar", exact: true }).click();
  await tile(beatrizPage, await guestAt("a")).waitFor({ state: "detached", timeout: 30_000 });
  await room(guestPage).waitFor({ state: "detached", timeout: 30_000 });
  console.log("out after (ms):", Date.now() - started);
  await shot(guestPage, "closed");
  await hangUp(beatrizPage);
});

test("C hears of its messages; of its calls, unless it is of before", async () => {
  await callFrom(talks.c);
  if (old) {
    await carlaPage.waitForTimeout(5000);
    assert.equal(await ringing(carlaPage).count(), 0);
  } else await ringing(carlaPage).waitFor();
  await hangUp(beatrizPage);
  await carlaPage.waitForResponse(`${URLS.b}/api/federation/news`, { timeout: 60_000 });
});

test("with the media ports out of reach it is said before entering", async () => {
  compose("stop", "b-livekit");
  compose("up", "-d", "--wait", "--no-build", "--no-deps", "b-livekit-shut");
  const far = await carlaPage.context().newPage();
  await far.goto(`${URLS.b}/calls?call=${randomUUID()}`);
  await far
    .locator('[data-ui="call-far"]')
    .getByText("Tu red no llega al vídeo de esta instancia")
    .waitFor({ timeout: 45_000 });
  await shot(far, "far");
});

test("nothing of the calls in the Hub nor at the homes", async () => {
  for (const site of ["hub", "a", "c"]) {
    const dump = docker("exec", `${project}-${site}-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_"));
    assert.ok(!dump.includes("Beatriz Soler"), site);
    assert.ok(!dump.includes(call), site);
  }
  for (const service of ["hub-app", "a-app", "c-app", "b-app"])
    assert.ok(!compose("logs", service).includes(call), service);
});
