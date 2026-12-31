/**
 * Citas and the catalogues of Salud in the browser: what is chosen is made where it is needed, an
 * appointment is given in three steps with the keyboard too, one that clashes offers other times,
 * and the agenda is the calendar of Grafito. Nobody here is a real person.
 *
 * Against the test stack: node --test tests/e2e/clinic-appointments.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const IDS = ["salud", "salud-admision", "salud-citas"];
const LONG =
  "Especialidad inventada con un nombre muy largo que no cabe en ninguna columna estrecha";

describe("clinic appointments", { timeout: 400_000 }, () => {
  const mark = Date.now().toString(36);
  // The accesses to a patient cannot be deleted, and neither can their organization: it stays.
  const org = `e2ecitas-${mark}`;
  const errors = [];
  let browser;
  let page;
  let start;
  const tab = () => page.locator('[data-ui="module-tab"]:visible');
  const section = (name) =>
    page.locator('[data-ui="clinic-tree"]').getByRole("button", { name, exact: true }).click();
  const button = (name, box = tab()) => box.getByRole("button", { name, exact: true });
  const bar = (name) => button(name, tab().locator('[data-ui="module-bar"]:visible')).click();
  /** One of the tabs inside of a page. */
  const pane = (name, box = tab()) =>
    box.locator('[data-ui="panes"]:visible').getByRole("tab", { name, exact: true }).click();
  /** One of the catalogues, from the list of all of them. */
  const catalog = async (id) => {
    const back = tab().getByRole("button", { name: "Volver" });
    if (await back.isVisible()) await back.click();
    await tab().locator(`[data-row="${id}"]`).dblclick();
  };
  const booking = () => page.locator('[data-ui="clinic-booking"]:visible');
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  const shot = async (name) => {
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/citas-${name}.png` });
  };
  /** Writes in a field that finds, and makes what is not there. */
  const make = async (box, label, name) => {
    const field = box.getByRole("combobox", { name: label });
    await field.click();
    await field.fill(name);
    await page
      .locator('[data-ui="pick"]')
      .getByRole("option", { name: `Crear «${name}»` })
      .waitFor();
    await page.keyboard.press("Enter");
    await until(async () => (await field.getAttribute("aria-expanded")) === "false", label);
    assert.equal(await field.inputValue(), name);
    return field;
  };
  const week = async () => {
    // The first Monday that is a week away or more: somebody always works then.
    const day = new Date(Date.now() + 7 * 86_400_000);
    while (day.getDay() !== 1) day.setDate(day.getDate() + 1);
    const pad = (value) => String(value).padStart(2, "0");
    return `${pad(day.getDate())}/${pad(day.getMonth() + 1)}/${day.getFullYear()}`;
  };
  const agenda = () => page.locator('[data-ui="clinic-agenda"]:visible');
  const events = () => agenda().locator("[data-event]:visible");
  const card = () => page.locator('[data-ui="clinic-appointment-card"]');
  const row = async () =>
    (
      await query(
        "select starts_at, status from clinic_appointment where org_id = $1 and id not like 'otra-%'",
        [org],
      )
    )[0];
  /** The week of the first appointment, by the title: a year, a month and a day. */
  const toWeek = async () => {
    const [day, month, year] = (await week()).split("/").map(Number);
    await button("Semana", agenda()).click();
    await button("Hoy", agenda()).click();
    for (let at = 0; at < 3; at += 1) {
      const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (await agenda().locator(`[data-day="${key}"]`).count()) return;
      await button("Siguiente", agenda().locator("header")).click();
      await page.waitForTimeout(200);
    }
    assert.fail("that week is not reached");
  };

  before(async () => {
    start = await query("select id, enabled from app_plugin where id = any($1)", [IDS]);
    await query("update app_plugin set enabled = true where id = any($1)", [IDS]);
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    const ada = await member("e2ecitas-ada");
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    await query("insert into app_role (id, name, fixed) values ($1, $1, false)", [org]);
    await query(
      `insert into app_role_permission (role_id, permission_key)
       select $1, permission_key from app_role_permission where role_id = 'miembro'
       union select $1, unnest($2::text[])`,
      [org, ["clinic.use", "clinic.register", "clinic.manage", "clinic.appoint"]],
    );
    await query("update app_user_role set role_id = $2 where user_id = $1", [ada.userId, org]);
    await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [org, ada.userId]);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    page = (await signIn(browser, ada)).page;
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

  test("the form: its buttons in sight, what is wrong by its field, and a date that is one", async () => {
    await button("Nuevo paciente").first().click();
    const form = page.locator('[data-ui="clinic-patient-form"]:visible');
    const inSight = (name) =>
      button(name, form).evaluate((one) => {
        const { top, bottom } = one.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      });
    assert.ok((await inSight("Guardar")) && (await inSight("Cancelar")));
    await button("Guardar", form).click();
    await form.getByText("Escribe los nombres.").waitFor();
    await until(
      () => form.getByLabel("Nombres").evaluate((one) => one === document.activeElement),
      "the first that is wrong",
    );
    await form.getByText("Escribe el número, o marca «Paciente sin identificar».").waitFor();
    await form.getByLabel("Nombres").fill("Elsa");
    await form.getByLabel("Apellidos").fill("Inventada");
    await form.getByLabel("Número").fill("1");
    await pane("Datos de nacimiento", form);
    await form.getByLabel("Fecha de nacimiento").fill("31/02/1990");
    await form.getByText("Escribe la fecha como día/mes/año.").waitFor();
    await form.getByLabel("Fecha de nacimiento").fill("05031990");
    await form.getByText(/5 de marzo de 1990/).waitFor();
    await shot("birth-1536");
    // What is wrong is in another tab: it goes there.
    await form.getByLabel("Fecha de nacimiento").fill("31/02/1990");
    await pane("Datos de residencia", form);
    await shot("home-1536");
    await button("Guardar", form).click();
    await until(
      () =>
        form.getByLabel("Fecha de nacimiento").evaluate((one) => one === document.activeElement),
      "in its tab",
    );
    await form.getByLabel("Fecha de nacimiento").fill("05/03/1990");
    // With the arrows, and what was written stays.
    await form.getByRole("tab", { name: "Datos de nacimiento" }).focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await form.getByLabel("Nombres").inputValue(), "Elsa");
    await form.getByRole("combobox", { name: "Tipo" }).waitFor();
    await shot("form-1536");
    for (const [width, height] of [
      [360, 740],
      [768, 1024],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(200);
      assert.ok((await inSight("Guardar")) && (await inSight("Cancelar")), `${width}`);
      const extra = await form.evaluate((one) => one.scrollWidth - one.clientWidth);
      assert.ok(extra <= 1, `${width}: ${extra}`);
      await shot(`form-${width}`);
    }
    await page.setViewportSize({ width: 1536, height: 816 });
    // Escape by level: the list, then the question, then the form.
    await form.getByRole("combobox", { name: "Tipo" }).click();
    await page.locator('[data-ui="pick"]').waitFor();
    await page.keyboard.press("Escape");
    await page.locator('[data-ui="pick"]').waitFor({ state: "detached" });
    assert.ok(await form.isVisible());
    await page.keyboard.press("Escape");
    const sure = page.getByRole("dialog", { name: "¿Salir sin guardar?" });
    await sure.waitFor();
    await page.keyboard.press("Escape");
    await sure.waitFor({ state: "detached" });
    assert.ok(await form.isVisible());
    await button("Cancelar", form).click();
    await sure.getByRole("button", { name: "Salir sin guardar" }).click();
    await until(async () => (await focused()) === "Nuevo paciente", "the focus goes back");
  });

  test("the catalogues: codes and names once, and what is needed stays", async () => {
    await section("Catálogos");
    await tab().locator('[data-row="document"]').waitFor();
    await shot("catalogs");
    await catalog("specialty");
    await button("Nuevo").click();
    await tab().getByLabel("Nombre").fill(LONG);
    await button("Guardar").click();
    const rows = tab().locator('[data-ui="clinic-catalog"] tbody tr');
    await rows.getByText("ESP", { exact: true }).waitFor();
    await shot("catalog");
    await button("Nuevo").click();
    await tab().getByLabel("Nombre").fill(LONG.toUpperCase());
    await button("Guardar").click();
    await tab().getByText("Ya hay uno con ese nombre.").waitFor();
    await button("Cancelar").click();
    await page.getByRole("button", { name: "Salir sin guardar" }).click();
    await catalog("professional");
    await button("Nuevo").click();
    await tab().getByLabel("Nombre").fill("Nadie Inventado");
    await tab().getByRole("combobox", { name: "Especialidad" }).fill("inventada");
    await page.locator('[data-ui="pick"]').getByRole("option").first().click();
    await shot("professional");
    await button("Guardar").click();
    await rows.getByText("Nadie Inventado").waitFor();
    // What is taken out is no longer offered, and may come back.
    await catalog("civil");
    const viudo = rows.filter({ hasText: "Viudo" });
    await viudo.click();
    await bar("Eliminar");
    await page.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
    await viudo.waitFor({ state: "detached" });
    await button("Ver eliminados").click();
    await viudo.getByText("Eliminado").waitFor();
    await shot("deleted");
    await viudo.click();
    await bar("Restaurar");
    await viudo.getByText("Activo").waitFor();
    await rows.first().focus();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await until(
      () =>
        tab()
          .locator('[data-row="civil"]')
          .evaluate((one) => one === document.activeElement),
      "back to the list, on the one it came from",
    );
  });

  test("what a patient must say is chosen, and it is asked for from then on", async () => {
    await catalog("required");
    const form = page.locator('[data-ui="clinic-required"]:visible');
    assert.equal(await form.getByLabel("Nombres").isDisabled(), true);
    await form.getByLabel("Estado civil").check();
    await shot("required");
    await button("Guardar", form).click();
    await tab().locator('[data-row="required"]').waitFor();
    await section("Pacientes");
    await button("Nuevo paciente").first().click();
    const patient = page.locator('[data-ui="clinic-patient-form"]:visible');
    await patient.getByLabel("Nombres").fill("Obdulia");
    await patient.getByLabel("Apellidos").fill("Obligada");
    await patient.getByLabel("Número").fill("OB1");
    await patient.getByRole("combobox", { name: "Estado civil" }).waitFor();
    await button("Guardar", patient).click();
    await shot("asked");
    await patient.getByText("Este dato es obligatorio.").waitFor();
    await shot("missing");
    await patient.getByRole("combobox", { name: "Estado civil" }).fill("solt");
    await shot("pick");
    await page.keyboard.press("Enter");
    // A canton is of its province.
    await pane("Datos de nacimiento", patient);
    assert.equal(await patient.getByRole("combobox", { name: "Cantón" }).isDisabled(), true);
    await patient.getByRole("combobox", { name: "Provincia" }).fill("pichin");
    await page.keyboard.press("Enter");
    await make(patient, "Cantón", "Cantón Inventado");
    await pane("Datos adicionales", patient);
    await patient.getByRole("combobox", { name: "Religión" }).waitFor();
    await shot("extra");
    await pane("Datos de contacto", patient);
    await button("Añadir contacto", patient).click();
    await patient.getByLabel("Nombre del contacto 1").fill("Alguien Inventado");
    await button("Guardar", patient).click();
    const page2 = page.locator('[data-ui="clinic-patient"]:visible');
    await page2.getByRole("heading", { name: "Obdulia Obligada" }).waitFor();
    await pane("Datos de nacimiento", page2);
    await until(
      async () =>
        (await page2.getByRole("combobox", { name: "Cantón" }).inputValue()) === "Cantón Inventado",
      "kept",
    );
    await section("Catálogos");
    await catalog("required");
    await form.getByLabel("Estado civil").uncheck();
    await button("Guardar", form).click();
    await tab().locator('[data-row="required"]').waitFor();
  });

  test("an appointment in three steps, with everything made on the way", async () => {
    await section("Citas");
    await button("Nueva cita").first().click();
    await booking().getByPlaceholder("Buscar paciente").fill("Elsa Ficticia");
    await booking().getByText("Ningún paciente coincide con la búsqueda.").waitFor();
    await button("Nuevo paciente", booking()).click();
    const form = page.locator('[data-ui="clinic-patient-form"]:visible');
    assert.equal(await form.getByLabel("Nombres").inputValue(), "");
    await form.getByLabel("Nombres").fill("Elsa");
    await form.getByLabel("Apellidos").fill("Ficticia");
    await form.getByLabel("Número").fill("EF1");
    await button("Guardar", form).click();
    await make(booking(), "Servicio", "Medicina");
    await make(booking(), "Consultorio", "Consultorio 1");
    await booking()
      .getByLabel("Fecha")
      .fill(await week());
    const free = booking().locator('[data-ui="clinic-slots"] label');
    await free.first().waitFor();
    await shot("booking");
    await button("Siguiente", booking()).click();
    await booking().getByText("Elige una hora.").waitFor();
    await free.first().click();
    await button("Siguiente", booking()).click();
    await booking().getByRole("textbox", { name: "Motivo" }).fill("Motivo inventado");
    await button("Anterior", booking()).click();
    await button("Siguiente", booking()).click();
    assert.equal(
      await booking().getByRole("textbox", { name: "Motivo" }).inputValue(),
      "Motivo inventado",
    );
    await shot("summary");
    await button("Confirmar cita", booking()).click();
    await until(
      async () =>
        (await query("select 1 from clinic_appointment where org_id = $1", [org])).length === 1,
      "one",
    );
    // It is in the calendar, in each of its ways.
    await toWeek();
    await events().first().waitFor();
    await shot("week");
    for (const [mode, name] of [
      ["Día", "day"],
      ["Mes", "month"],
      ["Lista", "list"],
    ]) {
      await toWeek();
      if (mode === "Día") {
        await events().first().click();
        await card().getByText("Motivo inventado").waitFor();
        await shot("card");
        await card().getByRole("button", { name: "Cerrar" }).click();
        await card().waitFor({ state: "detached" });
      }
      const [day, month] = (await week()).split("/").map(Number);
      await button(mode, agenda()).click();
      if (mode === "Día") {
        await agenda().locator('[data-ui="calendar-mini"]').waitFor();
        await button("Ir a una fecha", agenda()).count();
        const [d, m, y] = (await week()).split("/");
        const pick = agenda().locator(`[data-pick="${y}-${m}-${d}"]`);
        if (!(await pick.count()))
          await agenda().locator('[data-ui="calendar-mini"]').getByRole("button").nth(1).click();
        await pick.click();
      }
      assert.ok(day && month);
      await events().first().waitFor();
      await shot(name);
    }
    // Filtered by who gives it: without them there is nothing.
    await agenda().getByLabel("Nadie Inventado").uncheck();
    await until(async () => (await events().count()) === 0, "nobody is looked at");
    await agenda().getByLabel("Nadie Inventado").check();
    await events().first().waitFor();
  });

  test("it is dragged to another time, and what cannot be goes back", async () => {
    await toWeek();
    const one = events().first();
    await one.scrollIntoViewIfNeeded();
    const was = Number((await row()).starts_at);
    const drag = async (rows) => {
      const box = await one.boundingBox();
      const hour = await agenda()
        .locator("[data-day]")
        .first()
        .evaluate((day) => day.getBoundingClientRect().height / 24);
      const [x, y] = [box.x + box.width / 2, box.y + 6];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + (hour * rows) / 2, { steps: 6 });
      await page.mouse.move(x, y + hour * rows, { steps: 6 });
      await page.mouse.up();
    };
    await drag(1);
    await until(async () => Number((await row()).starts_at) === was + 3_600_000, "an hour later");
    await until(async () => (await agenda().getByRole("alert").count()) === 0, "nothing wrong");
    await page.waitForTimeout(500);
    await drag(-1);
    await until(async () => Number((await row()).starts_at) === was, "back where it was");
  });

  test("one that clashes offers other times, and it is changed and cancelled from the bar", async () => {
    // Somebody takes the time while it is being confirmed.
    await button("Nueva cita").first().click();
    await booking().locator('[data-ui="clinic-finder"] button').filter({ hasText: "Elsa" }).click();
    await booking()
      .getByLabel("Fecha")
      .fill(await week());
    const free = booking().locator('[data-ui="clinic-slots"] label');
    await free.first().click();
    await button("Siguiente", booking()).click();
    await query(
      `insert into clinic_appointment (id, org_id, patient_id, service_id, professional_id,
         starts_at, minutes, status, reason, notes, created_at)
       select 'otra-' || $1, org_id, patient_id, service_id, professional_id,
         starts_at + 1800000, 30, 'booked', '', '', created_at
       from clinic_appointment where org_id = $1`,
      [org],
    );
    await button("Confirmar cita", booking()).click();
    const clash = booking().locator('[data-ui="clinic-clash"]');
    await clash.getByText("Ese profesional ya tiene otra cita a esa hora.").waitFor();
    await shot("clash");
    await clash.getByRole("button").last().click();
    await button("Confirmar cita", booking()).click();
    await booking().waitFor({ state: "detached" });
    await toWeek();
    await until(async () => (await events().count()) === 3, "the three of them");
    await events().first().click();
    await button("Reprogramar", card()).click();
    await booking().getByRole("heading", { name: "Reprogramar cita" }).waitFor();
    await booking().locator('[data-ui="clinic-slots"] label').last().click();
    await button("Siguiente", booking()).click();
    await button("Guardar cambios", booking()).click();
    await booking().waitFor({ state: "detached" });
    await events().last().click();
    await button("Cancelar cita", card()).click();
    await page
      .getByRole("dialog", { name: "Cancelar cita" })
      .getByRole("button", { name: "Cancelar cita" })
      .click();
    await until(async () => (await events().count()) === 2, "its time is free");
    await agenda().getByRole("combobox", { name: "Estado" }).selectOption({ label: "Cancelada" });
    await until(async () => (await events().count()) === 1, "it is there when it is asked for");
    // With the keyboard too: Enter shows it, and from there to its tab.
    await events().first().focus();
    await page.keyboard.press("Enter");
    await button("Abrir", card()).click();
    await page.locator('[data-ui="clinic-appointment"]:visible').waitFor();
    await shot("appointment");
    await section("Citas");
    await agenda().getByRole("combobox", { name: "Estado" }).selectOption("");
  });

  test("they come and are seen, and the patient says it", async () => {
    await query(
      `update clinic_appointment set starts_at = $2::bigint, status = 'booked'
       where id = 'otra-' || $1`,
      [org, Date.now() - 60_000],
    );
    await section("Citas");
    await button("Día", agenda()).click();
    await button("Hoy", agenda()).click();
    await until(async () => (await events().count()) === 1, "the one of today");
    await events().first().click();
    await button("Registrar llegada", card()).click();
    await card().getByText("Llegó").waitFor();
    await button("Marcar como atendida", card()).click();
    await card().getByText("Atendida", { exact: true }).waitFor();
    await button("Ver ficha", card()).click();
    const patient = page.locator('[data-ui="clinic-patient"]:visible');
    await pane("Citas", patient);
    await patient
      .locator('[data-ui="clinic-patient-appointments"]')
      .getByText("Atendida")
      .waitFor();
    await shot("patient");
  });

  test("a tab keeps its draft, what is chosen and where it was; the window asks before closing", async () => {
    await section("Pacientes");
    await tab().locator('[data-ui="clinic-patients"] tbody tr').first().click();
    await section("Citas");
    await button("Nueva cita").first().click();
    await booking().locator('[data-ui="clinic-finder"] button').filter({ hasText: "Elsa" }).click();
    await booking().getByLabel("Duración en minutos").fill("45");
    await section("Pacientes");
    assert.equal(await tab().locator("tbody tr").first().getAttribute("aria-selected"), "true");
    await page.getByRole("tab", { name: "Citas" }).click();
    assert.equal(await booking().getByLabel("Duración en minutos").inputValue(), "45");
    await page.locator('[data-ui="window-close"]').click();
    const sure = page.getByRole("dialog", { name: "¿Salir sin guardar?" });
    await sure.getByRole("button", { name: "Cancelar" }).click();
    assert.ok(await booking().isVisible());
    await button("Cancelar", booking()).click();
    await sure.getByRole("button", { name: "Salir sin guardar" }).click();
  });

  test("on narrow windows nothing is wider than the screen", async () => {
    for (const [width, height] of [
      [360, 740],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      for (const view of ["Día", width < 640 ? "3 días" : "Semana", "Mes", "Lista"]) {
        await button(view, agenda()).click();
        await page.waitForTimeout(300);
        await shot(`${view}-${width}`);
        const extra = await tab().evaluate((one) => one.scrollWidth - one.clientWidth);
        assert.ok(extra <= 1, `${view} ${width}: ${extra}`);
      }
    }
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
