/**
 * Enfermería in the browser: whoever comes waits for it, what is measured is saved with what comes
 * out of it, and the appointment goes on; a service may go straight on; and somebody may come only
 * for a procedure. Nobody here is a real person.
 *
 * Against the test stack: node --test tests/e2e/clinic-nursing.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const IDS = ["salud", "salud-admision", "salud-citas", "salud-enfermeria"];

describe("clinic nursing", { timeout: 300_000 }, () => {
  const mark = Date.now().toString(36);
  // The accesses to a patient cannot be deleted, and neither can their organization: it stays.
  const org = `e2eenf-${mark}`;
  const errors = [];
  let browser;
  let page;
  let start;
  const tab = () => page.locator('[data-ui="module-tab"]:visible');
  const section = (name) =>
    page.locator('[data-ui="clinic-tree"]').getByRole("button", { name, exact: true }).click();
  const button = (name, box = tab()) => box.getByRole("button", { name, exact: true });
  const bar = (name) => button(name, tab().locator('[data-ui="module-bar"]:visible')).click();
  const pane = (name, box) =>
    box.locator('[data-ui="panes"]:visible').getByRole("tab", { name, exact: true }).click();
  const form = () => page.locator('[data-ui="clinic-nursing"]:visible');
  const waiting = () => tab().locator('[data-ui="clinic-nursing-waiting"] tbody tr');
  const done = () => tab().locator('[data-ui="clinic-nursing-done"] tbody tr');
  const appointments = () => tab().locator('[data-ui="clinic-appointments"] tbody tr');
  const write = (label, value) => form().getByLabel(label).fill(value);
  const shot = async (name) => {
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/enfermeria-${name}.png` });
  };
  /** Chooses in a field that finds, or makes what is not there. */
  const pick = async (box, label, name, made = false) => {
    const field = box.getByRole("combobox", { name: label });
    await field.click();
    await field.fill(name);
    await page
      .locator('[data-ui="pick"]')
      .getByRole("option", { name: made ? `Crear «${name}»` : name })
      .first()
      .waitFor();
    await page.keyboard.press("Enter");
  };
  /** An appointment of Elsa that is now, of one of the two services. */
  const book = (id, service) =>
    query(
      `insert into clinic_appointment (id, org_id, patient_id, service_id, professional_id,
         starts_at, minutes, status, reason, notes, created_at)
       select $1, $2, p.id, s.id, w.id, $4::bigint, 30, 'booked', '', '', $4::bigint
       from clinic_patient p, clinic_service s, clinic_catalog w
       where p.org_id = $2 and s.org_id = $2 and s.name = $3 and w.org_id = $2
         and w.kind = 'professional'`,
      [id, org, service, Date.now()],
    );
  const arrive = async () => {
    await section("Citas");
    await appointments().first().click();
    await bar("Registrar llegada");
  };

  before(async () => {
    start = await query("select id, enabled from app_plugin where id = any($1)", [IDS]);
    await query("update app_plugin set enabled = true where id = any($1)", [IDS]);
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    const nora = await member("e2eenf-nora");
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    await query("insert into app_role (id, name, fixed) values ($1, $1, false)", [org]);
    await query(
      `insert into app_role_permission (role_id, permission_key)
       select $1, permission_key from app_role_permission where role_id = 'miembro'
       union select $1, unnest($2::text[])`,
      [org, ["clinic.use", "clinic.register", "clinic.manage", "clinic.appoint", "clinic.nurse"]],
    );
    await query("update app_user_role set role_id = $2 where user_id = $1", [nora.userId, org]);
    await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [org, nora.userId]);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    page = (await signIn(browser, nora)).page;
    page.setDefaultTimeout(12_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1536, height: 816 });
    await page.goto(`${base}/clinic`);
    await tab().getByText("Todavía no hay pacientes.").waitFor();
  });
  after(async () => {
    for (const { id, enabled } of start)
      await query("update app_plugin set enabled = $2 where id = $1", [id, enabled]);
    await query("update app_user_role set role_id = 'miembro' where role_id = $1", [org]);
    await query("delete from app_role where id = $1", [org]);
    await browser?.close();
  });

  test("a service says where whoever comes goes first", async () => {
    await button("Nuevo paciente").first().click();
    const patient = page.locator('[data-ui="clinic-patient-form"]:visible');
    await patient.getByLabel("Nombres").fill("Elsa");
    await patient.getByLabel("Apellidos").fill("Ficticia");
    await patient.getByLabel("Número").fill("EN1");
    await pane("Datos de nacimiento", patient);
    await patient.getByLabel("Fecha de nacimiento").fill("05/03/1990");
    await button("Guardar", patient).click();
    await page.locator('[data-ui="clinic-patient"]:visible').waitFor();
    await section("Catálogos");
    await tab().locator('[data-row="service"]').dblclick();
    const rows = tab().locator('[data-ui="clinic-catalog"] tbody tr');
    for (const [name, step] of [
      ["Medicina", ""],
      ["Nutrición", "Directo a la atención"],
    ]) {
      await button("Nuevo").first().click();
      await tab().getByLabel("Nombre").fill(name);
      if (step) await pick(tab(), "Al llegar pasa a", step);
      await shot(`service-${name}`);
      await button("Guardar").click();
      await rows.getByText(name).waitFor();
    }
    await button("Volver").click();
    await tab().locator('[data-row="professional"]').dblclick();
    await button("Nuevo").first().click();
    await tab().getByLabel("Nombre").fill("Nadie Inventado");
    await button("Guardar").click();
    await rows.getByText("Nadie Inventado").waitFor();
  });

  test("whoever comes waits for nursing, or goes straight on", async () => {
    await section("Enfermería");
    await tab().getByText("Nadie espera a enfermería.").waitFor();
    await book(`${org}-nutri`, "Nutrición");
    await arrive();
    await appointments().getByText("Llegó").waitFor();
    await bar("Marcar como atendida");
    await appointments().getByText("Atendida").waitFor();
    await section("Enfermería");
    assert.equal(await waiting().count(), 0);
    await query("update clinic_appointment set starts_at = starts_at - 172800000 where id = $1", [
      `${org}-nutri`,
    ]);
    await book(`${org}-medic`, "Medicina");
    await section("Citas");
    await tab()
      .getByRole("combobox", { name: "Fecha", exact: true })
      .selectOption({ label: "Hoy" });
    await until(async () => (await appointments().count()) === 1, "only that of today");
    await arrive();
    await appointments().getByText("Espera enfermería").waitFor();
    await shot("appointment");
    await section("Enfermería");
    await until(async () => (await waiting().count()) === 1, "waiting");
    await waiting().first().click();
    await shot("waiting");
    // The right click offers what the bar does with that row, and on the list what is on top of it.
    await waiting().first().click({ button: "right" });
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitem", { name: "Atender", exact: true }).waitFor();
    await menu.getByRole("menuitem", { name: "Ver ficha" }).waitFor();
    await shot("menu");
    await page.keyboard.press("Escape");
    await tab()
      .locator("[data-finds]")
      .click({ button: "right", position: { x: 400, y: 500 } });
    await menu.getByRole("menuitem", { name: "Atender sin cita" }).waitFor();
    await page.keyboard.press("Escape");
  });

  test("what is measured, with what comes out of it and what is wrong by its field", async () => {
    await waiting().first().dblclick();
    await form().getByRole("heading", { name: "Elsa Ficticia" }).waitFor();
    await shot("empty");
    await button("Finalizar atención", form()).click();
    await form().getByText("Revisa lo que está marcado.").waitFor();
    await form().getByText("Registra los signos vitales.").first().waitFor();
    await write(/^Presión sistólica/, "80");
    await write(/^Presión diastólica/, "120");
    await form().getByText("La diastólica tiene que ser menor que la sistólica.").waitFor();
    await write(/^Presión sistólica/, "120");
    await write(/^Presión diastólica/, "80");
    await form().getByText("93,33 mmHg").waitFor();
    await write(/^Temperatura/, "90");
    await form().getByText("Entre 25 y 45.").waitFor();
    await write(/^Temperatura/, "36,5");
    await write(/^Peso/, "70");
    await write(/^Talla/, "170");
    await form().getByText("24,22").waitFor();
    // What could not be measured says why.
    await form().getByLabel("Por qué falta lo que no se midió").fill("No se pudo medir");
    await write(/^Dolor/, "11");
    await form().getByText("Entre 0 y 10.").waitFor();
    await write(/^Dolor/, "3");
    await pick(form(), "Respira", "Aire ambiente");
    await pick(form(), "Estado de conciencia", "Alerta");
    await shot("vitals");
    await pane("Antecedentes", form());
    await pick(form(), "¿Tiene alergias?", "No tiene alergias conocidas");
    await pick(form(), "Grupo y factor", "O+");
    await shot("background");
    await button("Finalizar atención", form()).click();
    // Another part is missing: it goes there.
    await form().getByText("Elige al menos una recomendación.").waitFor();
    await pick(form(), "Añadir una recomendación", "Reducir la sal");
    await form().locator('[data-ui="clinic-advice"]').getByText("Reducir la sal").waitFor();
    await shot("advice");
    await pane("Anticonceptivos", form());
    await shot("delivery");
    await pane("Procedimientos", form());
    await button("Añadir procedimiento", form()).click();
    await pick(form(), "Procedimiento", "Curación");
    await button("Añadir insumo", form()).click();
    await form()
      .getByLabel(/^Insumo 1/)
      .fill("Gasa");
    await shot("procedures");
    await pane("Lugar de atención", form());
    await pick(form(), "Tipo de atención", "Fuera del centro");
    await pick(form(), "Lugar", "Domicilio");
    await shot("place");
    await button("Finalizar atención", form()).click();
    await form().waitFor({ state: "detached" });
    await tab().getByText("Nadie espera a enfermería.").waitFor();
    await section("Citas");
    await appointments().getByText("Lista para la atención").waitFor();
    await shot("ready");
  });

  test("it is in the list, and it is corrected", async () => {
    await section("Enfermería");
    await tab().getByRole("combobox", { name: "Ver", exact: true }).selectOption("done");
    await until(async () => (await done().count()) === 1, "attended");
    await done().first().click();
    await shot("done");
    await done().first().dblclick();
    await form().getByLabel(/^Peso/).waitFor();
    assert.equal(await form().getByLabel(/^Peso/).inputValue(), "70");
    await write(/^Peso/, "71,5");
    await button("Guardar cambios", form()).click();
    await until(
      async () =>
        (await query("select version from clinic_nursing where org_id = $1", [org]))[0].version ===
        2,
      "corrected",
    );
    await button("Ver ficha", form()).click();
    const patient = page.locator('[data-ui="clinic-patient"]:visible');
    await patient.waitFor();
    assert.equal(await patient.getByRole("tab", { name: "Enfermería" }).count(), 0);
    await shot("patient");
  });

  test("somebody comes without an appointment, for what is handed out", async () => {
    await section("Enfermería");
    await button("Atender sin cita").first().click();
    await pick(tab(), "Motivo de la atención", "Entrega de anticonceptivos");
    await shot("without");
    await tab().locator('[data-ui="clinic-finder"] button').filter({ hasText: "Elsa" }).click();
    await form().waitFor();
    // What was said of them the other time is in sight.
    await form().getByText("Tipo de sangre: O+").waitFor();
    // They may be measured on the way, and need not.
    await pane("Signos vitales", form());
    await button("Registrar signos vitales", form()).waitFor();
    await pane("Anticonceptivos", form());
    await pick(form(), "Método", "Inyectable");
    await button("Finalizar atención", form()).click();
    await until(async () => (await done().count()) === 2, "both of them");
    // The next one follows it, and says it is soon.
    await button("Atender sin cita").first().click();
    await pick(tab(), "Motivo de la atención", "Entrega de anticonceptivos");
    await tab().locator('[data-ui="clinic-finder"] button').filter({ hasText: "Elsa" }).click();
    await pick(form(), "Método", "Inyectable");
    await form().getByText("No han pasado 30 días desde la última entrega.").waitFor();
    assert.equal(await form().getByRole("combobox", { name: "N.º de entrega" }).inputValue(), "2");
    await shot("again");
  });

  test("on narrow windows nothing is wider than the screen", async () => {
    for (const [width, height] of [
      [360, 740],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      await shot(`form-${width}`);
      const extra = await form().evaluate((one) => one.scrollWidth - one.clientWidth);
      assert.ok(extra <= 1, `${width}: ${extra}`);
    }
    await page.setViewportSize({ width: 1536, height: 816 });
    await button("Volver", form()).click();
    await page.getByRole("button", { name: "Salir sin guardar" }).click();
    await form().waitFor({ state: "detached" });
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
