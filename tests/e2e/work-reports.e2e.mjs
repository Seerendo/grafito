/**
 * Reports of the work: what is chosen, the table at once, its templates, and the files that come
 * out of it, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/work-reports.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { extractText } from "unpdf";
import { readXlsx } from "../../src/domain/imports/sheet.ts";
import { openZip } from "../../src/server/imports/zip.ts";
import { base, member, playwright, query, signIn, until, workMenu } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `R${stamp.slice(-6).toUpperCase()}`;
const [org, project, budget] = [randomUUID(), randomUUID(), randomUUID()];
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
    ? of.screenshot({ path: join(process.env.E2E_SHOTS, `ux-${title}.png`) })
    : null;
const go = async (where, of = page) => {
  await of.goto(`${base}/projects${where}`);
  await ui("window-screen", of).waitFor();
};
const template = (name, of = page) =>
  of.getByLabel("Plantilla", { exact: true }).selectOption({ label: name });
/** The table as text, row by row, once it is the one that was asked for. */
const table = (of = page) =>
  ui("report-table", of).evaluate((one) =>
    [...one.rows].map((row) => [...row.cells].map((cell) => cell.textContent.trim())),
  );
const shows = (what, why, of = page) =>
  until(async () => {
    if (!(await ui("report-table", of).count())) return false;
    return what(await table(of));
  }, why);
const total = (rows) => rows.at(-1);
const download = async (name, of = page) => {
  const saved = of.waitForEvent("download");
  await press(of, name);
  const file = await saved;
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
};

before(async () => {
  browser = await playwright.chromium.launch({ channel: "chrome" });
  await query("update app_plugin set enabled = true where id = 'proyectos'");
  await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
  await query(
    `insert into project (id, org_id, name, description, state_id, last_number, created_at, updated_at)
     values ($1, $2, 'Ampliación', '', 'project-active', 9, 0, 0)`,
    [project, org],
  );
  await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    CODE,
    project,
  ]);
  await query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type where id in ('incident', 'task')`,
    [project],
  );
  await query(
    `insert into work_field (id, name, type, options, position) values ($1, $2, 'integer', '{}', 1)`,
    [budget, `Presupuesto ${stamp}`],
  );
  ana = await member(`ra-${stamp}`);
  blas = await member(`rb-${stamp}`);
  for (const [who, role] of [
    [ana, "direccion"],
    [blas, "integrante"],
  ])
    await query(
      `insert into project_member (id, project_id, role_id, user_id, added_at) values ($1, $2, $3, $4, 0)`,
      [randomUUID(), project, role, who.userId],
    );
  for (const [n, type, status, who, priority, due, minutes, cost] of [
    [1, "task", "status-new", ana, "priority-high", "2027-01-20", 60, 100],
    [2, "task", "status-doing", blas, "priority-high", "2027-02-05", 120, 250],
    [3, "task", "status-doing", blas, "priority-low", "2027-02-20", 90, null],
    [4, "incident", "status-new", ana, null, null, null, 50],
  ])
    await query(
      `insert into work_package (id, project_id, number, type_id, title, description, status_id,
         assignee_id, priority_id, end_date, estimated_minutes, fields, position, created_at, updated_at)
       values ($1, $2, $3::int, $4, $5, '', $6, $7, $8, $9, $10, $11::jsonb, $3::int, 0, 0)`,
      [
        `${project}-${n}`,
        project,
        n,
        type,
        `Revisión «${n}»`,
        status,
        who.userId,
        priority,
        due,
        minutes,
        JSON.stringify(cost === null ? {} : { [budget]: cost }),
      ],
    );
  for (const [n, who, day, minutes] of [
    [1, ana, "2027-01-04", 60],
    [2, blas, "2027-01-05", 30],
    [2, blas, "2027-02-02", 90],
  ])
    await query(
      `insert into work_time_entry (id, project_id, package_id, user_id, user_name, spent_on, minutes, kind, state, created_at, updated_at)
       select $1, $2, $3, id, name, $5::date, $6, 'Diseño', 'open', 0, 0 from "user" where id = $4`,
      [randomUUID(), project, `${project}-${n}`, who.userId, day, minutes],
    );
  ({ page } = await signIn(browser, ana));
  ({ page: other } = await signIn(browser, blas));
  for (const one of [page, other]) one.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1440, height: 860 });
  // The switch is kept for 5 s in the server.
  await new Promise((resolve) => setTimeout(resolve, 6000));
});
after(async () => {
  await browser?.close();
  await query("delete from work_time_entry where project_id = $1", [project]);
  await query("delete from work_package where project_id = $1", [project]);
  await query("delete from project where id = $1", [project]);
  await query("delete from work_field where id = $1", [budget]);
  await query("delete from app_org where id = $1", [org]);
  for (const who of [ana, blas]) await query('delete from "user" where id = $1', [who.userId]);
  await query("update app_plugin set enabled = false where id = 'proyectos'");
});

test("rows crossed with columns, with subtotals, and each figure opens its packages", async () => {
  await go(`?project=${CODE}&tab=informes`);
  await shows((rows) => total(rows).at(-1) === "4", "four in all");
  await shot("informe-inicio");
  await template("Paquetes por tipo y prioridad");
  await shows((rows) => total(rows).join() === "Total,,2,2,4", "by type and priority");
  const rows = await table();
  const task = rows.findIndex((row) => row[0] === "Tarea");
  assert.deepEqual(rows[task], ["Tarea", "", "1", "2", "3"], "the subtotal goes over what it adds");
  assert.deepEqual(
    rows.slice(task + 1, task + 3).map((row) => row[1]),
    ["Baja", "Alta"],
    "in the order they were given",
  );
  // One more thing to add up: a field of their own.
  await page.getByLabel("Añadir a Qué se suma").selectOption({ label: `Presupuesto ${stamp}` });
  await shows((all) => total(all).at(-1) === "400", "their own field is added up");
  await shot("informe-cruzado");
  await ui("report-table")
    .getByRole("row", { name: /^Tarea/ })
    .getByRole("button")
    .last()
    .click();
  const behind = page.getByRole("dialog");
  await behind.locator('[data-ui="work-table"]').waitFor();
  assert.equal(await behind.locator("[data-work]").count(), 3);
  await shot("informe-paquetes");
  await page.keyboard.press("Escape");
});

test("the packages of a figure: what it crosses, one beside them, and back to the same", async () => {
  const behind = page.getByRole("dialog", { name: "Paquetes de esa cifra: 2" });
  const chosen = behind.getByRole("list", { name: "Qué se ha elegido" });
  const figure = () =>
    ui("report-table")
      .getByRole("row", { name: new RegExp(blas.login ?? `rb-${stamp}`) })
      .getByRole("button", { name: "2" })
      .first();
  const focused = (place) => place.evaluate((one) => one.contains(document.activeElement));
  for (const [width, height, where] of [
    [1536, 816, "?tab=informes"],
    [768, 640, `?project=${CODE}&tab=informes`],
    [382, 563, `?project=${CODE}&tab=informes`],
  ]) {
    await page.setViewportSize({ width, height });
    await go(where);
    await template("Trabajo por persona y estado");
    await figure().click();
    await behind.locator("[data-work]").first().waitFor();
    for (const text of [/^Asignado: .*rb-/, /^Estado: En curso$/])
      await chosen.getByText(text).waitFor();
    await behind.getByText(/Abiertos/).waitFor();
    await shot(`desglose-${width}`);
    // Its own way out, always in sight, and back to the figure.
    const out = behind.getByRole("button", { name: "Cerrar", exact: true });
    await until(async () => {
      // Once the dialog has finished opening.
      const box = await out.boundingBox();
      return box.width >= 44 && box.height >= 44 && box.y >= 0 && box.x + box.width <= width;
    }, `easy to press at ${width}`);
    await out.click();
    await behind.waitFor({ state: "detached" });
    await until(() => focused(figure()), `the focus goes back to the figure at ${width}`);
    // The detail does not leave the breakdown.
    await page.keyboard.press("Enter");
    const info = behind.getByRole("button", { name: `Detalle de ${CODE}-0002` });
    await info.click();
    const detail = behind.locator('[data-ui="work-detail"]');
    await detail.locator('[data-ui="work-title"]').getByText("Revisión «2»").waitFor();
    assert.equal(await info.isVisible(), width === 1536, "beside, or in its place without room");
    await shot(`desglose-detalle-${width}`);
    await detail.getByRole("button", { name: "Cerrar el detalle" }).click();
    await detail.waitFor({ state: "detached" });
    await until(() => focused(info), `the focus goes back to its row at ${width}`);
    // With Escape, one thing at a time: a list, the detail, and the breakdown.
    for (const from of ["the button", "a field"]) {
      await info.click();
      await detail.locator('[data-ui="work-title"]').waitFor();
      if (from === "a field") {
        const type = detail.locator("label", { hasText: "Prioridad" }).locator("select");
        await type.click();
        await page.waitForTimeout(300);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        assert.ok(await detail.isVisible(), `the list is what closes, at ${width}`);
      }
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "detached" });
      assert.ok(await behind.isVisible(), `the packages stay, from ${from} at ${width}`);
      await until(() => focused(info), `and the focus is in its button, from ${from} at ${width}`);
    }
    await page.keyboard.press("Escape");
    await behind.waitFor({ state: "detached" });
    await until(() => focused(figure()), `the second closes it at ${width}`);
    await page.keyboard.press("Enter");
    await info.waitFor();
    // To its page and back: the same breakdown, over the same report.
    await behind.getByRole("button", { name: "Revisión «2»" }).first().click();
    await behind.waitFor({ state: "detached" });
    await page
      .getByRole("button", { name: /^Volver/ })
      .first()
      .click();
    await chosen.getByText("Estado: En curso").waitFor();
    await until(() => focused(behind.locator(`[data-work="${CODE}-0002"]`)), "at the one opened");
    assert.equal(await behind.locator("[data-work]").count(), 2);
    await page.keyboard.press("Escape");
    await behind.waitFor({ state: "detached" });
    await until(() => focused(figure()), "and to its figure");
  }
  // Who comes another way finds the report alone.
  await page.setViewportSize({ width: 1440, height: 860 });
  await go(`?project=${CODE}&tab=informes`);
  await ui("report-table").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("down to its filters, the heads of the table and the files stay in sight", async () => {
  await page.setViewportSize({ width: 1536, height: 816 });
  await template("Paquetes por tipo y prioridad");
  await shows((rows) => total(rows).join() === "Total,,2,2,4", "two levels in its rows");
  const setup = ui("report-setup");
  const filters = setup.getByRole("button", { name: "Filtros", exact: true });
  const seen = async (one) => {
    const box = await one.boundingBox();
    const at = [box.x + box.width / 2, box.y + box.height / 2];
    return one.evaluate((node, at) => {
      const over = document.elementFromPoint(...at);
      return !!over && (node.contains(over) || over.contains(node));
    }, at);
  };
  await setup.hover();
  await page.mouse.wheel(0, 3000);
  await until(() => seen(filters), "the filters are reached with the wheel");
  await shot("informe-abajo");
  for (const [name, one] of [
    ["the heads", ui("report-table").locator("thead th").first()],
    ["PDF", page.getByRole("button", { name: "PDF", exact: true })],
    ["XLSX", page.getByRole("button", { name: "XLSX", exact: true })],
    ["the total", ui("report-table").locator('[data-row="total"]')],
  ])
    assert.ok(await seen(one), `${name} in sight`);
  await page.setViewportSize({ width: 382, height: 816 });
  await shot("informe-estrecho");
  await page.setViewportSize({ width: 1440, height: 860 });
});

test("the first Escape closes only the list of a field, with what was written kept", async () => {
  await go("?tab=informes");
  const setup = ui("report-setup");
  const form = ui("work-filters");
  const add = page.getByRole("button", { name: "Añadir condición" });
  const isList = (list) => list.evaluate((one) => one === document.activeElement);
  for (const label of ["Campo", "Condición", "Valor"])
    for (const open of ["mouse", "keyboard"]) {
      const what = `${label}, with the ${open}`;
      await setup.getByRole("button", { name: "Filtros", exact: true }).click();
      await form.waitFor();
      const before = await form.getByRole("listitem").count();
      await add.click();
      const list = form.getByLabel(label, { exact: true }).last();
      if (open === "mouse") await list.click();
      else {
        await list.focus();
        await page.keyboard.press("Alt+ArrowDown");
      }
      await page.waitForTimeout(150);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      assert.equal(await form.getByRole("listitem").count(), before + 1, `kept: ${what}`);
      assert.ok(await isList(list), `back to it: ${what}`);
      await page.keyboard.press("Escape");
      await form.waitFor({ state: "detached" });
    }
  // Its options do not touch: what is pointed at is told from the one beside it.
  await setup.getByRole("button", { name: "Filtros", exact: true }).click();
  await add.click();
  const opened = form.getByLabel("Campo", { exact: true }).last();
  await opened.click();
  await page.waitForTimeout(300);
  const gaps = await opened.evaluate((one) => {
    const boxes = [...one.options].map((option) => option.getBoundingClientRect());
    return boxes.slice(1).map((box, at) => Math.round(box.top - boxes[at].bottom));
  });
  assert.ok(gaps.length > 3 && gaps.every((gap) => gap >= 2 && gap <= 6), `apart: ${gaps}`);
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/selector-abierto.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  await form.waitFor({ state: "detached" });
  // One that was opened and left by choosing does not keep the next Escape.
  await setup.getByRole("button", { name: "Filtros", exact: true }).click();
  await add.click();
  const field = form.getByLabel("Campo", { exact: true }).last();
  await field.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  const leaving = page.getByRole("dialog", { name: "¿Salir sin guardar?" });
  await leaving.getByRole("button", { name: "Seguir editando" }).click();
  await leaving.waitFor({ state: "detached" });
  assert.ok(await form.isVisible(), "what was chosen is asked for before it is lost");
  await page.keyboard.press("Escape");
  await leaving.getByRole("button", { name: "Salir sin guardar" }).click();
  await form.waitFor({ state: "detached" });
  await go(`?project=${CODE}&tab=informes`);
});

test("hours by person and month, and only one's own for who does not manage", async () => {
  await template("Horas por persona y mes");
  await shows((rows) => /^3h$/.test(total(rows).at(-1)), "three hours in all");
  assert.equal((await table()).length, 4, "a head, two people and the total");
  await page.getByLabel(/^Cada cuánto: Día de las horas/).selectOption({ label: "Semana" });
  await shows((rows) => rows[0].filter((text) => /^Semana del/.test(text)).length === 2, "by week");
  await shot("informe-horas");
  await go(`?project=${CODE}&tab=informes`, other);
  await template("Horas por persona y mes", other);
  await shows((rows) => /^2h$/.test(total(rows).at(-1)), "only theirs", other);
  await other.getByText("solo cuentan las horas que apuntaste tú").waitFor();
});

test("a template is kept with a name, for the project, and is there for the others", async () => {
  await press(page, "Más opciones");
  await page.getByRole("menuitem", { name: "Guardar como plantilla" }).click();
  await page.getByLabel("Nombre").fill(`Semanal ${stamp}`);
  await page
    .getByLabel("Para quién")
    .or(page.getByRole("dialog").locator("select"))
    .last()
    .selectOption("all");
  await press(page.getByRole("dialog"), "Guardar");
  await page.getByText("Plantilla guardada").waitFor();
  await other.reload();
  await ui("report", other).waitFor();
  await template(`Semanal ${stamp}`, other);
  await shows((rows) => rows[0].some((text) => /^Semana del/.test(text)), "the same one", other);
});

test("to a workbook and to a PDF, as it is seen", async () => {
  await template("Horas estimadas, apuntadas y restantes");
  await shows((rows) => total(rows)[2] === "4", "estimated and logged");
  const sheet = await download("XLSX");
  assert.match(sheet.name, /^Horas estimadas.+Ampliación\.xlsx$/);
  const zip = openZip(sheet.bytes);
  const book = readXlsx(zip);
  const rows = JSON.stringify(book.rows ?? book);
  assert.match(rows, /4\.5/, "270 minutes are 4.5 hours, a number");
  assert.match(rows, /Total/);
  const paper = await download("PDF");
  assert.match(paper.name, /\.pdf$/);
  const { text } = await extractText(new Uint8Array(paper.bytes), { mergePages: true });
  for (const word of ["Ampliación", "Horas apuntadas", "Total", "Página 1 de 1", "4h 30m"])
    assert.ok(text.includes(word), `${word} in: ${text.slice(0, 400)}`);
  if (process.env.E2E_SHOTS) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(process.env.E2E_SHOTS, "informe.pdf"), paper.bytes);
  }
});

test("from a view: the same question, as a list with its properties and groups", async () => {
  await go(`?project=${CODE}&tab=trabajo`);
  await ui("work-table").waitFor();
  await workMenu(page, "Hacer un informe con esto");
  await shows((rows) => rows.some((row) => /^En curso \(2\)$/.test(row[0])), "grouped by state");
  await shows((rows) => rows.some((row) => row.includes("Revisión «3»")), "with its packages");
  await press(page, "Elegir propiedades");
  await page.locator('[data-ui="work-columns"]').getByLabel(`Presupuesto ${stamp}`).click();
  await press(page.getByRole("dialog"), "Aplicar");
  await shows((rows) => total(rows).at(-1) === "400", "added up in its column");
  await shot("informe-lista");
  // A second level.
  await page.getByLabel("Añadir a Agrupar por").selectOption({ label: "Asignado" });
  await shows((rows) => rows.filter((row) => /\(\d\)$/.test(row[0])).length >= 5, "two levels");
});

test("over all the projects, and on a narrow screen", async () => {
  await go("?tab=informes");
  await ui("report-table").waitFor();
  await page.setViewportSize({ width: 382, height: 640 });
  await page.waitForTimeout(300);
  await shot("informe-estrecho");
  const out = await page.evaluate(() => {
    const screen = document.querySelector('[data-ui="window-screen"]');
    return [...screen.querySelectorAll('[data-ui="report"] > *')].filter(
      (one) => one.getBoundingClientRect().right > screen.getBoundingClientRect().right + 1,
    ).length;
  });
  assert.equal(out, 0, "nothing goes out of the screen");
  await press(page, "Qué lleva");
  await ui("report-setup").getByRole("group", { name: "Forma" }).waitFor();
  await shot("informe-estrecho-elegir");
});

test("no page failed", () => assert.deepEqual(errors, []));
