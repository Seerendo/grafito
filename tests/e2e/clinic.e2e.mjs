/**
 * Salud and Admisión in the browser: turned on by an administrator, one icon with its sections, a
 * patient registered once, and their arrival until they go. Nobody here is a real person.
 *
 * Against the test stack: node --test tests/e2e/clinic.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openAdmin,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const IDS = ["salud", "salud-admision"];

describe("clinic", { timeout: 300_000 }, () => {
  const mark = Date.now().toString(36);
  // The accesses to a patient cannot be deleted, and neither can their organization: it stays.
  const [org, roleId] = [`e2eclinic-${mark}`, `e2eclinic-${mark}`];
  const errors = [];
  const pages = {};
  let browser;
  let boss;
  let ada;
  let leo;
  let start;

  const enabled = async () =>
    Object.fromEntries(
      (await query("select id, enabled from app_plugin where id = any($1)", [IDS])).map((row) => [
        row.id,
        row.enabled,
      ]),
    );
  const tree = (page) => page.locator('[data-ui="clinic-tree"]');
  const names = async (page) =>
    (await tree(page).locator("li > div > button:first-child").allInnerTexts()).map((name) =>
      name.trim(),
    );
  const section = (page, name) => tree(page).getByRole("button", { name, exact: true }).click();
  const inStart = async (page) => {
    await page.goto(`${base}/`);
    await page.locator('[data-ui="start"]').click();
    const menu = page.locator('[data-ui="start-menu"]');
    await menu.waitFor();
    const names = (await menu.getByRole("menuitem").allInnerTexts()).map((name) => name.trim());
    await page.keyboard.press("Escape");
    return names.filter((name) => ["Salud", "Admisión"].includes(name));
  };
  const flip = async (id, on) => {
    await openAdmin(pages.boss, "Extensiones");
    await pages.boss.locator(`[data-extension="${id}"]`).getByRole("switch").click();
    await until(async () => (await enabled())[id] === on, `${id} ${on}`);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
  };
  const form = async (page, { given, family, born, document }) => {
    await page.getByRole("button", { name: "Nuevo paciente" }).click();
    const dialog = page.getByRole("dialog", { name: "Nuevo paciente" });
    await dialog.getByLabel("Nombres").fill(given);
    await dialog.getByLabel("Apellidos").fill(family);
    if (born) await dialog.getByLabel("Fecha de nacimiento").fill(born);
    if (document) await dialog.getByLabel("Número de documento").fill(document);
    await dialog.getByRole("button", { name: "Guardar" }).click();
    return dialog;
  };

  before(async () => {
    start = await enabled();
    await query("update app_plugin set enabled = false where id = any($1)", [IDS]);
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    [boss, ada, leo] = [
      await member("e2eclinic-jefa"),
      await member("e2eclinic-ada"),
      await member("e2eclinic-leo"),
    ];
    await query("update app_user_role set role_id = 'admin' where user_id = $1", [boss.userId]);
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    for (const [user, role, keys] of [
      [ada, roleId, ["clinic.use", "clinic.register", "clinic.manage", "clinic.supervise"]],
      [leo, `${roleId}-mira`, ["clinic.use"]],
    ]) {
      await query("insert into app_role (id, name, fixed) values ($1, $1, false)", [role]);
      await query(
        `insert into app_role_permission (role_id, permission_key)
         select $1, permission_key from app_role_permission where role_id = 'miembro'
         union select $1, unnest($2::text[])`,
        [role, keys],
      );
      await query("update app_user_role set role_id = $2 where user_id = $1", [user.userId, role]);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        user.userId,
      ]);
    }
    for (const [name, user] of Object.entries({ boss, ada, leo })) {
      pages[name] = (await signIn(browser, user)).page;
      pages[name].on("pageerror", (error) => errors.push(error.message));
    }
  });
  after(async () => {
    for (const id of IDS)
      await query("update app_plugin set enabled = $2 where id = $1", [id, start[id]]);
    for (const role of [roleId, `${roleId}-mira`]) {
      await query("update app_user_role set role_id = 'miembro' where role_id = $1", [role]);
      await query("delete from app_role where id = $1", [role]);
    }
    await browser?.close();
  });

  test("one icon for the family, and each part adds its section", async () => {
    assert.deepEqual(await inStart(pages.ada), []);
    await flip("salud", true);
    assert.deepEqual(await inStart(pages.ada), ["Salud"]);
    await pages.ada.goto(`${base}/clinic`);
    await pages.ada.getByText("Todavía no hay pacientes.").waitFor();
    assert.deepEqual(await names(pages.ada), ["Pacientes", "Servicios"]);
    await flip("salud-admision", true);
    assert.deepEqual(await inStart(pages.ada), ["Salud"]);
    await pages.ada.goto(`${base}/clinic`);
    await pages.ada.getByText("No hay nadie esperando.").waitFor();
    assert.deepEqual(await names(pages.ada), ["Pacientes", "Admisión", "Servicios"]);
  });

  test("a patient is registered, comes, is cared for and goes", async () => {
    const page = pages.ada;
    await section(page, "Servicios");
    await page.getByRole("button", { name: "Nuevo servicio" }).click();
    const service = page.getByRole("dialog", { name: "Nuevo servicio" });
    await service.getByLabel("Nombre").fill("Medicina general");
    await service.getByRole("button", { name: "Guardar" }).click();
    await page.locator('[data-ui="clinic-services"]').getByText("Medicina general").waitFor();
    await section(page, "Admisión");
    await form(page, {
      given: "Elsa Ficticia",
      family: "Inventada",
      born: "1984-03-05",
      document: "0102-0304",
    });
    const patient = page.locator('[data-ui="clinic-patient"]');
    await patient.getByRole("heading", { name: "Elsa Ficticia Inventada" }).waitFor();
    await patient.getByText("0102-0304").waitFor();
    await patient.getByRole("button", { name: "Registrar llegada" }).click();
    const arrival = page.getByRole("dialog", { name: "Registrar llegada" });
    await arrival.getByLabel("Tipo de atención").selectOption({ label: "Urgencia" });
    await arrival.getByLabel("Motivo").fill("Dolor inventado");
    await arrival.getByRole("button", { name: "Registrar", exact: true }).click();
    await page.locator('[data-ui="clinic-visits"]').getByText("En espera").waitFor();
    await patient.getByRole("button", { name: "Volver" }).click();
    const board = page.locator('[data-ui="clinic-board"]');
    await board.getByText("Dolor inventado").waitFor();
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-board.png` });
    await board.getByRole("button", { name: "Atender" }).click();
    await board.getByText("En atención").waitFor();
    await board.getByRole("button", { name: "Terminar" }).click();
    await page.getByText("No hay nadie esperando.").waitFor();
  });

  test("the same document opens who has it; one who looks alike is asked about", async () => {
    const page = pages.ada;
    const same = await form(page, { given: "Otra", family: "Persona", document: "01020304" });
    await same.getByText("Ese documento ya es de este paciente:").waitFor();
    await same.locator('[data-ui="clinic-similar"]').getByRole("button").click();
    await page
      .locator('[data-ui="clinic-patient"]')
      .getByRole("heading", { name: "Elsa Ficticia Inventada" })
      .waitFor();
    await page.getByRole("button", { name: "Volver" }).click();
    const alike = await form(page, { given: "Elsa", family: "Inventada" });
    await alike.getByText("Puede que ya esté registrado:").waitFor();
    const action = alike.getByRole("button", { name: "Es otra persona: registrar" });
    await until(
      () =>
        alike.locator('[data-ui="clinic-similar"]').evaluate((box) => {
          const { top, bottom } = box.getBoundingClientRect();
          return top >= 0 && bottom <= window.innerHeight;
        }),
      "in sight",
    );
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-form.png` });
    await action.click();
    await alike.waitFor({ state: "detached" });
    const rows = await query("select count(*)::int as n from clinic_patient where org_id = $1", [
      org,
    ]);
    assert.equal(rows[0].n, 2);
  });

  test("whoever only looks finds them and changes nothing, and it is known", async () => {
    const page = pages.leo;
    await page.goto(`${base}/clinic`);
    await page.locator('[data-ui="clinic-patients"] li').first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Nuevo paciente" }).count(), 0);
    await page.getByPlaceholder("Buscar paciente").fill("0102");
    await until(
      async () => (await page.locator('[data-ui="clinic-patients"] li').count()) === 1,
      "found by document",
    );
    await page.locator('[data-ui="clinic-patients"] button').click();
    const patient = page.locator('[data-ui="clinic-patient"]');
    await patient.getByRole("heading", { name: "Elsa Ficticia Inventada" }).waitFor();
    assert.equal(await patient.getByRole("button", { name: "Editar" }).count(), 0);
    assert.equal(await patient.locator('[data-ui="clinic-accesses"]').count(), 0);
    const [{ id }] = await query(
      `select patient_id as id from clinic_access
       where actor_id = $1 and action = 'open' order by seq desc limit 1`,
      [leo.userId],
    );
    const opened = await query(
      `select 1 from clinic_access where actor_id = $1 and patient_id = $2 and action = 'open'`,
      [leo.userId, id],
    );
    assert.equal(opened.length, 1, "written once");
    await pages.ada.goto(`${base}/clinic?place=${id}`);
    const accesses = pages.ada.locator('[data-ui="clinic-accesses"]');
    await accesses.locator("summary").click();
    await accesses.locator("li", { hasText: "e2eclinic-leo" }).first().waitFor();
    if (process.env.E2E_SHOTS)
      await pages.ada.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-patient.png` });
  });

  test("the menu: found by what is written, folded, and with favorites", async () => {
    const page = pages.ada;
    const menu = page.locator('[data-ui="clinic-menu"]');
    await menu.getByPlaceholder("Buscar en el menú").fill("servi");
    assert.deepEqual(await names(page), ["Servicios"]);
    await menu.getByPlaceholder("Buscar en el menú").fill("nada así");
    await menu.getByText("No hay ninguno.").waitFor();
    await menu.getByPlaceholder("Buscar en el menú").fill("");
    await section(page, "Configuración");
    assert.deepEqual(await names(page), ["Pacientes", "Admisión"]);
    await section(page, "Configuración");
    await tree(page).getByRole("button", { name: "Favorito: Pacientes" }).click();
    await page.goto(`${base}/`);
    await page.goto(`${base}/clinic`);
    const starred = menu.locator('[data-ui="clinic-starred"]');
    await starred.getByRole("button", { name: "Pacientes", exact: true }).click();
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-menu.png` });
    await starred.getByRole("button", { name: "Favorito: Pacientes" }).click();
    await starred.waitFor({ state: "detached" });
  });

  test("on a phone nothing is wider than the screen", async () => {
    const page = pages.ada;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/`);
    await page.goto(`${base}/clinic`);
    await page.getByText("No hay nadie esperando.").waitFor();
    const menu = page.locator('[data-ui="clinic-menu"]');
    assert.equal(await menu.isVisible(), false);
    await page.getByRole("button", { name: "Admisión", expanded: false }).click();
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-menu-phone.png` });
    await section(page, "Pacientes");
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    assert.equal(await menu.isVisible(), false);
    await page.getByRole("button", { name: "Pacientes", expanded: false }).click();
    await section(page, "Admisión");
    await page.getByRole("button", { name: "Nuevo paciente" }).click();
    await page.locator('[data-ui="clinic-patient-form"]').waitFor();
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/clinic-phone.png` });
    const wide = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('[data-ui="clinic-patient-form"]')]
        .map((one) => one.scrollWidth - one.clientWidth)
        .some((extra) => extra > 1),
    );
    assert.equal(wide, false);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("off, there is no window; on again, everything is as it was", async () => {
    await flip("salud", false);
    assert.deepEqual(await inStart(pages.ada), []);
    await openAdmin(pages.boss, "Extensiones");
    await pages.boss
      .locator('[data-extension="salud-admision"]')
      .getByText("Necesita Salud, que está desactivada.")
      .waitFor();
    await flip("salud", true);
    await pages.ada.goto(`${base}/`);
    await pages.ada.goto(`${base}/clinic`);
    await pages.ada.getByText("No hay nadie esperando.").waitFor();
    await section(pages.ada, "Pacientes");
    await until(
      async () => (await pages.ada.locator('[data-ui="clinic-patients"] li').count()) === 2,
      "both patients",
    );
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
