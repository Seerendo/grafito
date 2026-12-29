/**
 * A report on paper: designed part by part with its sheets in sight, each part alone, and the
 * templates it is kept as, against the local test stack (project grafito-e2e). Not part of
 * `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/paper-reports.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { base, member, playwright, query, signIn, until, workMenu } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `P${stamp.slice(-6).toUpperCase()}`;
const [org, project] = [randomUUID(), randomUUID()];
const errors = [];
let browser;
let ana;
let blas;
let page;
let other;
const ui = (name, of = page) => of.locator(`[data-ui="${name}"]`);
const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
const shot = (title, of = page) =>
  process.env.E2E_SHOTS
    ? of.screenshot({ path: join(process.env.E2E_SHOTS, `paper-${title}.png`) })
    : null;
const go = async (tab, of = page) => {
  await of.goto(`${base}/projects?project=${CODE}&tab=${tab}`);
  await ui("window-screen", of).waitFor();
};
/** The sheets are those of what is chosen now. */
const settled = async (of = page) => {
  await of.waitForTimeout(450);
  await ui("paper", of)
    .getByRole("status")
    .filter({ hasText: /página/ })
    .waitFor();
};
const parts = (of = page) =>
  ui("paper-setup", of)
    .locator("[data-block]")
    .evaluateAll((all) => all.map((one) => one.dataset.kind));
const pdfOf = async (act, of = page) => {
  const [file] = await Promise.all([of.waitForEvent("download"), act()]);
  const bytes = new Uint8Array(await readFile(await file.path()));
  const doc = await getDocumentProxy(bytes.slice());
  const sizes = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const { width, height } = (await doc.getPage(n)).getViewport({ scale: 1 });
    sizes.push(width > height ? "wide" : "tall");
  }
  const { text } = await extractText(bytes, { mergePages: true });
  return { name: file.suggestedFilename(), text: text.replace(/\s+/g, " "), sizes };
};
const inOrder = (text, all) => {
  let from = 0;
  for (const one of all) {
    const at = text.indexOf(one, from);
    assert.ok(at >= 0, `«${one}» after ${from} in: ${text.slice(0, 1500)}`);
    from = at + one.length;
  }
};
const add = (name) =>
  ui("paper-setup").getByLabel("Añadir una parte", { exact: true }).selectOption({ label: name });
const gone = async () =>
  (
    await query(
      `select 1 from app_log where message like 'Exporta %' and actor =
         (select login_name from app_user_role where user_id = $1)`,
      [ana.userId],
    )
  ).length;

before(async () => {
  browser = await playwright.chromium.launch({ channel: "chrome" });
  await query("update app_plugin set enabled = true where id = 'proyectos'");
  await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
  await query(
    `insert into project (id, org_id, name, description, state_id, last_number, created_at, updated_at)
     values ($1, $2, 'Ampliación', 'Para que quepa más.', 'project-active', 9, 0, 0)`,
    [project, org],
  );
  await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    CODE,
    project,
  ]);
  await query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type where id in ('phase', 'task')`,
    [project],
  );
  ana = await member(`pa-${stamp}`);
  blas = await member(`pb-${stamp}`);
  for (const [who, role] of [
    [ana, "direccion"],
    [blas, "integrante"],
  ])
    await query(
      `insert into project_member (id, project_id, role_id, user_id, added_at) values ($1, $2, $3, $4, 0)`,
      [randomUUID(), project, role, who.userId],
    );
  for (const [n, title, status, start, end, level] of [
    [1, "Cimientos", "status-doing", "2027-01-11", "2027-01-22", null],
    [
      2,
      "Estructura con un nombre que no cabe en una columna estrecha",
      "status-new",
      "2027-01-25",
      "2027-03-05",
      null,
    ],
    [3, "Entrega", "status-new", "2027-03-08", "2027-03-12", null],
    [4, "Lo que no sale", "status-new", "2027-02-01", "2027-02-12", "restricted"],
  ])
    await query(
      `insert into work_package (id, project_id, number, type_id, title, description, status_id,
         assignee_id, schedule_mode, start_date, end_date, level, position, created_at, updated_at)
       values ($1, $2, $3::int, 'task', $4, '', $5, $6, 'manual', $7, $8, coalesce($9, 'internal'), $3::int, 0, 0)`,
      [`${project}-${n}`, project, n, title, status, ana.userId, start, end, level],
    );
  ({ page } = await signIn(browser, ana));
  ({ page: other } = await signIn(browser, blas));
  for (const one of [page, other]) one.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1440, height: 900 });
  // The switch is kept for 5 s in the server.
  await new Promise((resolve) => setTimeout(resolve, 6000));
});
after(async () => {
  await browser?.close();
  await query("delete from work_package where project_id = $1", [project]);
  await query("delete from project where id = $1", [project]);
  await query("delete from app_org where id = $1", [org]);
  for (const who of [ana, blas]) await query('delete from "user" where id = $1', [who.userId]);
  await query("update app_plugin set enabled = false where id = 'proyectos'");
});

test("a report is designed part by part, and comes out as it is seen", async () => {
  await go("informes");
  await press(page, "Diseñar un PDF");
  await settled();
  assert.deepEqual(await parts(), ["cover", "facts", "progress", "gantt", "table"]);
  const sheets = ui("paper-preview").locator("[data-sheet]");
  await until(async () => (await sheets.count()) >= 3, "its sheets are there");
  // The sheets are drawn, not only their room.
  await until(
    () =>
      sheets
        .first()
        .locator("canvas")
        .evaluate((one) => {
          const { data } = one.getContext("2d").getImageData(0, 0, one.width, one.height);
          for (let at = 0; at < data.length; at += 4)
            if (data[at + 3] && data[at] < 90) return true;
          return false;
        }),
    "the first sheet has something written",
  );
  await shot("designer");
  // Over a part its whole row lights up, name and buttons, from side to side.
  const row = ui("paper-setup").locator('[data-kind="facts"]');
  await row.getByRole("button", { name: "Datos del proyecto", exact: true }).hover();
  await until(
    () =>
      row.evaluate((one) => {
        const lit = one.firstElementChild;
        const clear = "rgba(0, 0, 0, 0)";
        return (
          getComputedStyle(lit).backgroundColor !== clear &&
          getComputedStyle(lit.firstElementChild).backgroundColor === clear &&
          lit.offsetWidth === one.clientWidth
        );
      }),
    "the whole row lights up",
  );
  await shot("part-hover");
  await row.getByRole("button", { name: "Datos del proyecto", exact: true }).click();
  await shot("part-open");
  await row.getByRole("button", { name: "Datos del proyecto", exact: true }).click();
  const before = await gone();

  await add("Texto");
  const text = ui("paper-setup").locator('[data-kind="text"]');
  await text
    .getByLabel("Texto", { exact: true })
    .fill("Vamos según lo previsto, con un día de más.");
  await text.getByLabel("Título", { exact: true }).fill("Notas de la semana");
  // Up to under the cover: the focus goes with it.
  for (let at = 0; at < 4; at += 1) await press(page, "Subir Notas de la semana");
  assert.deepEqual(await parts(), ["cover", "text", "facts", "progress", "gantt", "table"]);
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest("[data-block]")?.dataset.kind),
    "text",
  );
  await press(page, "Quitar Datos del proyecto");
  await settled();
  assert.equal(await gone(), before, "looking at it is not taking it out");

  const pdf = await pdfOf(() => press(page, "Descargar PDF"));
  assert.equal(pdf.name, "Informe de avance · Ampliación.pdf");
  inOrder(pdf.text, [
    "Informe de avance · Ampliación",
    "Notas de la semana",
    "Vamos según lo previsto, con un día de más.",
    "Avance",
    "Gantt",
    "Cimientos",
    "Paquetes de trabajo",
    "Nuevo (2)",
    "Estructura con un nombre que no cabe en una columna estrecha",
    "En curso (1)",
    "Cimientos",
  ]);
  assert.ok(!pdf.text.includes("Para que quepa más"));
  assert.ok(!pdf.text.includes("Lo que no sale"));
  assert.match(pdf.text, /1 no sale por su clasificación/);
  // The Gantt goes on wide sheets, and the rest does not.
  assert.equal(pdf.sizes[0], "tall");
  assert.ok(pdf.sizes.includes("wide"));
  assert.equal(pdf.sizes.length, await sheets.count());
  assert.ok((await gone()) > before, "taking it out is written down");
});

test("each part has its own settings, and comes out alone", async () => {
  await press(ui("paper-setup"), "Gantt");
  const gantt = ui("paper-setup").locator('[data-kind="gantt"]');
  await gantt.getByLabel("Avance", { exact: true }).check();
  await gantt.getByLabel("Comienzo", { exact: true }).uncheck();
  await gantt.getByLabel("Escala de tiempo").selectOption("day");
  await settled();
  const alone = await pdfOf(() => press(gantt, "Descargar solo esto"));
  assert.equal(alone.name, "Gantt · Ampliación.pdf");
  assert.ok(alone.sizes.length > 1 && alone.sizes.every((one) => one === "wide"));
  assert.ok(alone.text.includes("Avance") && !alone.text.includes("Comienzo"));
  assert.ok(!alone.text.includes("Vamos según lo previsto"));

  await press(ui("paper-setup"), "Paquetes de trabajo");
  const table = ui("paper-setup").locator('[data-kind="table"]');
  await table.getByLabel("Agrupar por").selectOption("");
  await press(table, "Elegir propiedades");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await shot("fields");
  await page.keyboard.press("Escape");
  await table.getByLabel("Hojas").selectOption("landscape");
  await settled();
  const list = await pdfOf(() => press(table, "Descargar solo esto"));
  assert.equal(list.name, "Paquetes de trabajo · Ampliación.pdf");
  assert.deepEqual(list.sizes, ["wide"]);
  inOrder(list.text, [`${CODE}-0001`, "Cimientos", `${CODE}-0003`, "Entrega", "Total (3)"]);
});

test("a design is kept as a template for the whole project, and only who runs it takes it away", async () => {
  await press(ui("paper"), "Más opciones");
  await page.getByRole("menuitem", { name: "Guardar como plantilla" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre").fill(`Mensual ${stamp}`);
  await dialog.locator("select").last().selectOption("all");
  await press(dialog, "Guardar");
  await page.getByText("Plantilla guardada").waitFor();

  await go("informes:pdf", other);
  await ui("paper", other)
    .getByLabel("Plantilla", { exact: true })
    .selectOption({ label: `Mensual ${stamp}` });
  await settled(other);
  assert.deepEqual(await parts(other), ["cover", "text", "progress", "gantt", "table"]);
  await press(ui("paper", other), "Más opciones");
  await other.getByRole("menuitem", { name: "Guardar como plantilla" }).waitFor();
  assert.equal(await other.getByRole("menuitem", { name: "Quitar esta plantilla" }).count(), 0);
  await other.keyboard.press("Escape");
  // Neither among the views of the work nor among the tables.
  await go("trabajo", other);
  assert.equal(await other.getByText(`Mensual ${stamp}`).count(), 0);

  await press(ui("paper"), "Más opciones");
  await page.getByRole("menuitem", { name: "Quitar esta plantilla" }).click();
  await press(page.getByRole("dialog"), "Quitar");
  await until(
    async () =>
      (await query("select 1 from work_view where project_id = $1", [project])).length === 0,
    "the template is gone",
  );
});

test("the Gantt and the list go to a PDF from where they are", async () => {
  await go("gantt");
  const open = async (name) => {
    await press(ui("gantt"), "Imprimir y exportar");
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const gantt = await pdfOf(() => open("Descargar PDF"));
  assert.equal(gantt.name, "Gantt · Ampliación.pdf");
  assert.deepEqual(gantt.sizes, ["wide"]);
  inOrder(gantt.text, ["Gantt · Ampliación", "Cimientos", "Entrega"]);
  assert.ok(!gantt.text.includes("Lo que no sale"));

  await open("Diseñar un informe…");
  await settled();
  assert.deepEqual(await parts(), ["gantt"]);

  await go("trabajo");
  const list = await pdfOf(() => workMenu(page, "Lista en PDF"));
  inOrder(list.text, ["Cimientos", "Estructura con un nombre", "Entrega"]);
  assert.ok(!list.text.includes("Lo que no sale"));
});

test("on a phone it is designed and seen too, and without connection it says so", async () => {
  await page.setViewportSize({ width: 382, height: 780 });
  await go("informes:pdf");
  await settled();
  const wide = await page.evaluate(() => {
    const box = document.querySelector('[data-ui="paper"]');
    return [box.scrollWidth, box.clientWidth];
  });
  assert.ok(wide[0] <= wide[1] + 1, `${wide}`);
  await ui("paper-preview").locator("canvas").first().scrollIntoViewIfNeeded();
  await shot("phone");
  const small = await ui("paper")
    .locator("button:visible, select:visible")
    .evaluateAll((all) =>
      all
        .map((one) => [one.textContent.trim() || one.ariaLabel, one.getBoundingClientRect().height])
        .filter(([, high]) => high < 43.5),
    );
  assert.deepEqual(small, []);

  await page.route("**/_serverFn/**", (route) => route.abort());
  await press(page, "Descargar PDF");
  await page.getByText("No se pudo completar.").first().waitFor();
  await page.unroute("**/_serverFn/**");
  assert.deepEqual(errors, []);
});
