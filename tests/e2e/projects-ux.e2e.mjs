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
  openPart,
  openTab,
  openView,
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
const pane = (kind, of = page) => ui("window", of).and(of.locator(`[data-kind="${kind}"]`));
/** Close a window that is behind, or that came back with the page. */
const shut = async (kind, of) => {
  const one = pane(kind, of);
  if (!(await one.count())) return;
  await one
    .getByRole("button", { name: "Cerrar ventana", exact: true })
    .evaluate((button) => button.click());
  await one.waitFor({ state: "detached" });
};
const go = async (where, of = page) => {
  await of.goto(`${base}/projects${where}`);
  if (where.startsWith("?tab=configuracion")) {
    // The settings are in the administration, whose window comes to the front.
    await pane("admin", of).locator('[data-ui="project-config"]').waitFor();
    await shut("projects", of);
  } else {
    await pane("projects", of).waitFor();
    await shut("admin", of);
  }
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
        !one.matches('[role="treegrid"], [data-ui="settings-index"] *') &&
        !one.querySelector(":scope > table") &&
        one.dataset.ui !== "work-board"
      );
    });
    return wide.map((one) => `${one.tagName} ${one.dataset.ui ?? one.className}`);
  });

/**
 * Boxes whose corners are not those of the one they fill: a square one that comes out of a rounded
 * frame, or a rounded one inside a square frame. Also what is only painted under the pointer.
 */
const corners = (of = page) =>
  of.evaluate(() => {
    const screen = document.querySelector('[data-ui="window-screen"]');
    const painted = (one, style) =>
      !/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(style.backgroundColor) ||
      parseFloat(style.borderTopWidth) + parseFloat(style.borderLeftWidth) > 1;
    const SIDES = [
      ["TopLeft", "left", "top"],
      ["TopRight", "right", "top"],
      ["BottomLeft", "left", "bottom"],
      ["BottomRight", "right", "bottom"],
    ];
    const found = new Set();
    for (const one of screen.querySelectorAll("*")) {
      if (one.closest("svg, [aria-hidden=true]")) continue;
      const style = getComputedStyle(one);
      const box = one.getBoundingClientRect();
      if (box.width < 12 || box.height < 12) continue;
      if (!painted(one, style) && !/hover:bg/.test(String(one.className))) continue;
      for (const [corner, x, y] of SIDES) {
        const own = Math.min(parseFloat(style[`border${corner}Radius`]), box.height / 2);
        let clipped = false;
        for (let at = one.parentElement; at && at !== screen; at = at.parentElement) {
          const frame = getComputedStyle(at);
          const edge = at.getBoundingClientRect();
          const near = (side) => Math.abs(edge[side] - box[side]) <= 3;
          const clips = frame.overflowX !== "visible" && frame.overflowY !== "visible";
          // As wide as its frame, or in its corner.
          if (!(near("left") && near("right")) && !(near(x) && near(y))) break;
          if (!painted(at, frame)) {
            clipped ||= clips;
            continue;
          }
          // Half way down it is a band: its sides are straight.
          const radius = near(x) && near(y) ? parseFloat(frame[`border${corner}Radius`]) : 0;
          if (radius - own > 4 && !clips && !clipped) found.add(`square ${say(one)} in ${say(at)}`);
          if (own - radius > 4) found.add(`rounded ${say(one)} in ${say(at)}`);
          break;
        }
      }
    }
    function say(one) {
      const text = (one.getAttribute("aria-label") ?? one.textContent).trim().slice(0, 24);
      return `${one.tagName.toLowerCase()} «${text}»`;
    }
    return [...found];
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

  await go("?tab=configuracion:campos");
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
  const cells = await page
    .locator('[data-ui="flow-editor"] table [role="group"]')
    .evaluateAll((all) =>
      all.reduce((sum, one) => sum + one.querySelectorAll("button").length - 1, 0),
    );
  await press(page, "Diagrama");
  const states = ui("flow-drawing").locator("[data-status]");
  await states.first().waitFor();
  await page.waitForTimeout(400);
  assert.equal(await ui("flow-drawing").locator("[data-transition]").count(), cells, "the matrix");
  /** The states that are whole inside the drawing. */
  const inside = () =>
    ui("flow-drawing").evaluate((one) => {
      const box = one.querySelector("svg[data-scale]").getBoundingClientRect();
      return [...one.querySelectorAll("[data-status]")]
        .filter((state) => {
          const at = state.getBoundingClientRect();
          return (
            at.left >= box.left - 2 &&
            at.right <= box.right + 2 &&
            at.top >= box.top - 2 &&
            at.bottom <= box.bottom + 2
          );
        })
        .map((state) => state.textContent);
    });
  const zoom = (name) => ui("drawing-board").getByRole("button", { name, exact: true });
  const all = await states.count();
  for (const [width, height] of [
    [1536, 816],
    [1024, 640],
    // A browser at 150%.
    [1024, 486],
    [382, 640],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(500);
    if (width > 382) {
      // As it is left by the new size, without touching anything: lines and names too.
      const out = await ui("flow-drawing").evaluate((one) => {
        const box = one.querySelector("svg[data-scale]").getBoundingClientRect();
        return [...one.querySelectorAll("[data-pair], [data-status], [data-transition]")].filter(
          (piece) => {
            const at = piece.getBoundingClientRect();
            return at.top < box.top - 1 || at.bottom > box.bottom + 1 || at.left < box.left - 1;
          },
        ).length;
      });
      const scale = Number(
        await ui("flow-drawing").locator("svg[data-scale]").getAttribute("data-scale"),
      );
      await shot(`flujo-diagrama-${width}x${height}`);
      assert.equal(out, 0, `nothing cut at ${width}x${height}`);
      assert.ok(scale >= 0.7, `it can be read at ${width}x${height}: ${scale}`);
    }
    await zoom("Ajustar todo").click();
    assert.equal((await inside()).length, all, `all of it at ${width}`);
    await shot(`flujo-diagrama-${width}`);
    const board = await ui("drawing-board").boundingBox();
    const [top, foot] = [await dialog().boundingBox(), await actions.boundingBox()];
    assert.ok(board.y > top.y && board.y + board.height <= foot.y + 1, `whole at ${width}`);
    for (let turn = 0; turn < 3; turn += 1) await zoom("Acercar").click();
    assert.ok((await inside()).length > 0, `a state in sight at ${width}`);
    await shot(`flujo-ampliado-${width}`);
    await zoom("Ajustar todo").click();
  }
  await page.setViewportSize({ width: 1536, height: 816 });
  await states.filter({ hasText: "En curso" }).click();
  await ui("flow-state").getByText("Llega desde:").waitFor();
  await shot("flujo-elegido");
  await press(page, "Nombre, inicio y estados · 5 estados · empieza en Nuevo");
  await field("Nombre", dialog()).waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
});

test("My tasks with nothing says so, and nothing else; also when narrow", async () => {
  await go("?tab=tareas", other);
  // Without a project there is nothing to be given yet: it says where to begin.
  await other.locator('[data-ui="no-projects"]').waitFor();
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
  await openView(page, "En curso");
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
    await ui("work-panel").locator('[aria-pressed="true"]').textContent(),
    "En curso",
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
  const changed = ui("work-views").getByRole("button", { name: "Modificada" });
  await changed.focus();
  // The page goes to it, and what scrolls closes a menu.
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await until(
    () => page.evaluate(() => document.activeElement?.textContent === "Restablecer"),
    "in the menu",
  );
  await page.keyboard.press("Escape");
  assert.match(
    await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300) ?? ""),
    /^<button.+aria-expanded="false"/,
    "back to its button",
  );

  // On a phone, with all of that, the board is in sight.
  await page.setViewportSize({ width: 382, height: 563 });
  await page.waitForTimeout(500);
  const board = await ui("work-board").boundingBox();
  assert.ok(board.y < 300, `the columns begin at ${board.y}`);
  assert.equal(await ui("work-tools").isVisible(), false, "what filters is folded");
  await press(ui("work-views"), "Buscar y filtrar");
  for (const label of ["Vista guardada", "Qué paquetes ver", "Columnas por"])
    assert.ok((await ui("work-views").getByLabel(label).boundingBox()).width >= 120, label);
  await shot("382-modificada");
  await press(ui("work-views"), "Más opciones");
  for (const name of ["Datos de las tarjetas", "Papelera de paquetes", "Quitar esta vista"])
    await page.getByRole("menuitem", { name, exact: true }).waitFor();
  await shot("382-opciones");
  await page.keyboard.press("Escape");
  await press(ui("work-views"), "Buscar y filtrar");
  await page.setViewportSize({ width: 1536, height: 816 });
  await changed.click();
  await page.getByRole("menuitem", { name: "Restablecer" }).click();
  await changed.waitFor({ state: "detached" });
});

test("a new package: the actions stay in sight, and the dates are checked in Spanish", async () => {
  await go(`?project=${CODE}V&tab=trabajo`);
  await press(page, "Nuevo paquete");
  const form = dialog();
  await form.getByLabel("Título").fill("Con fechas");
  await form.getByText("Más datos").click();
  const at = await ui("dialog-actions").boundingBox();
  assert.ok(at.y + at.height <= 816);
  const place = async (label) => field(label, form).boundingBox();
  for (const label of ["Asignado", "Prioridad", "Empieza", "Termina"]) {
    const here = await place(label);
    assert.ok(here.y + here.height <= at.y, `${label} in sight without moving`);
  }
  assert.equal((await place("Empieza")).y, (await place("Termina")).y, "side by side");
  await shot("paquete-columnas");
  await page.setViewportSize({ width: 382, height: 640 });
  assert.ok((await place("Termina")).y > (await place("Empieza")).y, "one under the other");
  await shot("paquete-columnas-382");
  await page.setViewportSize({ width: 1536, height: 816 });
  await field("Empieza", form).fill("2027-03-19");
  await field("Termina", form).fill("2027-03-15");
  await press(form, "Crear");
  await form.getByText("Termina antes de empezar: revisa las fechas.").waitFor();
  await shot("paquete");
  await page.keyboard.press("Escape");
  await press(dialog().last(), "Salir sin guardar");
});

test("a project with nothing says where to start, to each one what they may do", async () => {
  await go(`?project=${CODE}V`);
  const steps = ui("first-steps");
  await steps.waitFor();
  assert.equal(await ui("work-counts").count(), 0, "no figures of nothing");
  await shot("primeros-pasos");
  await press(steps, "Crear la primera tarea o incidencia");
  await dialog()
    .getByText(/^Un paquete es algo por hacer/)
    .waitFor();
  await page.keyboard.press("Escape");
  await steps.getByRole("button", { name: /^Decir qué días se trabaja/ }).click();
  await page.locator('[data-part="calendario"]').waitFor();
  await go(`?project=${CODE}V`);
  await press(page, "Escribirlo en Ajustes");
  await page.locator('[data-part="datos"]').waitFor();
  const guest = randomUUID();
  await query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     select $1, $2, id, $3, 0 from project_role where level = 1 limit 1`,
    [guest, bare, blas.userId],
  );
  await go(`?project=${CODE}V`, other);
  await ui("first-steps", other).getByText("Lo crean quienes trabajan en el proyecto.").waitFor();
  assert.equal(await ui("first-steps", other).getByRole("button").count(), 0);
  assert.equal(await other.getByRole("button", { name: "Escribirlo en Ajustes" }).count(), 0);
  await query("delete from project_member where id = $1", [guest]);
  await query("update project set archived_at = 1 where id = $1", [bare]);
  await go(`?project=${CODE}V`);
  await steps.getByText("Se archivó sin ningún paquete de trabajo.").waitFor();
  assert.equal(await steps.getByRole("button").count(), 0);
  await query("update project set archived_at = null where id = $1", [bare]);
  await go(`?project=${CODE}`);
  await ui("work-counts").waitFor();
});

test("the relations are read at any size, with their tools in sight and the ties named", async () => {
  for (const [width, height] of [
    [1536, 816],
    [382, 640],
  ]) {
    await page.setViewportSize({ width, height });
    await go(`?graph=project:${bare}`);
    const board = ui("drawing-board");
    // The copy goes by itself, some seconds behind.
    await until(
      async () => {
        if ((await page.locator("[data-node]").count()) > 1) return true;
        await page.waitForTimeout(2500);
        await go(`?graph=project:${bare}`);
        await page.waitForTimeout(800);
        return false;
      },
      "two of them",
      60_000,
    );
    await page.waitForTimeout(500);
    const read = () =>
      board.evaluate((one) => {
        const scale = Number(one.querySelector("svg[data-scale]").dataset.scale);
        return [...one.querySelectorAll("svg[data-scale] text")].map(
          (text) => Number(text.getAttribute("font-size")) * scale,
        );
      });
    for (const name of [null, "Ajustar todo"]) {
      if (name) await board.getByRole("button", { name, exact: true }).click();
      assert.ok(
        (await read()).every((size) => size >= 11),
        `read at ${width}: ${await read()}`,
      );
      for (const node of await page.locator("[data-node]").all()) {
        const at = await node.boundingBox();
        assert.ok(at.width >= 43 && at.height >= 43, `pressed at ${width}`);
        await inSight(node, `in sight at ${width}`);
      }
    }
    await inSight(board, `the whole of it at ${width}`);
    assert.ok((await board.locator("[data-tie]").count()) > 0, "its tie, named");
    await shot(`relaciones-${width}`);
    const person = page.locator('[data-node^="person:"]').first();
    await person.click();
    if (width < 640) await press(board, "Ver detalle");
    const detail = ui("around-detail");
    await detail.getByText(/^Suma al dibujo sus proyectos/).waitFor();
    await inSight(detail.getByRole("heading").first(), `its detail at ${width}`);
    await shot(`relaciones-detalle-${width}`);
    await press(detail, "Añadir sus relaciones");
    await page
      .getByText(/al dibujo\.$|ya en el dibujo/)
      .first()
      .waitFor();
  }
  await page.setViewportSize({ width: 1536, height: 816 });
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

/** The window of the desktop, by its corner, to that size inside. */
async function windowTo(width, height) {
  const screen = await ui("window-screen").boundingBox();
  const grip = await ui("window-resize").boundingBox();
  const [x, y] = [grip.x + 8, grip.y + 8];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + width - screen.width, y + height - screen.height, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}

test("the diagram has room for its rows however short the window is", async () => {
  await query("update project set name = $2 where id = $1", [
    bare,
    "Un proyecto archivado con un nombre bastante largo",
  ]);
  await query(
    `insert into work_package (id, project_id, number, type_id, title, description, status_id,
       start_date, end_date, position, created_at, updated_at)
     values ($1, $1, 1, 'task', 'La única', '', 'status-new', '2027-03-15', '2027-03-19', 1, 0, 0)`,
    [bare],
  );
  const plan = ui("gantt");
  const grid = plan.getByRole("treegrid");
  for (const archived of [true, false]) {
    await query("update project set archived_at = $2 where id = $1", [bare, archived ? 1 : null]);
    for (const [width, height] of [
      [382, 563],
      [382, 420],
      [768, 420],
      [1000, 420],
    ]) {
      // A window of that size in a big screen: what measures the screen is wrong here.
      await go(`?project=${CODE}V&tab=gantt`);
      const restore = page.locator("[data-window]").getByRole("button", { name: "Restaurar" });
      // It is remembered between visits.
      if (await restore.count()) await restore.first().click();
      await page.waitForTimeout(400);
      await windowTo(width, height);
      const now = await ui("window-screen").boundingBox();
      const where = `${archived ? "archived" : "active"} at ${width}×${height}`;
      assert.ok(
        Math.abs(now.width - width) < 6 && Math.abs(now.height - height) < 6,
        `${where}: it is ${now.width}×${now.height}`,
      );
      const name = `gantt-${width}-${height}-${archived ? "archivado" : "activo"}`;
      if (width < 640) {
        await shot(`${name}-lista`);
        await press(plan, "Ver el diagrama");
      } else await grid.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await shot(name);
      const at = await grid.boundingBox();
      assert.ok(at.height >= 48 + 36 * 4, `four rows under the dates, ${where}: ${at.height}`);
      assert.deepEqual(await lost(), [], where);
      if (width < 640) {
        // With no more than that press.
        await inSight(places(), `tabs, ${where}`);
        await inSight(plan.getByRole("button", { name: "Hoy", exact: true }), `tools, ${where}`);
        await inSight(plan.locator('[role="row"][data-row="0"]'), `the row, ${where}`);
        await inSight(plan.locator('[data-part="bar"]').first(), `the bar, ${where}`);
      }
      if (width < 640) {
        await press(plan, "Más opciones");
        await page.getByRole("menuitem", { name: "Ajustar al proyecto" }).click();
      } else await press(plan, "Ajustar al proyecto");
      await plan.locator('[data-part="bar"]').first().waitFor();
      // Over the drawing, the wheel still takes to what is above it.
      await grid.hover({ position: { x: 60, y: 90 } });
      await page.mouse.wheel(0, -3000);
      await until(
        () =>
          plan.evaluate((one) => {
            for (let up = one; up; up = up.parentElement)
              if (getComputedStyle(up).overflowY === "auto") return up.scrollTop === 0;
          }),
        `back at the top, ${where}`,
      );
      const notice = ui("no-calendar");
      const fold = notice.getByRole("button", { name: /^Sin calendario laboral/ });
      const open = (await fold.getAttribute("aria-expanded")) === "true";
      assert.equal(open, width >= 640, `folded only when narrow, ${where}`);
      await fold.click();
      assert.equal(await fold.getAttribute("aria-expanded"), String(!open), where);
      assert.equal(await notice.getByText(/^Las fechas escritas a mano/).count(), open ? 0 : 1);
      await fold.click();
    }
  }
  // As it was, for those that follow.
  await page.locator("[data-window]").getByRole("button", { name: "Maximizar" }).first().click();
  await query("delete from work_package where project_id = $1", [bare]);
  await query("update project set name = 'Vacío' where id = $1", [bare]);
});

test("the narrow plan: to the drawing and back, what the list leaves out, and whole titles", async () => {
  const long =
    "Levantamiento de información de los establecimientos de salud de la zona norte y su validación con las coordinaciones";
  await query(
    `insert into work_package (id, project_id, parent_id, number, type_id, title, description, status_id,
       start_date, end_date, progress, position, created_at, updated_at)
     select $1 || n, $1, case when up is null then null else $1 || up end, n, 'task', title, '', 'status-new',
       start::date, finish::date, progress, n, 0, 0
     from (values (1, null, 'Fase de análisis', null, null, 0),
       (2, 1, 'Diagnóstico', null, null, 0),
       (3, 2, $2, '2027-03-15', '2027-03-26', 40),
       (4, 2, 'Acta firmada', null, null, 100)) as t(n, up, title, start, finish, progress)`,
    [bare, long],
  );
  const plan = ui("gantt");
  const list = plan.getByRole("list", { name: /^Diagrama de/ });
  const grid = plan.getByRole("treegrid");
  const inside = async (place, what) => {
    const [at, screen] = [await place.boundingBox(), await ui("window-screen").boundingBox()];
    assert.ok(
      at && at.x >= screen.x && at.x + at.width <= screen.x + screen.width && at.height >= 32,
      `${what}: ${JSON.stringify(at)} in ${JSON.stringify(screen)}`,
    );
    // Nothing is over it.
    assert.ok(
      await place.evaluate((one) => {
        const box = one.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return one === top || one.contains(top);
      }),
      `${what}, covered`,
    );
  };
  try {
    for (const width of [360, 382, 485]) {
      await go(`?project=${CODE}V&tab=gantt`);
      const restore = page.locator("[data-window]").getByRole("button", { name: "Restaurar" });
      if (await restore.count()) await restore.first().click();
      await page.waitForTimeout(400);
      await windowTo(width, 563);
      const now = await ui("window-screen").boundingBox();
      assert.ok(Math.abs(now.width - width) < 6, `${width}: it is ${now.width}`);

      // What is left out is said, and what each one is inside of.
      const scope = ui("gantt-scope");
      await scope.getByText("2 de 4 paquetes").waitFor();
      assert.equal(await list.getByRole("listitem").count(), 2);
      assert.equal(await list.getByText(`Dentro de ${CODE}V-0002 Diagnóstico`).count(), 2);
      // How long and how far are told apart, and without dates there is no bar.
      const going = list.getByRole("listitem").filter({ hasText: "Levantamiento" });
      const done = list.getByRole("listitem").filter({ hasText: "Acta firmada" });
      await going.getByText("Avance: 40 % · Duración: 12 días naturales").waitFor();
      const [length, filled] = await Promise.all(
        ["length", "progress"].map((part) =>
          going.locator(`[data-part="${part}"]`).evaluate((one) => one.clientWidth),
        ),
      );
      assert.ok(Math.abs(filled / length - 0.4) < 0.05, `filled ${filled} of ${length}`);
      await done.getByText("Sin fechas").waitFor();
      await done.getByText("Avance: 100 %").waitFor();
      assert.equal(await done.locator('[data-part="length"]').count(), 0);
      await shot(`gantt-estrecho-${width}-lista`);
      await press(scope, "Jerarquía");
      assert.deepEqual(
        await list
          .getByRole("listitem")
          .evaluateAll((all) => all.map((one) => Number(one.dataset.level))),
        [1, 2, 3, 3],
      );
      await shot(`gantt-estrecho-${width}-jerarquia`);
      await press(list, "Lo que hay dentro de Diagnóstico");
      await until(async () => (await list.getByRole("listitem").count()) === 2, "folded");
      await press(list, "Lo que hay dentro de Diagnóstico");

      // There and back, twice, always with the same button in the same place.
      for (const time of [1, 2]) {
        const there = plan.getByRole("button", { name: "Ver el diagrama", exact: true });
        await inside(there, `to the drawing at ${width}, ${time}`);
        const was = await there.boundingBox();
        await there.click();
        await grid.waitFor();
        const back = plan.getByRole("button", { name: "Ver la lista", exact: true });
        await page.waitForTimeout(300);
        await inside(back, `to the list at ${width}, ${time}`);
        assert.ok(Math.abs((await back.boundingBox()).x - was.x) < 2, "in the same place");
        for (const name of ["Hoy", "Más opciones"])
          await inside(plan.getByRole("button", { name, exact: true }), `${name} at ${width}`);
        await inside(plan.getByLabel("Escala de tiempo"), `the scale at ${width}`);
        if (time === 1) {
          // A press on the row says its whole title, without opening it.
          await grid.locator('[role="row"][data-row="2"]').click({ position: { x: 80, y: 18 } });
          const chosen = ui("gantt-chosen");
          const title = chosen.getByText(long);
          await title.waitFor();
          assert.ok(
            await title.evaluate((one) => one.scrollWidth <= one.clientWidth + 1),
            "the whole title",
          );
          const seen = await title.boundingBox();
          const screen = await ui("window-screen").boundingBox();
          assert.ok(seen.y + seen.height <= screen.y + screen.height, "in sight");
          await chosen.getByText("Avance: 40 %").waitFor();
          await shot(`gantt-estrecho-${width}-diagrama`);
          await press(plan, "Más opciones");
          await page.getByRole("menuitem", { name: "Ajustar al proyecto" }).waitFor();
          await page.keyboard.press("Escape");
        }
        await back.click();
        await list.waitFor();
      }
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1));
    }
  } finally {
    const grow = page.locator("[data-window]").getByRole("button", { name: "Maximizar" });
    if (await grow.count()) await grow.first().click();
    await query("delete from work_package where project_id = $1", [bare]);
  }
});

/** The tabs of a project, laid out: each one whole, one after another and inside the window. */
const tabsFit = async (where) => {
  // After the window has come back from the taskbar.
  await page.waitForTimeout(700);
  const { wide, boxes } = await pane("projects")
    .locator('[data-ui="project-tabs"]:visible')
    .evaluate((nav) => ({
      wide: nav.getBoundingClientRect().right,
      boxes: [...nav.querySelectorAll("button")].map((one) => {
        const { left, right } = one.getBoundingClientRect();
        return { name: one.textContent, left, right, cut: one.scrollWidth - one.clientWidth };
      }),
    }));
  assert.ok(boxes.length >= 3, `${where}: ${JSON.stringify(boxes)}`);
  boxes.forEach((one, at) => {
    assert.ok(one.cut <= 1, `${where}: «${one.name}» is cut`);
    assert.ok(one.right <= wide + 1, `${where}: «${one.name}» goes out`);
    if (at) assert.ok(one.left >= boxes[at - 1].right - 1, `${where}: «${one.name}» is over`);
  });
};

test("a package of the calendar opens in the window of the projects that was there, and its tabs fit", async () => {
  await query(
    `insert into work_package (id, project_id, number, type_id, title, description, status_id,
       assignee_id, start_date, end_date, position, created_at, updated_at)
     values ($1, $1, 4, 'task', 'Hija del calendario', '', 'status-new', $2, '2027-03-23', '2027-03-23', 1, 0, 0)`,
    [bare, ana.userId],
  );
  const projects = pane("projects");
  const calendar = pane("calendar");
  const tab = (one) =>
    one.getAttribute("data-window").then((id) => page.locator(`[data-window-tab="${id}"]`).click());
  const fromCalendar = async () => {
    await calendar.locator('[data-event="Hija del calendario"]:visible').first().click();
    await press(ui("work-date"), "Abrir el paquete");
    await projects.locator('[data-ui="work-title"]').getByText("Hija del calendario").waitFor();
    assert.ok(await projects.isVisible());
  };
  try {
    await go(`?project=${CODE}V&tab=trabajo`);
    const restore = projects.getByRole("button", { name: "Restaurar" });
    if (await restore.count()) await restore.first().click();
    await page.waitForTimeout(400);
    await windowTo(485, 563);
    await tabsFit("as it was");

    // Minimized, and the page read again: it is drawn for the first time as it comes back.
    await projects.getByRole("button", { name: "Minimizar" }).click();
    await page.waitForTimeout(700);
    await page.goto(`${base}/calendar?view=month&date=2027-03-23`);
    await calendar.waitFor();
    await fromCalendar();

    for (const how of ["minimized", "behind"]) {
      // Back in the list of the project, by its own way.
      await press(projects, "Volver al proyecto");
      const places = projects.locator('[data-ui="project-tabs"]:visible');
      await places.waitFor();
      await tabsFit(`from the package, ${how}`);
      if (how === "minimized") await projects.getByRole("button", { name: "Minimizar" }).click();
      await page.waitForTimeout(700);
      if (how === "behind") await tab(calendar);
      await fromCalendar();
      await shot(`calendario-abre-${how}`);
    }

    // From the taskbar it comes back as it was, with its tabs measured again.
    await press(projects, "Volver al proyecto");
    for (const time of [1, 2]) {
      await projects.getByRole("button", { name: "Minimizar" }).click();
      await page.waitForTimeout(700);
      await tab(projects);
      await tabsFit(`restored, ${time}`);
    }
    await shot("pestanas-restauradas");
  } finally {
    await shut("calendar", page);
    const grow = projects.getByRole("button", { name: "Maximizar" });
    if (await grow.count()) await grow.first().click();
    await query("delete from work_package where project_id = $1", [bare]);
  }
});

/** What is moved though nobody can move it back: boxes that hide what goes out of them. */
const lost = () =>
  page.evaluate(() => {
    const out = [];
    for (
      let one = document.querySelector('[data-ui="window-screen"]');
      one;
      one = one.parentElement
    )
      if (one.scrollTop) out.push(`${one.tagName} ${one.dataset.ui ?? one.className}`);
    return out;
  });
const places = () =>
  page.locator('[data-ui="project-tabs"]:visible, [data-ui="project-menu"]:visible').first();
const inSight = async (place, what) => {
  const [at, screen] = [await place.boundingBox(), await ui("window-screen").boundingBox()];
  assert.ok(at && at.y >= screen.y - 1 && at.y + at.height <= screen.y + screen.height + 1, what);
};

test("the index of the settings moves only what is under the tabs", async () => {
  for (const archived of [true, false]) {
    await query("update project set archived_at = $2 where id = $1", [
      project,
      archived ? 1 : null,
    ]);
    for (const [width, height, restored] of [
      [382, 640],
      [768, 640],
      [1536, 816],
      [1536, 816, true],
    ]) {
      await page.setViewportSize({ width: 382, height });
      await go(`?project=${CODE}`);
      await openTab(page, "Ajustes");
      const index = ui("settings-index").getByRole("button");
      await index.first().waitFor();
      await page.setViewportSize({ width, height });
      if (restored)
        await page
          .locator("[data-window]")
          .getByRole("button", { name: "Restaurar" })
          .first()
          .click();
      await page.waitForTimeout(700);
      const where = `${archived ? "archived" : "active"} at ${width}${restored ? " restored" : ""}`;
      for (const name of await index.allTextContents()) {
        await index.getByText(name, { exact: true }).click();
        assert.deepEqual(await lost(), [], `${name}, ${where}`);
        await inSight(page.getByRole("button", { name: "Volver a proyectos" }), `back, ${where}`);
        await inSight(places(), `tabs, ${where}`);
        const [body, screen] = [
          await ui("settings-index").evaluate((one) => {
            for (let at = one; at; at = at.parentElement)
              if (getComputedStyle(at).overflowY === "auto")
                return at.getBoundingClientRect().toJSON();
          }),
          await ui("window-screen").boundingBox(),
        ];
        assert.ok(Math.abs(body.y + body.height - screen.y - screen.height) < 2, `foot, ${where}`);
      }
      await shot(
        `indice-${width}-${archived ? "archivado" : "activo"}${restored ? "-restaurado" : ""}`,
      );
      if (restored) {
        const window = page.locator("[data-window]");
        await window.getByRole("button", { name: "Maximizar" }).first().click();
        await page.waitForTimeout(300);
        await inSight(places(), `tabs, ${where}, and maximized again`);
      }
    }
  }
  await page.setViewportSize({ width: 1536, height: 816 });
});

test("no tab is cut: what has no room is in «Más»", async () => {
  for (const where of [
    "?tab=tareas",
    "",
    `?project=${CODE}`,
    `?project=${CODE}&tab=historial`,
    "?tab=configuracion:campos",
  ])
    for (const width of [382, 768, 1090, 1536]) {
      await page.setViewportSize({ width, height: 640 });
      await go(where);
      await page.waitForTimeout(500);
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('[data-ui="project-tabs"]')].flatMap((bar) => {
          const box = bar.getBoundingClientRect();
          return [...bar.querySelectorAll("button")]
            .filter((one) => {
              const at = one.getBoundingClientRect();
              return at.width && (at.left < box.left - 1 || at.right > box.right + 1);
            })
            .map((one) => one.textContent);
        }),
      );
      assert.deepEqual(cut, [], `${where} at ${width}`);
      for (const bar of await ui("project-tabs").all())
        assert.equal(await bar.locator('[aria-current="page"]').count(), 1, `${where} at ${width}`);
    }
  await page.setViewportSize({ width: 1536, height: 816 });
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
  // It sees what it looks for.
  await go(pages[0][0]);
  await ui("window-screen").evaluate((screen) =>
    screen.insertAdjacentHTML(
      "beforeend",
      `<div data-trial style="border:1px solid red;border-radius:16px;width:200px">
        <button class="hover:bg" style="display:block;width:100%;height:40px">square</button>
        <button class="hover:bg" style="display:block;width:100%;height:40px;border-radius:12px">band</button>
        <p>End</p></div>`,
    ),
  );
  const trial = (await corners()).join();
  assert.ok(/square button «square»/.test(trial) && /rounded button «band»/.test(trial), trial);
  // A page for each width, at the same time.
  const look = async ([width, height]) => {
    const own = await page.context().newPage();
    own.on("pageerror", (error) => errors.push(String(error)));
    await own.setViewportSize({ width, height });
    // One of them with a theme of straight corners.
    const straight = width === 1090;
    if (straight)
      await own.addInitScript(() => {
        localStorage.setItem("grafito.theme", "terminal");
        localStorage.setItem("grafito.design", "classic");
      });
    for (const [where, name] of pages) {
      await go(where, own);
      await own.waitForTimeout(900);
      const wide = await sideways(own);
      if (wide.length) wrong.push(`${name} at ${width}: ${wide.join(", ")}`);
      const odd = await corners(own);
      if (straight)
        odd.push(
          ...(await own.evaluate(() =>
            [...document.querySelectorAll('[data-ui="window-screen"] *')]
              .filter((one) => {
                const box = one.getBoundingClientRect();
                const { borderTopLeftRadius: radius } = getComputedStyle(one);
                return box.width > 160 && box.height > 60 && parseFloat(radius) > 0;
              })
              .map((one) => `round with a straight theme: ${one.className}`),
          )),
        );
      if (odd.length) wrong.push(`${name} at ${width}, corners: ${odd.join(", ")}`);
      // Those of the administration have its index beside.
      if (width === 1536 && !name.startsWith("config-")) {
        const used = await own.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          const body = [...screen.children].at(-1);
          const first = body.firstElementChild;
          return first ? first.getBoundingClientRect().width / body.clientWidth : 0;
        });
        if (used < 0.9) wrong.push(`${name}: uses ${Math.round(used * 100)} %`);
      }
      await shot(`${width}-${name}`, own);
    }
    await own.close();
  };
  await Promise.all(
    [
      [1536, 816],
      [1090, 760],
      [768, 900],
      [382, 640],
    ].map(look),
  );
  assert.deepEqual(wrong, []);
});

const cell = (number, column) =>
  ui("work-table").locator(`[data-work="${CODE}-${number}"] [data-column="${column}"]`);
const made = async (title) =>
  (
    await query(
      "select id, number, parent_id, position, progress, status_id, assignee_id, end_date::text from work_package where project_id = $1 and title = $2",
      [project, title],
    )
  )[0];

test("a table where one writes, chooses, folds, drags and sees the detail beside", async () => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await go(`?project=${CODE}&tab=trabajo`);
  const table = ui("work-table");
  await table.waitFor();
  // Made with only a title, one after another.
  const add = page.getByLabel("Título del nuevo paquete");
  for (const title of [`Padre ${stamp}`, `Uno ${stamp}`, `Dos ${stamp}`]) {
    await add.fill(title);
    await add.press("Enter");
    await until(async () => (await made(title)) !== undefined, title);
    await until(async () => (await add.inputValue()) === "", "ready for the next one");
  }
  const number = async (title) => String((await made(title)).number).padStart(4, "0");
  const [father, one, two] = await Promise.all(
    ["Padre", "Uno", "Dos"].map((name) => number(`${name} ${stamp}`)),
  );
  const row = (of) => table.locator(`[data-work="${CODE}-${of}"]`);
  /** How wide each column is. */
  const widths = () =>
    table
      .locator("thead th")
      .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)));
  const before = await widths();
  // One press opens the list, and another closes it, with nothing moving under the pointer.
  const list = page.getByRole("listbox", { name: "Estado" });
  await cell(one, "statusId").getByRole("button").click();
  await list.waitFor();
  assert.deepEqual(await widths(), before, "choosing moves no column");
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  // With the keyboard alone.
  await cell(one, "statusId").getByRole("button").focus();
  await page.keyboard.press("Enter");
  await list.waitFor();
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await until(
    async () =>
      page.evaluate(() => document.activeElement?.closest("td")?.dataset.column === "statusId"),
    "back to its cell",
  );
  // One press opens the list, one more chooses.
  await cell(one, "statusId").getByRole("button").click();
  await page
    .getByRole("listbox", { name: "Estado" })
    .getByRole("option", { name: /^En curso/ })
    .click();
  await until(
    async () => (await made(`Uno ${stamp}`)).status_id === "status-doing",
    "its state changed",
  );
  // Its type too, without opening it: only those of the project, and never none.
  const types = page.getByRole("listbox", { name: "Tipo" });
  const typeOf = async (title) =>
    (await query("select type_id from work_package where id = $1", [(await made(title)).id]))[0]
      .type_id;
  await until(async () => /En curso/.test(await cell(one, "statusId").innerText()), "seen there");
  await cell(one, "typeId").getByRole("button").click();
  await types.waitFor();
  await shot("tabla-tipo");
  const offered = await types.getByRole("option").allInnerTexts();
  assert.deepEqual(
    offered.map((name) => name.trim()),
    ["Tarea", "Incidente"],
  );
  await types.getByRole("option", { name: "Incidente", exact: true }).click();
  await until(async () => (await typeOf(`Uno ${stamp}`)) === "incident", "its type changed");
  await until(async () => /incidente/i.test(await cell(one, "typeId").innerText()), "and is seen");
  assert.equal((await made(`Uno ${stamp}`)).status_id, "status-doing", "its state stays");
  await cell(one, "assigneeId").getByRole("button").click();
  await page.getByRole("listbox", { name: "Asignado" }).waitFor();
  await shot("tabla-elegir");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await until(async () => (await made(`Uno ${stamp}`)).assignee_id !== null, "somebody has it");
  const dated = await widths();
  await cell(one, "due").getByRole("button").click();
  assert.deepEqual(await widths(), dated, "nor does writing a day");
  await cell(one, "due").getByLabel("Para cuándo").fill("2027-02-10");
  await page.keyboard.press("Enter");
  await until(async () => (await made(`Uno ${stamp}`)).end_date === "2027-02-10", "its day");
  await cell(one, "progress").getByRole("button").click();
  await cell(one, "progress").getByLabel("Avance (%)").fill("60");
  await page.keyboard.press("Enter");
  await until(async () => (await made(`Uno ${stamp}`)).progress === 60, "how far it is");
  // Out of 0–100 it is not sent: it says why, and stays to be put right.
  const percent = cell(one, "progress").getByLabel("Avance (%)");
  const wrong = ui("cell-trouble").getByText("Escribe un número entero de 0 a 100.");
  const stays = async (value, how) => {
    await wrong.waitFor();
    await until(
      () =>
        percent.evaluate(
          (box, value) => box === document.activeElement && box.value === value,
          value,
        ),
      how,
    );
    assert.equal((await made(`Uno ${stamp}`)).progress, 60, `${how}: nothing is saved`);
  };
  await cell(one, "progress").getByRole("button").click();
  await percent.fill("101");
  await page.keyboard.press("Enter");
  await stays("101", "with Enter");
  await shot("avance-fuera");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await wrong.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await percent.waitFor({ state: "detached" });
  assert.match(await cell(one, "progress").innerText(), /60 %/, "Escape leaves it as it was");
  await cell(one, "progress").getByRole("button").click();
  for (const value of ["-1", "40,5"]) {
    await percent.fill(value);
    await page.keyboard.press("Tab");
    await stays(value, "with Tab");
  }
  await percent.fill("101");
  await ui("work-table")
    .locator("thead")
    .click({ position: { x: 5, y: 5 } });
  await stays("101", "with the mouse");
  await percent.fill("40");
  await page.keyboard.press("Enter");
  await until(async () => (await made(`Uno ${stamp}`)).progress === 40, "put right, it is saved");
  await percent.waitFor({ state: "detached" });
  await cell(one, "progress").getByRole("button").click();
  await percent.fill("60");
  await ui("work-table")
    .locator("thead")
    .click({ position: { x: 5, y: 5 } });
  await until(async () => (await made(`Uno ${stamp}`)).progress === 60, "leaving it saves too");
  // Dropped in the middle of another, it goes inside; the parent is the mean.
  const father_id = (await made(`Padre ${stamp}`)).id;
  await row(one)
    .locator('[data-ui="grip"]')
    .dragTo(row(father), {
      targetPosition: { x: 300, y: (await row(father).boundingBox()).height / 2 },
    });
  await until(async () => (await made(`Uno ${stamp}`)).parent_id === father_id, "it is inside");
  // A page that is still moving closes its menus.
  await row(two).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await row(two)
    .getByRole("button", { name: `Más acciones de ${CODE}-${two}` })
    .click();
  await page.getByRole("menuitem", { name: "Meter dentro del de arriba" }).click();
  await until(async () => (await made(`Dos ${stamp}`)).parent_id !== null, "the other one too");
  await until(
    async () => /30 %/.test(await cell(father, "progress").innerText()),
    "the mean of both",
  );
  assert.equal(await cell(father, "progress").getByRole("button").count(), 0, "nobody writes it");
  await shot("tabla-arbol");
  // Over the edge of its brother, before it.
  await row(two)
    .locator('[data-ui="grip"]')
    .dragTo(row(one), { targetPosition: { x: 300, y: 3 } });
  await until(
    async () => (await made(`Dos ${stamp}`)).position < (await made(`Uno ${stamp}`)).position,
    "its new place",
  );
  await row(father)
    .getByRole("button", { name: /^Plegar/ })
    .click();
  await row(one).waitFor({ state: "detached" });
  await row(father)
    .getByRole("button", { name: /^Ver lo que hay/ })
    .click();
  await row(one).waitFor();
  // The detail beside, without leaving the list.
  await row(one)
    .getByRole("button", { name: `Detalle de ${CODE}-${one}` })
    .click();
  const detail = ui("work-detail");
  await detail.locator('[data-ui="work-title"]').getByText(`Uno ${stamp}`).waitFor();
  assert.ok(await table.isVisible(), "the list stays");
  await shot("tabla-detalle");
  // What it is inside of, over its title.
  await detail
    .locator('[data-ui="work-path"]')
    .getByRole("button", { name: `Padre ${stamp}` })
    .waitFor();
  await detail.getByRole("button", { name: "Plan y avance" }).click();
  await detail.getByLabel("Avance (%)").waitFor();
  await shot("tabla-detalle-plan");
  await press(detail, "Cerrar el detalle");
  await detail.waitFor({ state: "detached" });
  // With no room beside, its own page.
  await page.setViewportSize({ width: 382, height: 640 });
  await row(one)
    .getByRole("button", { name: `Detalle de ${CODE}-${one}` })
    .click();
  await page.locator('[data-ui="work-title"]').waitFor();
  assert.equal(await ui("work-detail").count(), 0);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("in a narrow window: compact rows that are changed there, and a way straight to the plan", async () => {
  const [parent, child] = await query(
    "select id, number, title, parent_id, end_date::text, assignee_id, progress from work_package where project_id = $1 and deleted_at is null and closed_at is null order by number limit 2",
    [project],
  );
  const long = "Revisar con el proveedor las condiciones del contrato de mantenimiento anual";
  await query(
    "update work_package set parent_id = $2, title = $3, end_date = '2027-03-19', assignee_id = null where id = $1",
    [child.id, parent.id, long],
  );
  const ref = `${CODE}-${String(child.number).padStart(4, "0")}`;
  const line = ui("work-table").locator(`[data-work="${ref}"]`);
  const own = (column) => line.locator(`[data-column="${column}"]`);
  try {
    for (const [width, height, rows] of [
      [382, 563, 2],
      [768, 640, 3],
    ]) {
      await page.setViewportSize({ width, height });
      await go(`?project=${CODE}&tab=trabajo`);
      await line.waitFor();
      await page.waitForTimeout(500);
      await shot(`trabajo-${width}`);
      const table = ui("work-table");
      const seen = await table.locator("[data-work]").evaluateAll((all) => {
        const foot = all[0].closest('[data-ui="window-screen"]').getBoundingClientRect().bottom;
        return all.filter((one) => one.getBoundingClientRect().bottom <= foot).length;
      });
      assert.ok(seen >= rows, `${seen} rows in sight at ${width}`);
      assert.deepEqual(await sideways(), [], `nothing goes out at ${width}`);
      assert.ok(
        await table.evaluate(
          (one) => one.parentElement.scrollWidth <= one.parentElement.clientWidth,
        ),
        "nor is it moved sideways",
      );
      assert.equal(await table.locator("thead").isVisible(), false, "no piece of a head");
      await line.scrollIntoViewIfNeeded();
      for (const text of [long, ref])
        await inSight(line.getByText(text).locator("visible=true"), `${text} at ${width}`);
      assert.ok((await line.getByText(long).boundingBox()).height <= 44, "two lines at most");
      const [name, info] = [
        await line.getByText(long).evaluate((one) => {
          const range = document.createRange();
          range.selectNodeContents(one);
          return range.getBoundingClientRect().toJSON();
        }),
        await line.getByRole("button", { name: `Detalle de ${ref}` }).boundingBox(),
      ];
      assert.ok(name.x + name.width <= info.x, "the title is not under the buttons");
      // What is inside another goes further in, with a line that comes down from it.
      const left = (of) =>
        table
          .locator(`[data-work="${CODE}-${String(of).padStart(4, "0")}"]`)
          .getByRole("button", { name: /^(Paquete|Revisar)/ })
          .first()
          .evaluate((one) => one.getBoundingClientRect().x);
      const inwards = (await left(child.number)) - (await left(parent.number));
      assert.ok(inwards >= 10 && inwards <= 20, `${inwards} px further in at ${width}`);
      const guide = (of) =>
        of.evaluate((one) => {
          const line = getComputedStyle(one, "::before");
          return line.content !== "none" && parseFloat(line.width) > 0;
        });
      assert.ok(await guide(line), "its line");
      assert.equal(await guide(table.locator("[data-work]").first()), false, "none at the top");
      const { width: room } = await own("title").boundingBox();
      assert.ok(room >= 170, `room for its title: ${room}`);
      const text = await line.getByText(long).evaluate((one) => one.clientWidth);
      assert.ok(text >= 140, `and for its text: ${text}`);
      for (const column of ["statusId", "assigneeId", "progress"]) {
        const box = await own(column).getByRole("button").boundingBox();
        assert.ok(box.height >= 44 && box.width >= 44, `${column} is easy to press`);
      }
    }
    await page.setViewportSize({ width: 382, height: 563 });
    // Who has it and how far it is, there; what is not shown, from its menu.
    await own("assigneeId").getByRole("button").click();
    await page.getByRole("listbox", { name: "Asignado" }).waitFor();
    await page.keyboard.press("Escape");
    await own("progress").getByRole("button").click();
    await line.getByLabel("Avance (%)").fill("101");
    await page.keyboard.press("Enter");
    // Over everything, the bar below too: whole on the page, and beside where it is written.
    const why = await ui("cell-trouble").boundingBox();
    const written = await line.getByLabel("Avance (%)").boundingBox();
    assert.ok(
      why.x >= 0 && why.x + why.width <= 382 && why.y >= 0 && why.y + why.height <= 563,
      "why it is not saved",
    );
    assert.ok(why.y >= written.y + written.height || why.y + why.height <= written.y, "not on it");
    await inSight(line.getByLabel("Avance (%)"), "where it is written");
    await shot("trabajo-382-avance");
    await line.getByLabel("Avance (%)").fill("35");
    await page.keyboard.press("Enter");
    const saved = async (what) =>
      (await query(`select ${what}::text as it from work_package where id = $1`, [child.id]))[0].it;
    await until(async () => (await saved("progress")) === "35", "saved from the narrow row");
    await until(async () => /35 %/.test(await own("progress").innerText()), "and seen");
    await line.getByRole("button", { name: `Más acciones de ${ref}` }).click();
    await page.getByRole("menuitem", { name: "Cambiar Para cuándo" }).click();
    await line.getByLabel("Para cuándo").fill("2027-04-02");
    await page.keyboard.press("Enter");
    await until(async () => (await saved("end_date")) === "2027-04-02", "its day too");
    await line.getByRole("button", { name: `Más acciones de ${ref}` }).click();
    await page.getByRole("menuitem", { name: "Cambiar Tipo" }).click();
    const types = page.getByRole("listbox", { name: "Tipo" });
    await types.waitFor();
    const at = await types.boundingBox();
    assert.ok(
      at.x >= 0 && at.x + at.width <= 382 && at.y >= 0 && at.y + at.height <= 563,
      "the types of a narrow row are whole on the screen",
    );
    await shot("trabajo-382-tipo");
    await types.getByRole("option", { name: "Incidente", exact: true }).click();
    await until(
      async () => (await saved("type_id")) === "incident",
      "its type from the narrow row",
    );
    // Its tools, only when they are asked for.
    await press(ui("work-views"), "Buscar y filtrar");
    await ui("work-views").getByLabel("Buscar por título o referencia").fill("proveedor");
    await until(async () => (await ui("work-table").locator("[data-work]").count()) === 1, "found");
    await press(ui("work-views"), "Buscar y filtrar");
    assert.equal(await ui("work-tools").isVisible(), false);
    await ui("work-views").getByText("Filtros puestos:").waitFor({ state: "attached" });
    await shot("trabajo-382-buscado");

    for (const [width, height] of [
      [382, 563],
      [768, 640],
    ]) {
      await page.setViewportSize({ width, height });
      await go(`?project=${CODE}&tab=trabajo`);
      await line.getByRole("button", { name: `Detalle de ${ref}` }).click();
      const parts = ui("work-parts");
      await parts.getByRole("button", { name: "Plan y avance" }).waitFor();
      await inSight(field("Asignado"), `who has it at ${width}`);
      await shot(`paquete-${width}`);
      const bar = await parts.boundingBox();
      assert.ok(bar.height <= 48, "its parts, in one line");
      assert.ok(bar.y + bar.height <= 260, `the head ends at ${bar.y + bar.height}`);
      for (const one of await parts.getByRole("button").all())
        assert.ok((await one.boundingBox()).height >= 44, "easy to press");
      await parts.getByRole("button", { name: "Plan y avance" }).click();
      await page.getByLabel("Avance (%)").scrollIntoViewIfNeeded();
      await shot(`paquete-plan-${width}`);
      assert.deepEqual(await sideways(), []);
    }
    await page.setViewportSize({ width: 382, height: 563 });
    await press(page, "Más acciones");
    for (const name of ["Seguir", "Copiar enlace", "Abrir el proyecto"])
      await page.getByRole("menuitem", { name, exact: true }).waitFor();
    await page.keyboard.press("Escape");
  } finally {
    await query(
      "update work_package set parent_id = $2, title = $3, end_date = $4::date, assignee_id = $5, progress = $6 where id = $1",
      [child.id, child.parent_id, child.title, child.end_date, child.assignee_id, child.progress],
    );
    await page.setViewportSize({ width: 1280, height: 800 });
  }
});

test("the dates of the diagram are looked at again when corrected", async () => {
  await go(`?project=${CODE}&tab=gantt`);
  const grid = page.getByRole("treegrid");
  await grid.waitFor();
  await grid.getByText("Paquete 2", { exact: true }).first().click();
  await page.getByRole("button", { name: "Cambiar fechas de Paquete 2", exact: true }).click();
  const [from, to] = [dialog().getByLabel("Comienzo"), dialog().getByLabel("Fin", { exact: true })];
  await from.fill("2027-03-19");
  await to.fill("2027-03-15");
  await press(dialog(), "Guardar");
  const said = dialog().getByText("El fin no puede ser anterior al comienzo.");
  await said.waitFor();
  await to.fill("2027-03-23");
  await to.press("Tab");
  await said.waitFor({ state: "detached" });
  await press(dialog(), "Guardar");
  await until(async () => (await made("Paquete 2")).end_date === "2027-03-23", "its dates");
});

test("the summary says what its figure counts, and that closing is something else", async () => {
  await go(`?project=${CODE}&tab=resumen`);
  await ui("project-progress")
    .getByText(/\d+ de \d+ tareas sin subtareas, terminadas/)
    .waitFor();
  await ui("project-progress").getByText("Cerrar un paquete es aparte").waitFor();
  await shot("resumen-avance");
});

test("without any project no tab shows, not even for a moment, what there would be with one", async () => {
  const nobody = await member(`nadie-${stamp}`);
  const { page: own } = await signIn(browser, nobody);
  await go("", own);
  await own.evaluate(() => {
    window.seen = new Set();
    new MutationObserver(() => {
      for (const name of ["my-work", "work-views", "work-around"])
        if (document.querySelector(`[data-ui="${name}"]`)) window.seen.add(name);
    }).observe(document.body, { childList: true, subtree: true });
  });
  for (const tab of ["Mis tareas", "Todo el trabajo", "Mi tiempo", "Relaciones"]) {
    await openTab(own, tab);
    await ui("no-projects", own).waitFor();
  }
  assert.deepEqual(await own.evaluate(() => [...window.seen]), []);
  await shot("sin-proyectos", own);
  await own.context().close();
});

test("the custom fields on a narrow screen: one under another, with a menu", async () => {
  const id = randomUUID();
  await query(
    "insert into work_field (id, name, type, options, position) values ($1, $2, 'text', '{}', 1)",
    [id, `Número de expediente ${stamp}`],
  );
  await page.setViewportSize({ width: 382, height: 563 });
  await go("?tab=configuracion:campos");
  const line = ui("work-fields").locator(`[data-field="${id}"]`);
  await line.scrollIntoViewIfNeeded();
  assert.deepEqual(await sideways(), []);
  await line.getByRole("button", { name: /^Acciones de/ }).click();
  await shot("campos-estrecho");
  await page.getByRole("menuitem", { name: "Archivar" }).click();
  await line.getByText("Archivado").waitFor();
  await page.setViewportSize({ width: 1280, height: 800 });
});

// It opens another window, that stays.
test("the table: its actions at the end, its columns chosen and kept, its tools apart", async () => {
  await page.setViewportSize({ width: 1536, height: 816 });
  await go(`?project=${CODE}&tab=trabajo`);
  const table = ui("work-table");
  const heads = () => table.locator("thead th").allTextContents();
  const row = table.locator("tbody tr[data-work]").first();
  const last = row.locator("td").last();
  await last.getByRole("button", { name: /^Detalle de/ }).waitFor();
  await last.getByRole("button", { name: /^Cambiar el título de/ }).click();
  await row.getByLabel("Título", { exact: true }).press("Escape");

  const tools = ui("work-views").getByRole("group", { name: "Cómo verlo" }).getByRole("button");
  const boxes = await Promise.all((await tools.all()).map((one) => one.boundingBox()));
  for (const [index, box] of boxes.entries())
    if (index) assert.ok(box.x - (boxes[index - 1].x + boxes[index - 1].width) >= 5, "apart");

  assert.ok(!(await heads()).some((one) => one.includes("Etiquetas")));
  await press(table, "Elegir columnas");
  await shot("columnas");
  // Marking one moves none of them, and the actions are always in sight.
  const labels = ui("work-columns").getByLabel("Etiquetas", { exact: true });
  await labels.scrollIntoViewIfNeeded();
  const placed = await labels.boundingBox();
  await labels.click();
  assert.deepEqual(await labels.boundingBox(), placed, "it stays under the pointer");
  assert.ok(await labels.isChecked());
  await inSight(dialog().getByRole("button", { name: "Aplicar" }), "what applies it");
  await ui("work-columns").getByLabel("Buscar un campo").fill("limite");
  await ui("work-columns").getByLabel("Fecha límite", { exact: true }).waitFor();
  assert.equal(await labels.count(), 0, "only those that are looked for");
  await ui("work-columns").getByLabel("Buscar un campo").fill("");
  await press(ui("work-columns"), "Quitar Prioridad");
  await press(dialog(), "Aplicar");
  const right = (said) =>
    said.some((one) => one.includes("Etiquetas")) && !said.some((one) => one.includes("Prioridad"));
  await until(async () => right(await heads()), "the ones chosen");
  await page.reload();
  await until(async () => right(await heads()), "also another day");
  await shot("tabla-final");

  await page.setViewportSize({ width: 382, height: 816 });
  const info = last.getByRole("button", { name: /^Detalle de/ });
  const box = await info.boundingBox();
  assert.ok(box.x > 0 && box.x + box.width <= 382, "in sight without scrolling");
  const title = await row.getByText("Paquete 1", { exact: false }).first().boundingBox();
  assert.ok(title.width >= 60 && title.x + title.width <= box.x, "the title is not covered");
  await shot("tabla-estrecha");
  await page.setViewportSize({ width: 1536, height: 816 });
  await press(table, "Elegir columnas");
  await press(dialog(), "Volver a los de siempre");
  await press(dialog(), "Aplicar");
  await until(async () => !right(await heads()), "those of always");
  assert.ok(
    await table
      .locator('td[data-column="due"] button > span:first-child')
      .evaluateAll((all) => all.every((one) => one.scrollWidth <= one.clientWidth)),
    "no date is cut",
  );
});

test("a very long name stays on its line, and is read whole over it", async () => {
  await page.setViewportSize({ width: 1536, height: 816 });
  const [type] = await query(
    "select t.id, t.name from work_type t join work_package w on w.type_id = t.id where w.project_id = $1 order by w.number limit 1",
    [project],
  );
  const long = "Funcionalidad de integración con servicios externos de facturación electrónica";
  await query("update work_type set name = $2 where id = $1", [type.id, long]);
  try {
    await go(`?project=${CODE}&tab=trabajo`);
    const table = ui("work-table");
    const cell = table.locator('td[data-column="typeId"]').getByTitle(long).first();
    await cell.waitFor();
    for (const width of [1536, 1100, 382]) {
      await page.setViewportSize({ width, height: 816 });
      await page.waitForTimeout(400);
      if (width === 382) {
        // There its icon says it, with its whole name over it.
        await table.getByRole("img", { name: long }).first().waitFor();
        assert.equal(await cell.isVisible(), false);
        break;
      }
      const box = await cell.boundingBox();
      assert.ok(box.height < 24 && box.width <= 200, `one line at ${width}: ${box.height}`);
      assert.ok(
        await ui("window-screen").evaluate((one) => one.scrollWidth <= one.clientWidth),
        `nothing out at ${width}`,
      );
      await shot(`nombre-largo-${width}`);
    }
  } finally {
    await query("update work_type set name = $2 where id = $1", [type.id, type.name]);
    await page.setViewportSize({ width: 1536, height: 816 });
  }
});

test("what is next in a project, and what goes before and after a package", async () => {
  await page.setViewportSize({ width: 1536, height: 816 });
  await go(`?project=${CODE}`);
  const next = ui("next-steps");
  await next.waitFor();
  await shot("lo-siguiente");
  await next.getByRole("button", { name: /^Decir qué va antes de qué/ }).click();
  await ui("gantt").first().waitFor();

  const [first, second] = await query(
    `select id, number from work_package where project_id = $1 and deleted_at is null
       and parent_id is null order by number limit 2`,
    [project],
  );
  const kept = await query(
    "select id, start_date::text, end_date::text from work_package where id in ($1, $2)",
    [first.id, second.id],
  );
  await query(
    "update work_package set start_date = '2027-05-03', end_date = '2027-05-07' where id = $1",
    [first.id],
  );
  await query(
    "update work_package set start_date = '2027-05-10', end_date = '2027-05-14' where id = $1",
    [second.id],
  );
  await query(
    `insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_at)
     values ($1, $2, $3, 'FS', 0, 'working', 0)`,
    [randomUUID(), first.id, second.id],
  );
  try {
    for (const width of [1536, 382]) {
      await page.setViewportSize({ width, height: 816 });
      await go(`?work=${CODE}-${String(second.number).padStart(4, "0")}`);
      if (width === 382) await openPart(page, "Plan y avance");
      const line = ui("near-line");
      await line.scrollIntoViewIfNeeded();
      assert.equal(await line.getByRole("listitem").count(), 2);
      assert.deepEqual(await sideways(), []);
      await line.screenshot(
        process.env.E2E_SHOTS
          ? { path: join(process.env.E2E_SHOTS, `ux-antes-despues-${width}.png`) }
          : {},
      );
    }
    await page.setViewportSize({ width: 1536, height: 816 });
  } finally {
    await query("delete from work_dependency where to_id = $1", [second.id]);
    for (const one of kept)
      await query("update work_package set start_date = $2, end_date = $3 where id = $1", [
        one.id,
        one.start_date,
        one.end_date,
      ]);
  }

  await go(`?project=${CODE}`);
  await press(next, "No mostrar más estos pasos");
  await next.waitFor({ state: "detached" });
  await page.reload();
  await ui("work-counts").waitFor();
  assert.equal(await next.count(), 0);
});

test("the settings of the projects are in the administration, and only there", async () => {
  await page.setViewportSize({ width: 1536, height: 816 });
  await go("");
  assert.equal(await page.getByRole("tab", { name: "Configuración", exact: true }).count(), 0);
  await press(pane("projects"), "Configurar proyectos");
  const admin = pane("admin");
  await admin.getByRole("button", { name: "Campos propios", exact: true }).first().click();
  await ui("work-fields").waitFor();
  await shot("administracion");
  // Already open somewhere else, it goes where it is asked to.
  await go("?tab=configuracion:calendario");
  await ui("work-calendars").waitFor();
});

test("the rights of a role by type of package are said, kept and obeyed", async () => {
  await go("?tab=configuracion:papeles");
  const row = ui("project-config").getByRole("button", { name: "Permisos de Integrante por tipo" });
  try {
    await row.click();
    await shot("permisos");
    const line = ui("role-rights").getByRole("group", { name: "Incidente", exact: true });
    await field("Cambiar", line).selectOption("0");
    await line.getByLabel("Crear").uncheck();
    await line.getByLabel("Comentar").uncheck();
    await press(dialog(), "Guardar");
    await dialog().waitFor({ state: "detached" });
    await ui("project-config").getByText("Con permisos por tipo").waitFor();
    await query(
      `insert into project_member (id, project_id, role_id, user_id, added_at)
       values ($1, $2, 'integrante', $3, 0)`,
      [randomUUID(), project, blas.userId],
    );
    await go(`?project=${CODE}&tab=trabajo`, other);
    await other.getByRole("button", { name: "Nuevo paquete", exact: true }).first().click();
    const types = field("Tipo", other.getByRole("dialog"));
    await types.waitFor();
    const said = await types.locator("option").allTextContents();
    assert.ok(said.includes("Tarea"), said.join());
    assert.ok(!said.includes("Incidente"), said.join());
  } finally {
    await query("delete from project_member where project_id = $1 and user_id = $2", [
      project,
      blas.userId,
    ]);
    await query("delete from project_role_type where role_id = 'integrante'");
  }
});

test("no page failed", () => assert.deepEqual(errors, []));
