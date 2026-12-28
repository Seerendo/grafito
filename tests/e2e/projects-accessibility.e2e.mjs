/**
 * Every screen of Projects & Tracker looked at by axe-core (WCAG 2.2, A and AA), at a desk and on
 * a phone, light and dark. Against the local test stack (project grafito-e2e). Not part of
 * `npm test`. axe-core is no dependency: E2E_AXE is where its axe.min.js is (`npm pack axe-core`).
 * What a program sees is a part of accessibility: the keyboard and the reading are looked at apart.
 *
 *   E2E_AXE=…/axe.min.js E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome \
 *     node --test tests/e2e/projects-accessibility.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { base, member, playwright, query, signIn } from "./vault-harness.mjs";

const AXE = process.env.E2E_AXE;
if (!AXE) throw new Error("E2E_AXE: where axe.min.js is");
const stamp = Date.now().toString(36);
const CODE = `A${stamp.slice(-6).toUpperCase()}`;
const TABS = [
  "Resumen",
  "Trabajo",
  "Tabla y tablero",
  "Planificación",
  "Gantt",
  "Sprints",
  "Versiones",
  "Tracker",
  "Carga",
  "Soporte",
  "Participantes",
  "Historial",
  "Reglas",
  "Hallazgos",
  "Importar",
  "Ajustes",
];
const org = randomUUID();
const project = randomUUID();
let browser;
let ana;
let page;

/** What axe says of the page, one line for each thing, and nothing if it is well. */
async function look() {
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ path: AXE });
  const found = await page.evaluate(async () => {
    const answer = await window.axe.run(document, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      resultTypes: ["violations"],
    });
    return answer.violations.map(
      (one) =>
        `${one.id} (${one.impact}) × ${one.nodes.length}: ` +
        one.nodes
          .slice(0, 3)
          .map((node) => `${node.target.join(" ")} ${node.failureSummary?.split("\n")[1] ?? ""}`)
          .join(" | "),
    );
  });
  return found;
}

before(async () => {
  browser = await playwright.chromium.launch({ channel: "chrome" });
  await query("update app_plugin set enabled = true where id = 'proyectos'");
  await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
  await query(
    `insert into project (id, org_id, name, description, state_id, last_number, created_at, updated_at)
     values ($1, $2, 'Accesible', 'Una obra.', 'project-active', 12, 0, 0)`,
    [project, org],
  );
  await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    CODE,
    project,
  ]);
  await query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type where id in ('incident', 'task', 'milestone')`,
    [project],
  );
  ana = await member(`axe-${stamp}`);
  await query("update app_user_role set role_id = 'admin' where user_id = $1", [ana.userId]);
  await query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     values ($1, $1, 'direccion', $2, 0)`,
    [project, ana.userId],
  );
  await query(
    `insert into work_package (id, project_id, number, type_id, title, description, status_id,
       priority_id, assignee_id, parent_id, start_date, end_date, deadline, estimated_minutes,
       progress, position, created_at, updated_at)
     select $1 || '-' || n, $1, n,
       case when n = 12 then 'milestone' when n % 4 = 3 then 'incident' else 'task' end,
       'Paquete ' || n, 'Lo que hay que hacer.',
       case when n % 3 = 0 then 'status-doing' else 'status-new' end,
       case when n % 2 = 0 then 'priority-high' end, $2, case when n in (2, 3) then $1 || '-1' end,
       current_date + n - 4, current_date + n - 2, current_date + n - 3, 240, n * 5, n, 0, 0
     from generate_series(1, 12) n`,
    [project, ana.userId],
  );
  await query(
    `insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_at)
     values ($1, $1 || '-4', $1 || '-5', 'FS', 0, 'working', 0)`,
    [project],
  );
  await query(
    `insert into work_comment (id, package_id, author_id, author_name, body, created_at)
     values ($1, $1 || '-2', $2, 'Ana', 'Mañana lo **miro**.', 0)`,
    [project, ana.userId],
  );
  ({ page } = await signIn(browser, ana));
  // The switch is kept for 5 s in the server.
  await new Promise((resolve) => setTimeout(resolve, 6000));
});
after(async () => {
  await query("delete from work_package where project_id = $1", [project]);
  await query("delete from project where id = $1", [project]);
  await query("delete from app_org where id = $1", [org]);
  await query('delete from "user" where id = $1', [ana.userId]);
  await query("update app_plugin set enabled = false where id = 'proyectos'");
  await browser?.close();
});

for (const [where, viewport, scheme] of [
  ["desk, dark", { width: 1280, height: 860 }, "dark"],
  ["desk, light", { width: 1280, height: 860 }, "light"],
  ["phone, dark", { width: 375, height: 760 }, "dark"],
])
  test(`axe finds nothing (${where})`, async () => {
    const wrong = [];
    const note = async (screen) => {
      // Until it is read and drawn: what fades in is half transparent, which reads as little contrast.
      await page.waitForTimeout(1500);
      for (const line of await look()) wrong.push(`${screen}: ${line}`);
    };
    await page.setViewportSize(viewport);
    await page.evaluate((theme) => localStorage.setItem("grafito.theme", theme), scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${base}/projects`);
    await page.getByText("Accesible", { exact: true }).first().waitFor();
    await note("Proyectos");
    await page.goto(`${base}/projects?project=${CODE}`);
    const tabs = page.locator('[data-ui="project-tabs"]');
    for (const name of TABS) {
      await tabs.getByRole("button", { name, exact: true }).click();
      await note(name);
    }
    await page.goto(`${base}/projects?work=${CODE}-0002`);
    await page.getByRole("heading", { name: "Paquete 2" }).waitFor();
    await note("a package");
    assert.deepEqual([...new Set(wrong)], []);
  });
