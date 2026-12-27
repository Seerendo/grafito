/**
 * The Hub asks A for a version of Grafito; its administrator approves it with a day, everybody is
 * told, and it is done when a person puts the new one (docs/FEDERATION-UPDATES-DESIGN.md):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app a-backup
 *   FEDERATION_FILES=people.yml,updates.yml \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome node --experimental-strip-types --test tests/federation/updates.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of before Phase 12, C is an instance that does not know
 * this request.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import {
  account,
  compose,
  docker,
  ids,
  joined,
  link,
  pages,
  PASSWORD,
  query,
  saveDelegation,
  until,
  visitor,
} from "./bench.mjs";

assert.equal(
  process.env.FEDERATION_FILES,
  "people.yml,updates.yml",
  "run it with FEDERATION_FILES=people.yml,updates.yml",
);
const old = Boolean(process.env.FEDERATION_TEST_OLD_IMAGE);
const NEWER = "grafito-federation-test-newer";
const A = "http://a.localhost:28081";
const HOUR = 3_600_000;
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
after(() => docker("rmi", "-f", NEWER));

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run(context);
    } catch (error) {
      for (const site of ["hub", "a", "c"]) await shot(pages[site], `failed-${site}`);
      throw error;
    }
    broken = false;
  });
async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({
      path: join(process.env.FEDERATION_SHOTS, `updates-${name}.png`),
      fullPage: true,
    });
}
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/** What a field of day and hour takes, in the time of this computer, which is the browser's. */
const local = (at) => {
  const day = new Date(at);
  return new Date(at - day.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const again = async (site) => {
  await pages[site].reload();
  await pages[site].getByRole("button", { name: "Federación" }).first().click();
  await pages[site].locator(`[data-ui="federation-${site === "hub" ? "hub" : "node"}"]`).waitFor();
};
const onHub = (site) => pages.hub.locator(`[data-update-node="Sede ${site}"]`);
const plan = () => pages.a.locator('[data-ui="update-plan"]');
const strip = (page) => page.locator('[data-ui="stopping"]');
const hubPlan = async () =>
  (await query("hub", `select update_plan from federation_node where id = $1`, [ids.a]))[0]
    .update_plan;
const last = async () =>
  (
    await query("hub", `select state, node_id from federation_operation order by created_at desc`)
  )[0];
let ana;

test("A delegates being asked; an instance that does not is not chosen", async () => {
  for (const site of ["a", "c"]) await joined(site, `Sede ${site.toUpperCase()}`);
  const box = pages.a.locator('[name="federation.updates.request"]');
  await box.check();
  // It always asks: there is nothing to choose.
  assert.equal(
    await pages.a.locator("li", { has: box }).getByLabel("Pedir mi aprobación").isEnabled(),
    false,
  );
  await saveDelegation(pages.a);
  if (old) assert.equal(await pages.c.locator('[name="federation.updates.request"]').count(), 0);
  await until(
    async () =>
      (await query("hub", `select delegation from federation_node where id = $1`, [ids.a]))[0]
        .delegation.length === 1,
    "the delegation of A on the Hub",
  );
  await again("hub");
  await onHub("C").getByText("No delega que se le pidan").waitFor();
  assert.equal(await onHub("C").getByRole("checkbox").isDisabled(), true);
  if (old) await onHub("C").getByText("anterior al de este Hub").waitFor({ state: "detached" });
});

test("the Hub looks for new versions only when it is told to, and offers the newest one", async () => {
  const kept = () =>
    query("hub", `select value from app_setting where key = 'federation_releases'`);
  const newest = pages.hub.locator('[data-ui="newest"]');
  const box = newest.locator('[name="look-releases"]');
  const field = pages.hub.locator('[name="update-version"]');
  assert.equal((await kept()).length, 0);
  assert.equal(await box.isChecked(), false);
  await newest.getByText("GitHub verá la dirección").waitFor();
  assert.equal(await field.inputValue(), "");
  await box.click();
  // It asks at once. With a way out or without it, it says what happened and nothing breaks.
  await until(async () => JSON.parse((await kept())[0]?.value ?? "{}").lookedAt, "it looked");
  await newest.getByText(/Mirado el|GitHub no contestó/).waitFor();
  await shot(pages.hub, "hub-looked");
  await query("hub", `update app_setting set value = $1 where key = 'federation_releases'`, [
    JSON.stringify({
      lookedAt: Date.now(),
      answered: true,
      newest: { version: "99.0.0", at: Date.now() - 48 * HOUR },
    }),
  ]);
  await again("hub");
  await newest.getByText("Última versión publicada: 99.0.0").waitFor();
  await newest.getByText("actualízalo también").waitFor();
  await onHub("A").getByText("Hay una más nueva").waitFor();
  assert.equal(await field.inputValue(), "99.0.0");
  await box.scrollIntoViewIfNeeded();
  await shot(pages.hub, "hub-newest");
  await pages.hub.setViewportSize({ width: 375, height: 800 });
  assert.ok(await fits(pages.hub));
  await box.scrollIntoViewIfNeeded();
  await shot(pages.hub, "hub-newest-375");
  await pages.hub.setViewportSize({ width: 1280, height: 900 });
  await box.click();
  await until(async () => (await kept()).length === 0, "nothing is kept");
  await onHub("A").getByText("Hay una más nueva").waitFor({ state: "detached" });
  assert.equal(await field.inputValue(), "");
});

test("the Hub asks and A sees exactly what; without its approval nothing is planned", async () => {
  await onHub("A").getByRole("checkbox").check();
  await pages.hub.locator('[name="update-version"]').fill("99.0.0");
  await pages.hub
    .locator('[name="update-before"]')
    .fill(local(Date.now() + 240 * HOUR).slice(0, 10));
  await pages.hub.locator('[name="update-urgent"]').check();
  await shot(pages.hub, "hub-ask");
  await pages.hub.getByRole("button", { name: "Pedir la actualización" }).click();
  await until(async () => (await last())?.state === "awaiting_approval", "it waits at A");
  await onHub("A").getByText("Pedida: espera respuesta").waitFor();
  await again("a");
  const item = pages.a.locator("li", { has: pages.a.locator('[name="update-at"]') });
  for (const text of ["Petición de actualizar", "Grafito 99.0.0", "problema de seguridad"])
    await item.getByText(text).first().waitFor();
  assert.equal(await plan().count(), 0);
  await shot(pages.a, "approve");
  await item.locator('[name="update-at"]').fill(local(Date.now() + 72 * HOUR));
  await item.getByRole("button", { name: "Aprobar" }).click();
  await until(async () => (await last()).state === "succeeded", "the answer of A");
  assert.equal((await query("a", `select 1 from federation_update`)).length, 1);
});

test("the plan: what is missing, and the Hub sees the day", async () => {
  await again("a");
  await plan().getByText("programada para el").waitFor();
  const check = async (id) =>
    pages.a.locator(`[data-ui="update-checks"] [data-check="${id}"]`).getAttribute("data-ok");
  // There are copies of the database here, and nobody makes any of the files.
  assert.equal(await check("database"), "true");
  assert.notEqual(await check("files"), "true");
  assert.equal(await check("calls"), "true");
  await shot(pages.a, "plan");
  await until(async () => (await hubPlan())?.state === "planned", "the plan on the Hub");
  await again("hub");
  await onHub("A").getByText("99.0.0 programada para el").waitFor();
  await shot(pages.hub, "hub-planned");
});

test("moved to within a day: everybody at A reads when it will stop, on a phone too", async () => {
  const who = await account("a", "Ana Ruiz", "miembro");
  ana = await visitor();
  contexts.push(ana.context());
  await ana.goto(`${A}/login`);
  await ana.getByLabel("Usuario", { exact: true }).fill(who.email.split("@")[0]);
  await ana.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await ana.getByRole("button", { name: "Entrar", exact: true }).click();
  await ana.locator('[data-ui="taskbar"]').waitFor();
  assert.equal(await strip(ana).count(), 0);

  await pages.a.getByRole("button", { name: "Cambiar el día" }).click();
  await pages.a.locator('[name="update-at"]').fill(local(Date.now() + 5 * HOUR));
  await pages.a.getByRole("button", { name: "Guardar", exact: true }).first().click();
  await until(async () => hubPlan().then((told) => told.at < Date.now() + 6 * HOUR), "the new day");
  await strip(ana).waitFor({ timeout: 60_000 });
  await ana.setViewportSize({ width: 375, height: 700 });
  await strip(ana).waitFor();
  assert.ok(await fits(ana));
  await shot(ana, "strip-375");
  await ana.setViewportSize({ width: 1280, height: 900 });
  await shot(ana, "strip");
  await strip(ana).getByRole("button", { name: "Cerrar el aviso" }).click();
  await strip(ana).waitFor({ state: "detached" });
  // Its administrator has it in the bell, once.
  await until(
    async () => (await query("a", `select 1 from notice where kind = 'update-soon'`)).length === 1,
    "the bell of its administrator",
  );
  for (const page of [pages.a, pages.hub]) {
    await page.setViewportSize({ width: 375, height: 800 });
    assert.ok(await fits(page));
    await shot(page, page === pages.a ? "plan-375" : "hub-375");
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});

test("its hour goes by: late at both sides, and nothing was installed", async () => {
  await query("a", `update federation_update set at = now() - interval '1 minute'`);
  await until(async () => (await hubPlan()).state === "late", "late on the Hub", 60_000);
  await again("hub");
  await onHub("A").getByText("99.0.0 pendiente").waitFor();
  await again("a");
  await plan().getByText("sigue pendiente").waitFor();
  await plan().getByText("Ahora: Grafito").waitFor();
});

test("a person stops it and puts the new version: done, by itself", async () => {
  docker("build", "-q", "-t", NEWER, "-f", "tests/federation/newer.Dockerfile", "tests/federation");
  compose("stop", "a-app");
  process.env.FEDERATION_TEST_A_IMAGE = NEWER;
  compose("up", "-d", "--wait", "--no-build", "--no-deps", "a-app");
  await until(async () => (await hubPlan()).state === "done", "done on the Hub", 60_000);
  await again("hub");
  await onHub("A").getByText("99.0.0 hecha").waitFor();
  await onHub("A").getByText("Grafito 99.0.0").waitFor();
  await again("a");
  await plan().getByText("hecha").waitFor();
  assert.equal(await pages.a.locator('[data-ui="update-checks"]').count(), 0);
  await shot(pages.a, "done");
});

test("C neither got anything nor is in the way, and the Hub cannot ask it", async () => {
  assert.equal(
    (await query("hub", `select 1 from federation_operation where node_id = $1`, [ids.c])).length,
    0,
  );
  const [seen] = await query(
    "hub",
    `select trust, seen_at > now() - interval '20 seconds' as fresh, data_version
     from federation_node where id = $1`,
    [ids.c],
  );
  assert.deepEqual([seen.trust, seen.fresh], ["active", true]);
  assert.equal(seen.data_version === "", old);
});

test("A leaves the Hub with a plan: it stays its own, and is taken out there", async () => {
  await query(
    "a",
    `update federation_update set state = 'planned', version = '99.1.0', at = now() + interval '5 hours'`,
  );
  await again("a");
  await pages.a.getByRole("button", { name: "Desvincular" }).click();
  await pages.a.getByRole("dialog").getByRole("button", { name: "Desvincular" }).click();
  await link("a", "disconnected");
  await again("a");
  await plan().getByText("99.1.0").waitFor();
  await pages.a.getByRole("button", { name: "Quitar del plan" }).click();
  await plan().getByText("se quitó del plan").waitFor();
});
