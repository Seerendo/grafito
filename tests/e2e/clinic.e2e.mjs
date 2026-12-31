/**
 * Salud in the browser: turned on by an administrator, one icon with its sections, persons and
 * their family, and a patient registered once. Nobody here is a real person.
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
  /** The invented list is taken out again. */
  let brought = false;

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
  /** The tab in sight. */
  const tab = (page) => page.locator('[data-ui="module-tab"]:visible');
  const tabs = async (page) =>
    (await page.locator('[data-ui="module-tabs"] [role="tab"]').allInnerTexts()).map((name) =>
      name.trim(),
    );
  /** One of the tabs inside of a page. */
  const pane = (box, name) =>
    box.locator('[data-ui="panes"]').getByRole("tab", { name, exact: true }).click();
  const fill = async (box, { given, family, born, document }) => {
    if (given) await box.getByLabel("Nombres").fill(given);
    if (family) await box.getByLabel("Apellidos").fill(family);
    if (document) await box.getByLabel("Número").fill(document);
    if (born) {
      await pane(box, "Datos de nacimiento");
      await box.getByLabel("Fecha de nacimiento").fill(born);
    }
    await box.getByRole("button", { name: "Guardar" }).click();
  };
  /** In the place of the list, and not in a dialog. */
  const form = async (page, who) => {
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    const box = tab(page).locator('[data-ui="clinic-patient-form"]');
    await box.getByRole("heading", { name: "Nuevo paciente" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await fill(box, who);
    return box;
  };
  const list = (page) => tab(page).locator('[data-ui="clinic-patients"]');
  const closeTab = (page) =>
    page
      .locator('[data-ui="module-tabs"] [data-tab]:has([aria-selected="true"]) [data-tab-close]')
      .click();
  const shot = async (page, name) => {
    if (process.env.E2E_SHOTS)
      await page.screenshot({
        path: `${process.env.E2E_SHOTS}/clinic-${name}.png`,
        caret: "initial",
      });
  };

  before(async () => {
    start = await enabled();
    await query("update app_plugin set enabled = false where id = any($1)", [IDS]);
    // The server keeps the choice for five seconds.
    await new Promise((resolve) => setTimeout(resolve, 5_500));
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
      pages[name].setDefaultTimeout(15_000);
      pages[name].on("pageerror", (error) => errors.push(error.message));
    }
  });
  after(async () => {
    if (brought) {
      await query("delete from clinic_code where system = 'loinc'");
      await query("delete from clinic_code_source where system = 'loinc'");
    }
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
    assert.deepEqual(await names(pages.ada), ["Pacientes", "Personas", "Catálogos"]);
    await flip("salud-admision", true);
    assert.deepEqual(await inStart(pages.ada), ["Salud"]);
    await pages.ada.goto(`${base}/clinic`);
    await tab(pages.ada).getByRole("button", { name: "Nuevo paciente" }).first().waitFor();
    assert.deepEqual(await names(pages.ada), ["Pacientes", "Personas", "Catálogos"]);
  });

  /** Picks a row of a list, and does something with it in the bar outside. */
  const bar = (page, name) =>
    tab(page)
      .locator('[data-ui="module-bar"]:visible')
      .getByRole("button", { name, exact: true })
      .click();

  test("a person with a mother who is one too, and then a patient", async () => {
    const page = pages.ada;
    const box = tab(page).locator('[data-ui="clinic-patient-form"]:visible');
    await section(page, "Personas");
    await tab(page).getByText("Todavía no hay personas.").waitFor();
    await tab(page).getByRole("button", { name: "Nueva persona" }).first().click();
    await box.getByRole("heading", { name: "Nueva persona" }).waitFor();
    assert.equal(await box.getByLabel("Paciente sin identificar").count(), 0);
    await box.getByLabel("Nombres").fill("Elsa Ficticia");
    await box.getByLabel("Apellidos").fill("Inventada");
    await pane(box, "Familia");
    await box.getByRole("button", { name: "Madre", exact: true }).click();
    const choose = tab(page).locator('[data-ui="clinic-choose-person"]:visible');
    await choose.getByRole("button", { name: "Nueva persona" }).first().click();
    // It takes the place of the form, with what is known of her.
    assert.equal(await box.getByLabel("Nombres").inputValue(), "");
    assert.equal(await box.getByLabel("Sexo").inputValue(), "female");
    await box.getByLabel("Nombres").fill("Marta Ficticia");
    await box.getByLabel("Apellidos").fill("Inventada");
    await box.getByRole("button", { name: "Guardar" }).click();
    await box.getByRole("button", { name: "Madre: Marta Ficticia Inventada" }).waitFor();
    await shot(page, "family");
    await box.getByRole("button", { name: "Guardar" }).click();
    const person = page.locator('[data-ui="clinic-person"]:visible');
    await person.getByRole("heading", { name: "Elsa Ficticia Inventada" }).waitFor();
    await shot(page, "person");
    const kin = await query(
      `select k.kind from clinic_kin k join clinic_patient p on p.id = k.person_id
       where p.org_id = $1`,
      [org],
    );
    assert.deepEqual(kin, [{ kind: "mother" }]);
    // None of them is a patient.
    await section(page, "Pacientes");
    await tab(page).getByText("Todavía no hay pacientes.").waitFor();
    // From a new patient, whoever is there already is chosen and their data are filled in.
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).first().click();
    await box.getByLabel("Número").fill("0102-0304");
    await box.getByRole("button", { name: "Elegir una persona" }).click();
    await choose.getByPlaceholder("Buscar persona").fill("elsa");
    await choose.locator('[data-ui="clinic-finder"] li button').first().click();
    await until(
      async () => (await box.getByLabel("Nombres").inputValue()) === "Elsa Ficticia",
      "filled in",
    );
    assert.equal(await box.getByLabel("Número").inputValue(), "0102-0304");
    await shot(page, "from-person");
    await pane(box, "Datos de nacimiento");
    await box.getByLabel("Fecha de nacimiento").fill("5/3/1984");
    await box.getByRole("button", { name: "Registrar como paciente" }).click();
    await page
      .locator('[data-ui="clinic-patient"]:visible')
      .getByRole("heading", { name: "Elsa Ficticia Inventada" })
      .waitFor();
    const rows = await query(
      "select number is not null as patient, count(*)::int as n from clinic_patient where org_id = $1 group by 1 order by 1",
      [org],
    );
    assert.deepEqual(rows, [
      { patient: false, n: 1 },
      { patient: true, n: 1 },
    ]);
    await section(page, "Personas");
    const people = page.locator('[data-ui="clinic-persons"] tbody tr');
    await until(async () => (await people.count()) === 2, "both are persons");
    await shot(page, "persons");
    await people.filter({ hasText: "Elsa" }).click();
    await bar(page, "Ver paciente");
    await page.locator('[data-ui="clinic-patient"]:visible').waitFor();
    await closeTab(page);
    await section(page, "Pacientes");
    await page.locator('[data-ui="clinic-patients"]').getByText("Elsa Ficticia").waitFor();
  });

  test("the forms take all the width of the window", async () => {
    const page = pages.ada;
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    const box = tab(page).locator('[data-ui="clinic-patient-form"]');
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const name of ["Datos personales", "Datos de nacimiento", "Datos de residencia"]) {
        await pane(box, name);
        const left = await box.evaluate((one) => {
          const edge = one.getBoundingClientRect().right;
          return [...one.querySelectorAll("section")]
            .filter((part) => part.getClientRects().length)
            .map((part) => {
              const fields = [...part.querySelectorAll("input, select")].map(
                (one) => one.closest("label") ?? one,
              );
              const right = (item) => item.getBoundingClientRect().right;
              return Math.max(edge - right(part), right(part) - Math.max(...fields.map(right)));
            });
        });
        assert.ok(left.length && left.every((extra) => extra < 80), `${name} ${width}: ${left}`);
        await shot(page, `${name}-${width}`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await tab(page).getByRole("button", { name: "Volver" }).click();
  });

  test("the official lists are brought by an administrator, and looked at", async () => {
    const page = pages.ada;
    await section(page, "Catálogos");
    await tab(page).locator('[data-row="icd10"]').dblclick();
    await tab(page).getByRole("heading", { name: "Diagnósticos (CIE-10)" }).waitFor();
    await tab(page).getByPlaceholder("Buscar en el catálogo").waitFor();
    await tab(page).locator('[data-ui="clinic-codes"] > div > div:nth-child(2)').waitFor();
    assert.equal(await page.getByRole("button", { name: "Cargar archivo oficial" }).count(), 0);
    await tab(page).getByRole("button", { name: "Volver" }).click();
    // The list is of the whole installation: what was there is put back.
    const had = await query("select 1 from clinic_code_source where system = 'loinc'");
    if (had.length) return;
    brought = true;
    const chief = pages.boss;
    await chief.goto(`${base}/clinic`);
    await section(chief, "Catálogos");
    await tab(chief).locator('[data-row="loinc"]').dblclick();
    await tab(chief).getByRole("button", { name: "Cargar archivo oficial" }).waitFor();
    const lines = Array.from(
      { length: 2_500 },
      (_, at) => `"${at + 1}-${at % 10}","Prueba ${at + 1}","ACTIVE","Prueba inventada ${at + 1}"`,
    );
    const file = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
    const input = tab(chief).locator('input[type="file"]');
    await input.setInputFiles(file("otra.csv", "uno,dos\n1,2"));
    await tab(chief).getByText("Ese archivo no es de esa lista.").waitFor();
    const heads = '"LOINC_NUM","COMPONENT","STATUS","LONG_COMMON_NAME"';
    await input.setInputFiles(file("Loinc.csv", [heads, ...lines].join("\n")));
    await tab(chief)
      .getByText(/2[.,\s]?500 códigos/)
      .waitFor();
    await tab(chief).getByText("loinc.org/license").waitFor();
    await tab(chief).getByPlaceholder("Buscar en el catálogo").fill("inventada 2499");
    await until(
      async () => (await tab(chief).locator('[data-ui="clinic-codes"] tbody tr').count()) === 1,
      "found",
    );
    await shot(chief, "loinc");
  });

  test("going back from a form asks only when something would be lost", async () => {
    const page = pages.ada;
    await section(page, "Pacientes");
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    await tab(page).getByRole("button", { name: "Volver" }).click();
    await list(page).waitFor();
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    await tab(page).getByLabel("Nombres").fill("Sin acabar");
    await tab(page).getByRole("button", { name: "Volver" }).click();
    const sure = page.getByRole("dialog", { name: "¿Salir sin guardar?" });
    await sure.getByRole("button", { name: "Cancelar" }).click();
    assert.equal(await tab(page).getByLabel("Nombres").inputValue(), "Sin acabar");
    await tab(page).getByLabel("Nombres").press("Escape");
    await sure.getByRole("button", { name: "Cancelar" }).click();
    assert.equal(await tab(page).getByLabel("Nombres").inputValue(), "Sin acabar");
    await closeTab(page);
    await sure.getByRole("button", { name: "Cancelar" }).click();
    await tab(page).getByRole("button", { name: "Volver" }).click();
    await sure.getByRole("button", { name: "Salir sin guardar" }).click();
    await list(page).waitFor();
  });

  test("the same document opens who has it; one who looks alike is asked about", async () => {
    const page = pages.ada;
    const same = await form(page, { given: "Otra", family: "Persona", document: "01020304" });
    await same.getByText("Ese documento ya está registrado:").waitFor();
    await same.locator('[data-ui="clinic-similar"]').getByRole("button").click();
    await page
      .locator('[data-ui="clinic-patient"]:visible')
      .getByRole("heading", { name: "Elsa Ficticia Inventada" })
      .waitFor();
    await section(page, "Pacientes");
    const alike = await form(page, { given: "Elsa", family: "Inventada", document: "9988" });
    await alike.getByText("Puede que ya esté registrado:").waitFor();
    await until(
      () =>
        alike.locator('[data-ui="clinic-similar"]').evaluate((box) => {
          const { top, bottom } = box.getBoundingClientRect();
          return top >= 0 && bottom <= window.innerHeight;
        }),
      "in sight",
    );
    await shot(page, "form");
    await alike.getByRole("button", { name: "Es otra persona: registrar" }).click();
    await page
      .locator('[data-ui="clinic-patient"]:visible')
      .getByRole("heading", { name: "Elsa Inventada" })
      .waitFor();
    const rows = await query("select count(*)::int as n from clinic_patient where org_id = $1", [
      org,
    ]);
    assert.equal(rows[0].n, 3);
  });

  test("nobody yet, nobody like that and not read are not the same", async () => {
    const page = pages.ada;
    await section(page, "Pacientes");
    const list = tab(page);
    await page.setViewportSize({ width: 382, height: 800 });
    const search = list.getByPlaceholder("Buscar paciente");
    await search.fill("Nadie Así");
    const none = list.locator('[role="status"]', { hasText: "Ningún paciente coincide" });
    await none.waitFor();
    await shot(page, "no-match-382");
    const wide = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-ui="no-match"], [data-ui="clinic-patient-form"] *')]
          .filter((one) => one.getClientRects().length && !one.closest('[data-ui="panes"]'))
          .some((one) => one.getBoundingClientRect().right > innerWidth + 1),
      );
    assert.equal(await wide(), false);
    await none.getByRole("button", { name: "Nuevo paciente" }).click();
    const box = list.locator('[data-ui="clinic-patient-form"]');
    assert.equal(await box.getByLabel("Nombres").inputValue(), "");
    await box.getByLabel("Paciente sin identificar").check();
    await box.getByRole("button", { name: "Añadir documento" }).click();
    await box.getByRole("button", { name: "Quitar documento 1: Cédula de identidad" }).waitFor();
    await box.getByRole("button", { name: /^Quitar documento 2: (?!Cédula)/ }).waitFor();
    assert.equal(await wide(), false);
    await box.getByLabel("Paciente sin identificar").scrollIntoViewIfNeeded();
    await shot(page, "unidentified-382");
    await pane(box, "Datos de contacto");
    await box.getByRole("button", { name: "Añadir contacto" }).click();
    await box.getByRole("combobox", { name: "Parentesco del contacto 1" }).click();
    await page.getByRole("option", { name: "Madre" }).waitFor();
    await shot(page, "contact-382");
    await page.keyboard.press("Escape");
    await box.getByLabel("Teléfono del contacto 1").waitFor();
    await box.getByRole("button", { name: "Quitar contacto 1" }).click();
    await list.getByRole("button", { name: "Volver" }).click();
    await page.getByRole("button", { name: "Salir sin guardar" }).click();
    // What was looked for is still there, until it is cleared.
    await none.getByRole("button", { name: "Limpiar filtros" }).click();
    await list.locator('[data-ui="clinic-patients"] tbody tr').first().waitFor();
    await until(() => search.evaluate((one) => one === document.activeElement), "on to the search");
    const away = (route) => route.abort();
    await page.route("**/_serverFn/**", away);
    await search.fill("otra cosa");
    await list.locator('[data-ui="not-read"]').waitFor();
    assert.equal(await none.count(), 0);
    await shot(page, "not-read-382");
    await page.unroute("**/_serverFn/**", away);
    await list.getByRole("button", { name: "Reintentar" }).click();
    await none.waitFor();
    await none.getByRole("button", { name: "Limpiar filtros" }).click();
    await page.setViewportSize({ width: 1280, height: 720 });

    // Whoever only looks is not offered what they may not do.
    const leo = pages.leo;
    await leo.goto(`${base}/clinic`);
    await tab(leo).getByPlaceholder("Buscar paciente").fill("Nadie Así");
    await tab(leo).getByRole("button", { name: "Limpiar filtros" }).waitFor();
    assert.equal(await tab(leo).getByRole("button", { name: "Nuevo paciente" }).count(), 0);
    await tab(leo).getByRole("button", { name: "Limpiar filtros" }).click();
  });

  test("a click looks at a section, a double click keeps it in its tab", async () => {
    const page = pages.ada;
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(`${base}/`);
    await page.goto(`${base}/clinic`);
    await list(page).waitFor();
    assert.deepEqual(await tabs(page), ["Pacientes"]);
    await section(page, "Catálogos");
    assert.deepEqual(await tabs(page), ["Pacientes", "Catálogos"]);
    await page.getByRole("button", { name: "Cerrar Pacientes" }).click();
    await section(page, "Pacientes");
    assert.deepEqual(await tabs(page), ["Pacientes"], "the same tab is used again");
    await tree(page).getByRole("button", { name: "Pacientes", exact: true }).dblclick();
    await section(page, "Catálogos");
    assert.deepEqual(await tabs(page), ["Pacientes", "Catálogos"]);
    await section(page, "Pacientes");
    const row = page
      .locator('[data-ui="clinic-patients"] tbody tr')
      .filter({ hasText: "Elsa Ficticia" });
    await row.click();
    assert.equal(await row.getAttribute("aria-selected"), "true");
    assert.equal((await tabs(page)).length, 2);
    await row.dblclick();
    await page.locator('[data-ui="clinic-patient"]:visible').waitFor();
    assert.equal((await tabs(page)).at(-1), "Elsa Ficticia Inventada");
    await shot(page, "patient");
    await page.reload();
    await page.locator('[data-ui="clinic-patient"]:visible').waitFor();
    assert.equal((await tabs(page)).length, 3, "they are there after reading the page again");
    const kept = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    assert.equal(kept.includes("Ficticia"), false, "no name of a patient stays in the browser");
    // A right click on a tab, as on those outside.
    const strip = page.locator('[data-ui="module-tabs"]');
    const menu = page.getByRole("menu");
    const press = async (name, item) => {
      await strip.getByRole("tab", { name }).click({ button: "right" });
      await menu.waitFor();
      if (item) await menu.getByRole("menuitem", { name: item, exact: true }).click();
      return item ? [] : menu.getByRole("menuitem").allInnerTexts();
    };
    assert.deepEqual(await press("Pacientes"), [
      "Abrir",
      "Cerrar",
      "Cerrar las demás",
      "Cerrar las de la derecha",
    ]);
    await shot(page, "tab-menu");
    await page.keyboard.press("Escape");
    await press("Catálogos", "Cerrar");
    assert.deepEqual(await tabs(page), ["Pacientes", "Elsa Ficticia Inventada"]);
    // With something in it that is not saved, it is asked first.
    await closeTab(page);
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    await tab(page).getByLabel("Nombres").first().fill("Nadie");
    await tree(page).getByRole("button", { name: "Catálogos", exact: true }).dblclick();
    await press("Catálogos", "Cerrar las demás");
    await page.getByRole("button", { name: "Salir sin guardar" }).click();
    assert.deepEqual(await tabs(page), ["Catálogos"]);
    assert.deepEqual(await press("Catálogos"), ["Abrir"], "the last one stays");
    await page.keyboard.press("Escape");
  });

  test("the columns are chosen, ordered and kept", async () => {
    const page = pages.ada;
    await section(page, "Pacientes");
    const heads = async () =>
      (await page.locator('[data-ui="clinic-patients"] thead th').allInnerTexts()).map((name) =>
        name.trim(),
      );
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    const before = await heads();
    assert.ok(before.includes("Nombre") && !before.includes("Dirección"));
    await tab(page).getByRole("button", { name: "Columnas" }).click();
    const dialog = page.getByRole("dialog", { name: "Columnas" });
    await dialog.getByLabel("Dirección", { exact: true }).check();
    await dialog.getByLabel("Contacto", { exact: true }).uncheck();
    await dialog.getByRole("button", { name: "Subir Nombre" }).click();
    await shot(page, "columns");
    await dialog.getByRole("button", { name: "Listo" }).click();
    const after = await heads();
    assert.equal(after[0], "Nombre");
    assert.ok(after.includes("Dirección") && !after.includes("Contacto"));
    await page.reload();
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    assert.deepEqual(await heads(), after);
    await tab(page).getByRole("button", { name: "Columnas" }).click();
    await dialog.getByRole("button", { name: "Restablecer" }).click();
    await dialog.getByRole("button", { name: "Listo" }).click();
    assert.deepEqual(await heads(), before);
  });

  test("the panel folds, and the table takes all the width", async () => {
    const page = pages.ada;
    const menu = page.locator('[data-ui="clinic-menu"]');
    const width = () => tab(page).evaluate((box) => box.getBoundingClientRect().width);
    const whole = () =>
      page.locator('[data-ui="window-screen"]').evaluate((box) => box.clientWidth);
    const before = await width();
    assert.ok(Math.abs((await whole()) - before - 256) <= 1, "all but the panel");
    await page.getByRole("button", { name: "Menú", exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    assert.ok(Math.abs((await whole()) - (await width())) <= 1);
    await shot(page, "folded");
    await tab(page).getByPlaceholder("Buscar paciente").focus();
    await page.waitForTimeout(100);
    await shot(page, "caret");
    await page.reload();
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    assert.equal(await menu.isVisible(), false);
    await page.getByRole("button", { name: "Menú", exact: true }).click();
    await menu.waitFor();
  });

  test("whoever only looks finds them and changes nothing, and it is known", async () => {
    const page = pages.leo;
    await page.goto(`${base}/clinic`);
    const rows = page.locator('[data-ui="clinic-patients"] tbody tr');
    await rows.first().waitFor();
    for (const name of ["Nuevo paciente", "Nueva persona"])
      assert.equal(await page.getByRole("button", { name }).count(), 0);
    await page.getByPlaceholder("Buscar paciente").fill("0102");
    await until(async () => (await rows.count()) === 1, "found by document");
    await rows.first().focus();
    await page.keyboard.press("Enter");
    const patient = page.locator('[data-ui="clinic-patient"]:visible');
    await patient.getByRole("heading", { name: "Elsa Ficticia Inventada" }).waitFor();
    assert.equal(await patient.getByLabel("Nombres").isDisabled(), true);
    // On top there is only their name.
    assert.equal(await patient.locator("header").innerText(), "Elsa Ficticia Inventada");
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
  });

  test("the menu: found by what is written, folded, and with favorites", async () => {
    const page = pages.ada;
    const menu = page.locator('[data-ui="clinic-menu"]');
    await menu.getByPlaceholder("Buscar en el menú").fill("catá");
    assert.deepEqual(await names(page), ["Catálogos"]);
    await menu.getByPlaceholder("Buscar en el menú").fill("nada así");
    await menu.getByText("No hay ninguno.").waitFor();
    await menu.getByPlaceholder("Buscar en el menú").fill("");
    await section(page, "Configuración");
    assert.deepEqual(await names(page), ["Pacientes", "Personas"]);
    await section(page, "Configuración");
    await tree(page).getByRole("button", { name: "Favorito: Pacientes" }).click();
    await page.goto(`${base}/`);
    await page.goto(`${base}/clinic`);
    const starred = menu.locator('[data-ui="clinic-starred"]');
    await starred.getByRole("button", { name: "Pacientes", exact: true }).click();
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    await starred.getByRole("button", { name: "Favorito: Pacientes" }).click();
    await starred.waitFor({ state: "detached" });
  });

  test("on a phone nothing is wider than the screen", async () => {
    const page = pages.ada;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(`${base}/`);
    await page.goto(`${base}/clinic`);
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    const menu = page.locator('[data-ui="clinic-menu"]');
    const button = page.getByRole("button", { name: "Menú", exact: true });
    assert.equal(await menu.isVisible(), false);
    await button.click();
    await shot(page, "menu-phone");
    await section(page, "Pacientes");
    await page.locator('[data-ui="clinic-patients"]').waitFor();
    assert.equal(await menu.isVisible(), false);
    await shot(page, "table-phone");
    await tab(page).getByRole("button", { name: "Nuevo paciente" }).click();
    await page.locator('[data-ui="clinic-patient-form"]').waitFor();
    await shot(page, "phone");
    const wide = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('[data-ui="clinic-patient-form"]')]
        .map((one) => one.scrollWidth - one.clientWidth)
        .some((extra) => extra > 1),
    );
    assert.equal(wide, false);
    await tab(page).getByRole("button", { name: "Volver" }).click();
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
    await until(
      async () => (await pages.ada.locator('[data-ui="clinic-patients"] tbody tr').count()) === 2,
      "both patients",
    );
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
