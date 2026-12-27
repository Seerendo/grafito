/**
 * Beatriz, of B, shares a calendar with Ana, of A, who has never been there, and Ana sees it next
 * to her own, in another time zone, through a browser (docs/FEDERATION-TOGETHER-DESIGN.md, 11.3):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,sharing.yml \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome node --experimental-strip-types --test tests/federation/calendars.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of before Phase 11.3, C is an instance that neither
 * shows its calendars nor takes those that are shared.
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
  "people.yml,sharing.yml",
  "run it with FEDERATION_FILES=people.yml,sharing.yml",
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
const DOOR = `${URLS.b}/api/federation/calendar`;
/** Of what is written at B: neither A nor the Hub may have the first, nor A's browser the second. */
const MARK = `marca${randomBytes(6).toString("hex")}`;
const INSIDE = `dentro${randomBytes(6).toString("hex")}`;
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
let ana;
let beatriz;
let anaPage;
let beatrizPage;
/** What Ana's browser asked of B from the page of A, and what it was answered. */
const asked = [];
const answers = [];

async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({ path: join(process.env.FEDERATION_SHOTS, `calendars-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function someone(site, who, timezoneId) {
  const page = await visitor({ timezoneId });
  contexts.push(page.context());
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
const WEEK = "view=week&date=2027-01-11";
async function calendarOf(page, site, search = WEEK) {
  await page.goto(`${URLS[site]}/calendar?${search}`);
  await page.locator('[data-ui="calendar"]').waitFor();
  await page.locator('[data-ui="calendar-list"] [data-calendar]').first().waitFor();
}
const event = (page, title) => page.locator(`[data-ui="calendar"] [data-event="${title}"]`);
const form = (page) => page.locator('[data-ui="calendar-form"]');
async function write(page, { title, date, last, from, to, repeat, allDay, text }) {
  await page.getByRole("button", { name: "Nuevo", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Evento" }).click();
  const f = form(page);
  await f.getByLabel("Asunto").fill(title);
  if (allDay) await f.getByLabel("Todo el día").check();
  await f.getByLabel("Empieza").fill(date);
  if (from) await f.getByLabel("Hora de inicio").fill(from);
  if (to) await f.getByLabel("Hora de fin").fill(to);
  if (last) await f.getByLabel("Termina").fill(last);
  if (repeat) await f.getByLabel("Repetir").selectOption({ label: repeat });
  if (text) await f.getByLabel("Descripción").fill(text);
  await f.getByRole("button", { name: "Guardar" }).click();
  await f.waitFor({ state: "detached" });
  await event(page, title).first().waitFor();
}
async function shareDialog() {
  await calendarOf(beatrizPage, "b");
  await beatrizPage.getByRole("button", { name: "Opciones de Personal" }).click();
  await beatrizPage.getByRole("menuitem", { name: "Compartir" }).click();
  await beatrizPage.locator('[data-ui="calendar-share"]').waitFor();
}
const outside = () => beatrizPage.locator('[data-ui="invite-outside"]');
const there = () => anaPage.locator('[data-ui="outside-calendars"] [data-place="Sede B"]');
/** Hers, and not the one of the same name that Ana has at B. */
const hers = () => there().locator("[data-outside-calendar]", { hasText: "Beatriz Soler" });
const comeBack = () => anaPage.evaluate(() => window.dispatchEvent(new Event("focus")));
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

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
  await may("a", "goes", "notes.read", "federation.travel", "calendar.use");
  await may("b", `guest:${ids.a}`, "calendar.use");
  await query("b", `insert into app_role (id, name) values ('plans', 'Agenda')`);
  await may("b", "plans", "notes.read", "calendar.use");
  ana = await account("a", "Ana Ruiz", "goes");
  await query("a", `update app_user_role set login_name = 'ana.ruiz' where user_id = $1`, [ana.id]);
  beatriz = await account("b", "Beatriz Soler", "plans");
  await until(
    async () =>
      (await query("b", `select calendars from federation_peer where instance_id = $1`, [ids.a]))[0]
        ?.calendars &&
      (await query("a", `select calendars from federation_peer where instance_id = $1`, [ids.b]))[0]
        ?.calendars,
    "each one knows that the other shows its calendars",
    60_000,
  );
});

test("sharing outside asks for its permission, and says what goes out", async () => {
  beatrizPage = await someone("b", beatriz, "America/Lima");
  await calendarOf(beatrizPage, "b");
  await write(beatrizPage, {
    title: `Guardia ${MARK}`,
    date: "2027-01-11",
    from: "20:00",
    to: "21:00",
    text: INSIDE,
  });
  await write(beatrizPage, {
    title: `Festivo ${MARK}`,
    date: "2027-01-13",
    allDay: true,
  });
  await write(beatrizPage, {
    title: `Reunión ${MARK}`,
    date: "2027-01-12",
    from: "09:00",
    to: "10:00",
    repeat: "Cada día",
  });
  await shareDialog();
  await beatrizPage.waitForTimeout(1500);
  assert.equal(await outside().count(), 0);
  await may("b", "plans", "federation.share");
  await until(
    async () => {
      await shareDialog();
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
  else await outside().getByText("Las personas de Sede C no pueden usar el calendario").waitFor();
  for (const login of ["nadie-de-alli", "ana.ruiz"]) {
    await outside().locator('[name="invite-login"]').fill(login);
    await outside().getByRole("button", { name: "Invitar", exact: true }).click();
    await outside().locator('[data-invitation="sent"]', { hasText: login }).waitFor();
  }
  await outside().scrollIntoViewIfNeeded();
  await shot(beatrizPage, "share");
  await beatrizPage.setViewportSize({ width: 375, height: 760 });
  // The panel, with its dialog, closes on a window that gets narrow.
  await beatrizPage.getByRole("button", { name: "Calendarios", exact: true }).click();
  await beatrizPage.getByRole("button", { name: "Opciones de Personal" }).click();
  await beatrizPage.getByRole("menuitem", { name: "Compartir" }).click();
  await outside().locator('[data-invitation="sent"]').first().scrollIntoViewIfNeeded();
  await shot(beatrizPage, "share-375");
  assert.ok(await fits(beatrizPage));
  await beatrizPage.setViewportSize({ width: 1280, height: 900 });
});

test("A tells that person, and it is there when they come", async () => {
  anaPage = await someone("a", ana, "Europe/Madrid");
  await anaPage.locator('[data-ui="bell"] [data-ui="count"]').waitFor({ timeout: 60_000 });
  await anaPage.locator('[data-ui="bell"]').click();
  const notice = anaPage
    .locator('[data-ui="notices"]')
    .getByText("Beatriz Soler · Sede B compartió contigo el calendario «Personal»");
  await notice.waitFor();
  await shot(anaPage, "notice");
  const [guest] = await Promise.all([anaPage.context().waitForEvent("page"), notice.click()]);
  guest.setDefaultTimeout(20_000);
  await guest.getByRole("button", { name: "Continuar" }).click();
  await guest.locator('[data-ui="calendar-list"]').getByText("Beatriz Soler").waitFor({
    timeout: 40_000,
  });
  await guest.close();
  await beatrizPage
    .locator('[data-ui="fresh-notices"]')
    .getByText("Ana Ruiz · Sede A ya puede abrir «Personal»")
    .waitFor();
  await shareDialog();
  await beatrizPage.locator('[data-share="Ana Ruiz · Sede A"]').waitFor();
  await beatrizPage.locator('[data-ui="calendar-goes-out"]').waitFor();
  await shot(beatrizPage, "shared");
  await anaPage.goto(`${URLS.a}/shared`);
  await anaPage
    .locator('[data-instance="Sede B"]')
    .getByRole("link", { name: /Personal/ })
    .waitFor();
  await shot(anaPage, "list");
});

test("until it is chosen nothing is asked of B; then its days are next to one's own", async () => {
  anaPage.context().on("request", (request) => {
    if (request.url().startsWith(URLS.b) && request.method() === "POST") asked.push(request.url());
  });
  anaPage.context().on("response", async (response) => {
    if (response.url() === DOOR && response.request().method() === "POST")
      answers.push(await response.text().catch(() => ""));
  });
  await calendarOf(anaPage, "a");
  await write(anaPage, { title: "Lo mío", date: "2027-01-14", from: "12:00", to: "13:00" });
  await there().waitFor();
  await anaPage.waitForTimeout(2000);
  assert.deepEqual(asked, []);
  await shot(anaPage, "off");
  await there().getByRole("checkbox").first().check();
  await event(anaPage, `Festivo ${MARK}`).first().waitFor();
  await event(anaPage, "Lo mío").waitFor();
  assert.ok(asked.length && asked.every((url) => url === DOOR));
  assert.ok(answers.length && answers.every((text) => !text.includes(INSIDE)));
  await shot(anaPage, "week");
  // The same moment: eight in the evening in Lima is two in the morning of the next day in Madrid.
  await event(anaPage, `Guardia ${MARK}`).first().click();
  const card = anaPage.locator('[data-ui="outside-event"]');
  await card.getByText(/12 de enero de 2027 · 0?2:00/).waitFor();
  await shot(anaPage, "card");
  await anaPage.keyboard.press("Escape");
  // One of all day is of its day everywhere, and one that repeats is on all of them.
  await event(anaPage, `Festivo ${MARK}`).first().click();
  await card.getByText("miércoles, 13 de enero de 2027").waitFor();
  await anaPage.keyboard.press("Escape");
  assert.equal(await event(anaPage, `Reunión ${MARK}`).count(), 6);
});

test("the other views, a phone, and a year asked in parts", async () => {
  await calendarOf(anaPage, "a", "view=month&date=2027-01-11");
  await event(anaPage, `Festivo ${MARK}`).first().waitFor();
  await shot(anaPage, "month");
  const from = asked.length;
  await calendarOf(anaPage, "a", "view=year&date=2027-01-11");
  await event(anaPage, `Festivo ${MARK}`).first().waitFor({ timeout: 30_000 });
  await until(() => asked.length - from >= 6, "six questions");
  assert.ok(asked.length - from <= 8, `${asked.length - from}`);
  await anaPage.setViewportSize({ width: 375, height: 760 });
  await calendarOf(anaPage, "a").catch(() => undefined);
  await event(anaPage, `Festivo ${MARK}`).first().waitFor();
  await shot(anaPage, "week-375");
  assert.ok(await fits(anaPage));
  await anaPage.getByRole("button", { name: "Calendarios", exact: true }).click();
  await there().scrollIntoViewIfNeeded();
  await shot(anaPage, "side-375");
  assert.ok(await fits(anaPage));
  await anaPage.setViewportSize({ width: 1280, height: 900 });
});

test("it opens there on its day, and a copy of it does not follow it", async () => {
  await calendarOf(anaPage, "a");
  await event(anaPage, `Guardia ${MARK}`).first().click();
  const [guest] = await Promise.all([
    anaPage.context().waitForEvent("page"),
    anaPage.getByRole("button", { name: "Abrir en Sede B" }).click(),
  ]);
  guest.setDefaultTimeout(20_000);
  await event(guest, `Guardia ${MARK}`).first().waitFor({ timeout: 40_000 });
  await guest.close();
  await event(anaPage, `Festivo ${MARK}`).first().click();
  await anaPage.getByRole("button", { name: "Añadir a mi calendario" }).click();
  await form(anaPage).getByText("no seguirá los cambios de Sede B").waitFor();
  assert.equal(await form(anaPage).getByLabel("Empieza").inputValue(), "2027-01-13");
  assert.equal(await form(anaPage).getByLabel("Todo el día").isChecked(), true);
  await shot(anaPage, "copy");
  // With another name: the one of B may not be in A.
  await form(anaPage).getByLabel("Asunto").fill("Copia mía");
  await form(anaPage).getByRole("button", { name: "Guardar" }).click();
  await event(anaPage, "Copia mía").first().waitFor();
});

test("what changes at B is seen at A, and what is hidden stays so", async () => {
  await calendarOf(beatrizPage, "b");
  await event(beatrizPage, `Festivo ${MARK}`).first().click();
  await beatrizPage.getByRole("button", { name: "Editar", exact: true }).click();
  await form(beatrizPage).getByLabel("Asunto").fill(`Puente ${MARK}`);
  await form(beatrizPage).getByRole("button", { name: "Guardar" }).click();
  await event(beatrizPage, `Puente ${MARK}`).first().waitFor();
  await comeBack();
  await event(anaPage, `Puente ${MARK}`).first().waitFor();
  assert.equal(await event(anaPage, `Festivo ${MARK}`).count(), 0);

  const box = hers().getByRole("checkbox");
  await box.uncheck();
  await event(anaPage, `Puente ${MARK}`).first().waitFor({ state: "detached" });
  await until(
    async () =>
      (await query("a", `select 1 from calendar_pref where calendar_id like 'out:%'`)).length === 1,
    "it is kept",
  );
  await calendarOf(anaPage, "a");
  await hers().waitFor();
  assert.equal(await box.isChecked(), false);
  assert.equal(await event(anaPage, `Puente ${MARK}`).count(), 0);
  await box.check();
  await event(anaPage, `Puente ${MARK}`).first().waitFor();
});

test("with the Hub stopped it goes on; without B its group says so and the rest is seen", async () => {
  compose("stop", "hub-app");
  await calendarOf(anaPage, "a");
  await event(anaPage, `Puente ${MARK}`).first().waitFor();
  compose("stop", "b-app");
  await calendarOf(anaPage, "a");
  await there().getByRole("status").getByText("No se llega a Sede B").waitFor();
  await event(anaPage, "Lo mío").waitFor();
  assert.equal(await event(anaPage, `Puente ${MARK}`).count(), 0);
  await shot(anaPage, "without-b");
  compose("up", "-d", "--wait", "--no-build", "b-app", "hub-app");
  await comeBack();
  await event(anaPage, `Puente ${MARK}`).first().waitFor();
});

test("no longer shared it goes, and nothing of it was kept at A nor at the Hub", async () => {
  for (const site of ["hub", "a"]) {
    const dump = docker("exec", `${project}-${site}-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_"));
    assert.ok(!dump.includes(MARK), `the title, in the database of ${site}`);
    assert.ok(!dump.includes(INSIDE));
  }
  for (const service of ["hub-app", "a-app", "b-app"]) {
    const log = compose("logs", service);
    assert.ok(!log.includes(MARK) && !log.includes(INSIDE), service);
  }
  const count = async (site, operation) =>
    (await query(site, `select 1 from federation_event where operation = $1`, [operation])).length;
  assert.deepEqual(
    [
      await count("a", "calendar.pass"),
      await count("b", "calendar.answer"),
      await count("b", "calendar.take"),
    ],
    [1, 1, 1],
  );
  await shareDialog();
  await beatrizPage.getByRole("button", { name: "Quitar Ana Ruiz · Sede A" }).click();
  await beatrizPage.locator('[data-share="Ana Ruiz · Sede A"]').waitFor({ state: "detached" });
  await comeBack();
  await event(anaPage, `Puente ${MARK}`).first().waitFor({ state: "detached" });
  await until(
    async () =>
      (await query("a", `select 1 from federation_remote_reference where gone_at is null`))
        .length === 0,
    "its notice goes from A",
    90_000,
  );
});

test("one shared before stays without the permission, and is not made more; turned off, nothing is asked", async () => {
  const [{ user_id: guest }] = await query("b", `select user_id from federation_guest`);
  const [{ id }] = await query("b", `select id from calendar where owner_id = $1`, [beatriz.id]);
  await query(
    "b",
    `insert into calendar_user_grant (calendar_id, user_id, access, granted_at)
     values ($1, $2, 'read', 0)`,
    [id, guest],
  );
  await query(
    "b",
    `delete from app_role_permission where role_id = 'plans' and permission_key = 'federation.share'`,
  );
  await comeBack();
  await event(anaPage, `Puente ${MARK}`).first().waitFor();
  await until(
    async () => {
      await shareDialog();
      await beatrizPage.locator('[data-share="Ana Ruiz · Sede A"]').waitFor();
      await beatrizPage.waitForTimeout(1500);
      return (await outside().locator("form").count()) === 0;
    },
    "without the permission",
    90_000,
  );
  await beatrizPage.getByLabel("Permiso de Ana Ruiz · Sede A").selectOption("edit");
  await beatrizPage.getByText("Tu rol no permite compartir con personas").waitFor();
  assert.equal(
    (await query("b", `select access from calendar_user_grant where user_id = $1`, [guest]))[0]
      .access,
    "read",
  );
  await query(
    "b",
    `delete from app_role_permission where role_id = $1 and permission_key = 'calendar.use'`,
    [`guest:${ids.a}`],
  );
  await until(
    async () => {
      await comeBack();
      return there()
        .getByRole("status")
        .getByText("Sede B no te deja ver sus calendarios ahora.")
        .waitFor({ timeout: 4000 })
        .then(
          () => true,
          () => false,
        );
    },
    "B refuses",
    90_000,
  );
  assert.equal(await event(anaPage, `Puente ${MARK}`).count(), 0);
  await there().getByRole("checkbox").first().uncheck();
  await until(
    async () => (await query("a", `select 1 from federation_calendar_view`)).length === 0,
    "it is off",
  );
  const from = asked.length;
  await comeBack();
  await anaPage.waitForTimeout(3000);
  assert.equal(asked.length, from);
});
