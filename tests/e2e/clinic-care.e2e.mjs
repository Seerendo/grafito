/**
 * Atención médica in the browser: whoever came waits for it, a draft is left and taken up again,
 * what is missing is said where it is, a diagnosis is found in the list, and what ends is in the
 * clinical record, may be printed and is corrected by who did it. Nobody here is a real person.
 *
 * Against the test stack: node --test tests/e2e/clinic-care.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const IDS = ["salud", "salud-admision", "salud-citas", "salud-enfermeria", "salud-consulta"];

describe("clinic care", { timeout: 300_000 }, () => {
  const mark = Date.now().toString(36);
  // The accesses to a patient cannot be deleted, and neither can their organization: it stays.
  const org = `e2emed-${mark}`;
  const errors = [];
  let browser;
  let page;
  let start;
  let listed;
  const tab = () => page.locator('[data-ui="module-tab"]:visible');
  const section = (name) =>
    page.locator('[data-ui="clinic-tree"]').getByRole("button", { name, exact: true }).click();
  const button = (name, box = tab()) => box.getByRole("button", { name, exact: true });
  const form = () => page.locator('[data-ui="clinic-care"]:visible');
  const pane = (name, box = form()) =>
    box.locator('[data-ui="panes"]:visible').getByRole("tab", { name, exact: true }).click();
  const waiting = () => tab().locator('[data-ui="clinic-care-waiting"] tbody tr');
  const rows = () => tab().locator('[data-ui="clinic-care-list"] tbody tr');
  const view = (value) =>
    tab().getByRole("combobox", { name: "Ver", exact: true }).selectOption(value);
  const shot = async (name) => {
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/medica-${name}.png` });
  };
  const pick = async (box, label, name, made = false) => {
    const field = box.getByRole("combobox", { name: label, exact: true });
    await field.click();
    await field.fill(name);
    await page
      .locator('[data-ui="pick"]')
      .getByRole("option", { name: made ? `Crear «${name}»` : name })
      .first()
      .click();
  };

  before(async () => {
    start = await query("select id, enabled from app_plugin where id = any($1)", [IDS]);
    await query("update app_plugin set enabled = true where id = any($1)", [IDS]);
    listed = (await query("select 1 from clinic_code where system = 'icd10' limit 1")).length > 0;
    browser = await playwright.chromium.launch({
      ...(engines.includes("chrome") ? { channel: "chrome" } : {}),
    });
    const dora = await member("e2emed-dora");
    await query("insert into app_org (id, name) values ($1, $1)", [org]);
    await query("insert into app_role (id, name, fixed) values ($1, $1, false)", [org]);
    await query(
      `insert into app_role_permission (role_id, permission_key)
       select $1, permission_key from app_role_permission where role_id = 'miembro'
       union select $1, unnest($2::text[])`,
      [
        org,
        ["clinic.use", "clinic.register", "clinic.manage", "clinic.appoint", "clinic.practise"],
      ],
    );
    await query("update app_user_role set role_id = $2 where user_id = $1", [dora.userId, org]);
    await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [org, dora.userId]);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    page = (await signIn(browser, dora)).page;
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

  test("whoever came and goes straight on waits here", async () => {
    await button("Nuevo paciente").first().click();
    const patient = page.locator('[data-ui="clinic-patient-form"]:visible');
    await patient.getByLabel("Nombres").fill("Elsa");
    await patient.getByLabel("Apellidos").fill("Ficticia");
    await patient.getByLabel("Número").fill("AM1");
    await pane("Datos de nacimiento", patient);
    await patient.getByLabel("Fecha de nacimiento").fill("05/03/1990");
    await button("Guardar", patient).click();
    const page1 = page.locator('[data-ui="clinic-patient"]:visible');
    await page1.waitFor();
    assert.equal(await page1.getByRole("tab", { name: "Historia clínica" }).count(), 0);
    await section("Atención médica");
    await tab().getByText("Nadie espera a que lo atiendan.").waitFor();
    await shot("empty");
    const now = Date.now();
    await section("Catálogos");
    for (const [kind, name] of [
      ["service", "Medicina"],
      ["professional", "Nadie Inventado"],
    ]) {
      await tab().locator(`[data-row="${kind}"]`).dblclick();
      await button("Nuevo").first().click();
      await tab().getByLabel("Nombre").fill(name);
      await button("Guardar").click();
      await tab().locator('[data-ui="clinic-catalog"] tbody tr').getByText(name).waitFor();
      await button("Volver").click();
    }
    await query(
      `insert into clinic_appointment (id, org_id, patient_id, service_id, professional_id,
         starts_at, minutes, status, stage, reason, notes, created_at)
       select $1, $1, p.id, s.id, w.id, $2::bigint, 30, 'arrived', 'ready',
         '', '', $2::bigint
       from clinic_patient p, clinic_service s, clinic_catalog w
       where p.org_id = $1 and s.org_id = $1 and w.org_id = $1 and w.kind = 'professional'
       limit 1`,
      [org, now],
    );
    // Read again, as if the time to look had come.
    await page.reload();
    await section("Atención médica");
    await until(async () => (await waiting().count()) === 1, "waiting");
    await waiting().first().click({ button: "right" });
    for (const name of ["Atender", "Ver ficha", "Historia clínica"])
      await page.getByRole("menu").getByRole("menuitem", { name, exact: true }).waitFor();
    await shot("waiting");
    await page.getByRole("menu").getByRole("menuitem", { name: "Atender", exact: true }).click();
    await form().getByRole("heading", { name: "Elsa Ficticia" }).waitFor();
  });

  test("a draft is left and taken up again", async () => {
    const text = () => form().getByLabel("Motivo de consulta").last();
    await text().fill("Tos inventada");
    await form().getByText("Alergias sin confirmar").waitFor();
    await form().getByLabel("Enfermedad o problema actual").fill("Desde hace tres días.");
    await shot("reason");
    await pane("Antecedentes");
    await button("Añadir alergia", form()).click();
    await button("Guardar borrador", form()).click();
    await form().getByText("Borrador guardado.").waitFor();
    // One that was added and never written is not one; one that is, is of the patient at once.
    await form()
      .getByRole("textbox", { name: /^Antecedente/ })
      .fill("Polen inventado");
    await button("Guardar borrador", form()).click();
    await form().locator('[data-ui="clinic-allergies"]').getByText("Polen inventado").waitFor();
    await shot("background");
    await button("Volver", form()).click();
    await until(
      async () => (await waiting().first().innerText()).includes("e2emed-dora"),
      "who sees them",
    );
    await view("draft");
    await until(async () => (await rows().count()) === 1, "unfinished");
    await rows().first().dblclick();
    await form().getByLabel("Enfermedad o problema actual").waitFor();
    assert.equal(
      await form().getByLabel("Enfermedad o problema actual").inputValue(),
      "Desde hace tres días.",
    );
  });

  test("what is missing is said where it is, and it ends", async () => {
    await button("Finalizar atención", form()).click();
    await form().getByText("Registra al menos un diagnóstico principal.").waitFor();
    await shot("missing");
    if (listed) {
      const [one] = await query(
        "select code, name from clinic_code where system = 'icd10' and length(name) > 8 order by code limit 1",
      );
      await pick(form(), "Añadir un diagnóstico", one.name);
      await form().getByRole("region", { name: one.name }).waitFor();
    } else await pick(form(), "Añadir un diagnóstico", "Resfriado inventado", true);
    await shot("diagnosis");
    await pane("Examen físico");
    await pick(form(), "Añadir un sistema con molestias", "Respiratorio");
    await form()
      .getByRole("textbox", { name: /^Respiratorio/ })
      .fill("Tos");
    await pick(form(), "Añadir lo que se examinó", "Tórax");
    await shot("exam");
    await pane("Signos vitales");
    await button("Registrar signos vitales", form()).click();
    await pane("Resultados");
    await button("Añadir resultado", form()).click();
    await shot("results");
    await pane("Receta");
    await button("Añadir medicamento", form()).click();
    await form().getByLabel("Medicamento, concentración y forma").fill("Jarabe inventado");
    await button("Finalizar atención", form()).click();
    await form().getByText("Revisa lo que está marcado.").waitFor();
    await form().getByLabel("Dosis").fill("5");
    await form().getByLabel("Unidad").fill("ml");
    await pick(form(), "Frecuencia", "8");
    await form().getByLabel("Duración en días").fill("3");
    await form().getByLabel("Cantidad que se entrega").fill("1");
    await shot("prescription");
    await pane("Pedidos");
    await button("Pedir un examen", form()).click();
    await form()
      .getByRole("textbox", { name: /^Examen/ })
      .fill("Examen inventado");
    await button("Pedir una interconsulta o referencia", form()).click();
    await shot("orders");
    await pane("Indicaciones");
    await form().getByLabel("Indicaciones para el paciente").fill("Descansar.");
    await form().getByLabel("Próximo control en días").fill("7");
    await shot("plan");
    await button("Finalizar atención", form()).click();
    await form().waitFor({ state: "detached" });
    await view("waiting");
    await tab().getByText("Nadie espera a que lo atiendan.").waitFor();
    const [{ status }] = await query("select status from clinic_appointment where id = $1", [org]);
    assert.equal(status, "fulfilled");
  });

  test("it is in the record, it is printed, and who did it corrects it", async () => {
    await view("done");
    await until(async () => (await rows().count()) === 1, "done");
    await rows().first().click();
    await button("Historia clínica", tab().locator('[data-ui="module-bar"]:visible')).click();
    const record = page.locator('[data-ui="clinic-record"]:visible');
    await record.getByRole("heading", { name: "Elsa Ficticia" }).waitFor();
    await record.getByText("Polen inventado").first().waitFor();
    await shot("record");
    await record.locator('[data-ui="clinic-patient-care"] tbody tr').first().dblclick();
    await button("Imprimir pedidos", form()).waitFor();
    await page.evaluate(() => {
      window.printed = [];
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes)
          for (const one of addedNodes)
            if (one instanceof HTMLIFrameElement)
              one.addEventListener("load", () => {
                window.printed.push(one.contentDocument?.body.innerText ?? "");
                one.contentWindow.print = () => {};
              });
      }).observe(document.body, { childList: true });
    });
    await button("Imprimir receta", form()).click();
    await until(
      async () => (await page.evaluate(() => window.printed.join())).includes("Jarabe inventado"),
      "printed",
    );
    await form().getByLabel("Enfermedad o problema actual").fill("Desde hace cuatro días.");
    await button("Guardar cambios", form()).click();
    await until(
      async () =>
        (
          await query(
            "select count(*)::int as many from clinic_care_version v join clinic_care c on c.id = v.care_id where c.org_id = $1",
            [org],
          )
        )[0].many >= 4,
      "corrected",
    );
    await shot("done");
  });

  test("without an appointment, and on narrow windows", async () => {
    await section("Atención médica");
    await button("Atender sin cita").first().click();
    await tab().locator('[data-ui="clinic-finder"] button').filter({ hasText: "Elsa" }).click();
    await form().getByText("Alergias: Polen inventado").waitFor();
    for (const [width, height] of [
      [360, 740],
      [768, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      for (const name of ["Motivo de consulta", "Antecedentes", "Diagnóstico", "Receta"]) {
        await pane(name);
        await page.waitForTimeout(150);
        const extra = await form().evaluate((one) => one.scrollWidth - one.clientWidth);
        assert.ok(extra <= 1, `${name} ${width}: ${extra}`);
      }
      await shot(`form-${width}`);
    }
  });

  test("no screen threw an error", () => assert.deepEqual(errors, []));
});
