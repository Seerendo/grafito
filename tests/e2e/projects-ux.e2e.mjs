/**
 * How the projects feel in the hand: dialogs that close, filters that explain themselves, a way
 * back to where one was, and pages that use the room there is.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  base,
  hasTab,
  member,
  openTab,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `X${stamp.slice(-6).toUpperCase()}`;
const [org, project, bare] = [randomUUID(), randomUUID(), randomUUID()];
const errors = [];
let browser;
let ana;
let blas;
let page;
let other;
const ui = (name, of = page) => of.locator(`[data-ui="${name}"]`);
const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
const field = (label, of = page) =>
  of
    .locator("label")
    .and(of.locator(`:has(> span:text-is("${label}"))`))
    .locator("input, select, textarea");
const dialog = () => page.getByRole("dialog");
const shot = (title, of = page) =>
  process.env.E2E_SHOTS
    ? of.screenshot({ path: join(process.env.E2E_SHOTS, `ux-${title}.png`) })
    : null;
const go = async (where, of = page) => {
  await of.goto(`${base}/projects${where}`);
  await ui("window-screen", of).waitFor();
};
/** Which elements scroll sideways without being made to: a table or a drawing is. */
const sideways = (of = page) =>
  of.evaluate(() => {
    const screen = document.querySelector('[data-ui="window-screen"]');
    const wide = [screen, ...screen.querySelectorAll("*")].filter((one) => {
      const style = getComputedStyle(one);
      return (
        one.scrollWidth > one.clientWidth + 1 &&
        /auto|scroll/.test(style.overflowX) &&
        !one.matches('[role="treegrid"], [data-ui="tabs-slide"], [data-ui="settings-index"] *') &&
        !one.querySelector(":scope > table") &&
        one.dataset.ui !== "work-board"
      );
    });
    return wide.map((one) => `${one.tagName} ${one.dataset.ui ?? one.className}`);
  });

before(async () => {
  browser = await playwright.chromium.launch({ channel: "chrome" });
  await query("update app_plugin set enabled = true where id = 'proyectos'");
  await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
  for (const [id, name, code] of [
    [project, "Con trabajo", CODE],
    [bare, "Vacío", `${CODE}V`],
  ]) {
    await query(
      `insert into project (id, org_id, name, description, state_id, last_number, created_at, updated_at)
       values ($1, $2, $3, '', 'project-active', 40, 0, 0)`,
      [id, org, name],
    );
    await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
      code,
      id,
    ]);
    await query(
      `insert into project_type (project_id, type_id, flow_id, flow_number)
       select $1, id, flow_id, 1 from work_type where id in ('incident', 'task')`,
      [id],
    );
  }
  ana = await member(`ux-${stamp}`);
  blas = await member(`uy-${stamp}`);
  await query("update app_user_role set role_id = 'admin' where user_id = $1", [ana.userId]);
  for (const id of [project, bare])
    await query(
      `insert into project_member (id, project_id, role_id, user_id, added_at)
       values ($1, $1, 'direccion', $2, 0)`,
      [id, ana.userId],
    );
  // Far from today, so that the plan is not where a calendar would open.
  await query(
    `insert into work_package (id, project_id, number, type_id, title, description, status_id,
       start_date, end_date, position, created_at, updated_at)
     select $1 || '-' || n, $1, n, 'task', 'Paquete ' || n, '',
       case when n <= 30 then 'status-doing' else 'status-new' end,
       case when n = 1 then current_date + 200 end, case when n = 1 then current_date + 204 end,
       n, 0, 0
     from generate_series(1, 36) n`,
    [project],
  );
  ({ page } = await signIn(browser, ana));
  ({ page: other } = await signIn(browser, blas));
  for (const one of [page, other]) one.on("pageerror", (error) => errors.push(String(error)));
  await page.setViewportSize({ width: 1536, height: 816 });
  // The switch is kept for 5 s in the server.
  await new Promise((resolve) => setTimeout(resolve, 6000));
});
after(async () => {
  for (const id of [project, bare]) {
    await query("delete from work_package where project_id = $1", [id]);
    await query("delete from project where id = $1", [id]);
  }
  await query("delete from app_org where id = $1", [org]);
  for (const who of [ana, blas]) await query('delete from "user" where id = $1', [who.userId]);
  await query("update app_plugin set enabled = false where id = 'proyectos'");
  await browser?.close();
});

test("Escape closes the dialog on top, asks for what was written and gives the focus back", async () => {
  await go("");
  await press(page, "Nuevo proyecto");
  await dialog().waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Nuevo proyecto");

  await go("?tab=configuracion:tipos");
  await press(page, "Formulario de Tarea");
  await dialog().waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });

  await openTab(page, "Campos propios");
  await press(page, "Nuevo campo");
  await field("Nombre", dialog()).fill("A medias");
  await page.keyboard.press("Escape");
  await press(dialog().last(), "Seguir editando");
  assert.equal(await field("Nombre", dialog()).inputValue(), "A medias");
  await page.keyboard.press("Escape");
  await press(dialog().last(), "Salir sin guardar");
  await until(async () => (await dialog().count()) === 0, "closed");
});

test("a workflow: the actions stay, the matrix or the drawing, and nothing to publish", async () => {
  await go("?tab=configuracion:flujos");
  await press(ui("work-flows"), "Editar Simple");
  const actions = ui("dialog-actions");
  await actions.waitFor();
  const at = await actions.boundingBox();
  assert.ok(at.y + at.height <= 816, "in sight");
  assert.ok((await dialog().boundingBox()).width > 1300, "as wide as there is");
  await press(actions, "Comprobar");
  await actions.getByText("Flujo válido. Sin cambios para publicar.").waitFor();
  assert.ok(
    (await page.getByRole("button", { name: /^Añadir transición de .+ a .+/ }).count()) > 2,
  );
  await shot("flujo");
  await press(page, "Diagrama");
  await ui("flow-drawing").locator("svg").first().waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
});

test("My tasks with nothing says so, and nothing else; also when narrow", async () => {
  await go("?tab=tareas", other);
  await other.getByText(/^No tienes nada asignado/).waitFor();
  assert.equal(await other.locator("[data-list], [data-moment]").count(), 0);
  await other.setViewportSize({ width: 382, height: 563 });
  assert.deepEqual(await sideways(other), []);
  await shot("tareas-vacia", other);
});

test("a board with a filter: a card that leaves it says where it went, and back is where one was", async () => {
  await go(`?project=${CODE}&tab=trabajo`);
  await press(ui("work-views"), "Tablero");
  await press(ui("work-views"), "Filtros");
  const where = dialog();
  await where.waitFor();
  await page.keyboard.press("Escape");
  await where.waitFor({ state: "detached" });
  // By the address of the state: what a saved view would ask.
  await query(
    `insert into work_view (id, project_id, owner_id, name, kind, query, layout, version, updated_at)
     values ($1, $2, $3, 'En curso', 'board', $4, $5, 1, 0)`,
    [
      `v-${stamp}`,
      project,
      ana.userId,
      JSON.stringify({ where: [{ field: "statusId", op: "is", value: ["status-doing"] }] }),
      JSON.stringify({ group: "statusId", columns: ["ref", "title"] }),
    ],
  );
  await go(`?project=${CODE}&tab=trabajo`);
  await ui("work-views").getByLabel("Vista guardada").selectOption({ label: "En curso" });
  const card = page.locator(`[data-work="${CODE}-0024"]`);
  const more = page.getByRole("button", { name: "Ver más" });
  await card.or(more).first().waitFor();
  if (!(await card.count())) await more.first().click();
  await card.scrollIntoViewIfNeeded();
  const before = await card.boundingBox();
  await card.getByRole("button", { name: "Paquete 24" }).first().click();
  await ui("work-title").waitFor();
  await press(page, "Volver al proyecto");
  await card.waitFor();
  await page.waitForTimeout(600);
  const now = await card.boundingBox();
  assert.ok(Math.abs(now.y - before.y) < 3, `scrolled back: ${before.y} → ${now.y}`);
  assert.ok(await card.evaluate((one) => one.contains(document.activeElement)), "focus");
  assert.equal(
    await ui("work-views").getByLabel("Vista guardada").inputValue(),
    `v-${stamp}`,
    "the same view",
  );

  await page.getByRole("button", { name: `Mover ${CODE}-0024` }).click();
  await page
    .getByRole("menuitem", { name: /En revisión|Terminado|Hecho|Cerrad/ })
    .first()
    .click();
  const gone = ui("work-gone");
  await gone.getByText(/fuera del filtro/).waitFor();
  const said = await gone.boundingBox();
  assert.ok(said.y > 0 && said.y + said.height < 816, "said where one is looking");
  await shot("fuera-del-filtro");
  await press(gone, "Quitar el filtro");
  await gone.waitFor({ state: "detached" });
  const changed = ui("work-view-changed");
  await changed.getByText("Modificada").waitFor();
  await press(changed, "Restablecer");
  await changed.waitFor({ state: "detached" });
});

test("a new package: the actions stay in sight, and the dates are checked in Spanish", async () => {
  await go(`?project=${CODE}V`);
  await press(page, "Nuevo paquete");
  const form = dialog();
  await form.getByLabel("Título").fill("Con fechas");
  await form.getByText("Más datos").click();
  const at = await ui("dialog-actions").boundingBox();
  assert.ok(at.y + at.height <= 816);
  await field("Empieza", form).fill("2027-03-19");
  await field("Termina", form).fill("2027-03-15");
  await press(form, "Crear");
  await form.getByText("Termina antes de empezar: revisa las fechas.").waitFor();
  await shot("paquete");
  await page.keyboard.press("Escape");
  await press(dialog().last(), "Salir sin guardar");
});

test("the plan opens where it is, says what is out of sight and fits", async () => {
  await go(`?project=${CODE}&tab=gantt`);
  const bar = ui("gantt").locator('[data-part="bar"]');
  await bar.first().waitFor();
  await ui("no-calendar").waitFor();
  await press(ui("gantt"), "Hoy");
  await ui("gantt-after").waitFor();
  await shot("gantt-fuera");
  await press(ui("gantt"), "Ajustar al proyecto");
  await ui("gantt-after").waitFor({ state: "detached" });
  await bar.first().waitFor();
  await press(ui("no-calendar"), "Ajustes del proyecto");
  await until(async () => {
    const at = await page.locator('[data-part="calendario"]').boundingBox();
    return at && at.y < 500;
  }, "at the calendar");
  await shot("ajustes");
});

test("the tracker says which types it holds", async () => {
  await go(`?project=${CODE}&tab=tracker`);
  await page.getByText(/^Aquí salen solo estos tipos: Incid/).waitFor();
  await press(page, "Ver todo el trabajo");
  await ui("work-views").waitFor();
  assert.ok(await hasTab(page, "Hallazgos"));
});

test("every page uses the room there is and nothing goes out of it", async () => {
  const pages = [
    ["", "proyectos"],
    ["?tab=tareas", "tareas"],
    ["?tab=vistas", "vistas"],
    ["?tab=tiempo", "tiempo"],
    ["?tab=avisos", "avisos"],
    ["?tab=carga", "carga"],
    ...[
      "papeles",
      "tipos",
      "campos",
      "flujos",
      "listas",
      "calendario",
      "organizaciones",
      "webhooks",
    ].map((one) => [`?tab=configuracion:${one}`, `config-${one}`]),
    ...[
      "resumen",
      "trabajo",
      "plan",
      "gantt",
      "sprints",
      "versiones",
      "tracker",
      "carga",
      "soporte",
      "participantes",
      "historial",
      "reglas",
      "hallazgos",
      "importar",
      "ajustes",
    ].map((one) => [`?project=${CODE}&tab=${one}`, `p-${one}`]),
    [`?work=${CODE}-0001`, "paquete"],
  ];
  const wrong = [];
  for (const [width, height] of [
    [1536, 816],
    [1090, 760],
    [768, 900],
    [382, 640],
  ]) {
    await page.setViewportSize({ width, height });
    for (const [where, name] of pages) {
      await go(where);
      await page.waitForTimeout(900);
      const wide = await sideways();
      if (wide.length) wrong.push(`${name} at ${width}: ${wide.join(", ")}`);
      if (width === 1536) {
        const used = await page.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          const body = [...screen.children].at(-1);
          const first = body.firstElementChild;
          return first ? first.getBoundingClientRect().width / body.clientWidth : 0;
        });
        if (used < 0.9) wrong.push(`${name}: uses ${Math.round(used * 100)} %`);
      }
      await shot(`${width}-${name}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// It opens another window, that stays.
test("the settings of the projects are in the administration too", async () => {
  await page.goto(`${base}/admin`);
  const panes = ui("panes").filter({ hasText: "Extensiones" });
  await panes.getByRole("button", { name: "Proyectos", exact: true }).first().click();
  await panes.getByRole("button", { name: "Campos propios", exact: true }).first().click();
  await ui("work-fields").waitFor();
  await shot("administracion");
});

test("no page failed", () => assert.deepEqual(errors, []));
