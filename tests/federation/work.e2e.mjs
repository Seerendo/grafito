/**
 * Beatriz, of B, lets Ana, of A, look at a project. Ana cites a package of it in one of hers and
 * reads there how it goes, through a browser (docs/PROJECTS-ENGINE.md, 6.11):
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome node --experimental-strip-types --test tests/federation/work.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import {
  account,
  ids,
  joined,
  pages,
  PASSWORD,
  query,
  saveDelegation,
  until,
  visitor,
} from "./bench.mjs";
import { openPart, openTab } from "../e2e/vault-harness.mjs";

assert.equal(process.env.FEDERATION_FILES, "people.yml", "run it with FEDERATION_FILES=people.yml");

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run(context);
    } catch (error) {
      const open = contexts.flatMap((one) => one.pages());
      for (const [index, page] of open.entries()) await shot(page, `failed-${index}`);
      throw error;
    }
    broken = false;
  });

const URLS = Object.fromEntries(
  ["a", "b", "c"].map((site, index) => [site, `http://${site}.localhost:${28081 + index}`]),
);
const DOOR = `${URLS.b}/api/federation/work`;
/** What is called so at B is not kept at A. */
const MARK = `marca${randomBytes(6).toString("hex")}`;
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
let ana;
let beatriz;
let anaPage;
const made = {};

async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({ path: join(process.env.FEDERATION_SHOTS, `work-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function someone(site, who, timezoneId) {
  const page = await visitor({ timezoneId });
  contexts.push(page.context());
  await page.goto(`${URLS[site]}/login`);
  await page.getByLabel("Usuario", { exact: true }).fill(who.email.split("@")[0]);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await until(() => page.evaluate(() => !document.querySelector("form")), `${who.email} in`);
  return page;
}
const may = (site, role, ...keys) =>
  Promise.all(
    keys.map((key) =>
      query(
        site,
        `insert into app_role_permission (role_id, permission_key) values ($1, $2)
         on conflict do nothing`,
        [role, key],
      ),
    ),
  );

/** A project with a package, whose manager is that person. */
async function withProject(site, who, code, title) {
  const org = randomUUID();
  const project = randomUUID();
  await query(site, "insert into app_org (id, name) values ($1, $2)", [org, `Taller ${code}`]);
  await query(
    site,
    `insert into project (id, org_id, name, state_id, created_at, updated_at)
     values ($1, $2, $3, 'project-active', 0, 0)`,
    [project, org, `Obra ${code}`],
  );
  await query(site, "insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    code,
    project,
  ]);
  await query(
    site,
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type`,
    [project],
  );
  await query(
    site,
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     values ($1, $2, 'direccion', $3, 0)`,
    [randomUUID(), project, who.id],
  );
  const id = randomUUID();
  await query(
    site,
    `insert into work_package (id, project_id, number, type_id, title, status_id, created_at,
       updated_at, deadline)
     values ($1, $2, 1, 'task', $3, 'status-doing', 0, 0, '2027-03-15')`,
    [id, project, title],
  );
  return { project, id, ref: `${code}-0001` };
}
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const cited = () => anaPage.locator('[data-ui="work-citations"]');
/** What is cited is in a part of the package. */
const relations = () => openPart(anaPage, /^Relaciones/);
const openHers = async () => {
  await anaPage.goto(`${URLS.a}/projects?work=${made.a.ref}`);
  await relations();
};
const write = async (text) => {
  await cited().locator('[name="address"]').fill(text);
  await cited().getByRole("button", { name: "Citar", exact: true }).click();
};

test("two instances that know each other, with a project each", async () => {
  for (const site of ["a", "b"]) await joined(site, `Sede ${site.toUpperCase()}`);
  for (const site of ["a", "b"]) {
    await query(site, "update app_plugin set enabled = true where id = 'proyectos'");
    await pages[site].locator('[name="people-on"]').click();
  }
  const one = pages.hub.locator('[name="introduce-one"]');
  await one
    .locator("option", { hasText: "Sede A" })
    .waitFor({ state: "attached", timeout: 60_000 });
  await one.selectOption({ label: "Sede A" });
  await pages.hub.locator('[name="introduce-other"]').selectOption({ label: "Sede B" });
  await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
  await peer("a", "Sede B").waitFor({ timeout: 60_000 });
  await peer("b", "Sede A").waitFor({ timeout: 60_000 });
  await peer("a", "Sede B").locator('[name="outgoing"]').check();
  await peer("a", "Sede B").getByRole("button", { name: "Aceptar" }).click();
  await peer("b", "Sede A").locator('[name="incoming"]').check();
  await peer("b", "Sede A").getByRole("button", { name: "Aceptar" }).click();
  const knows = (site, column, other) =>
    until(
      async () =>
        (
          await query(site, `select ${column} as yes from federation_peer where instance_id = $1`, [
            ids[other],
          ])
        )[0]?.yes,
      `${site} knows ${column} of ${other}`,
      60_000,
    );
  await knows("b", "incoming", "a");
  await knows("a", "projects", "b");
  await query("b", `update federation_peer set approval = false`);
  await query("a", `insert into app_role (id, name) values ('goes', 'Viaja')`);
  await may("a", "goes", "notes.read", "federation.travel", "projects.use");
  await query("b", `insert into app_role (id, name) values ('plans', 'Proyectos')`);
  await may("b", "plans", "notes.read", "projects.use");
  ana = await account("a", "Ana Ruiz", "goes");
  beatriz = await account("b", "Beatriz Soler", "plans");
  made.a = await withProject("a", ana, "CASA", "Entregar el informe");
  made.b = await withProject("b", beatriz, "OBRA", `Validar ${MARK}`);
});

test("until she takes part in it, there is nothing there for her", async () => {
  anaPage = await someone("a", ana, "Europe/Madrid");
  const guest = await anaPage.context().newPage();
  guest.setDefaultTimeout(20_000);
  await guest.goto(`${URLS.b}/login`);
  await guest.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede A" }).click();
  await guest.getByRole("button", { name: "Continuar" }).click();
  await until(
    async () => (await query("b", `select 1 from federation_guest where user_id is not null`))[0],
    "Ana has an account at B",
  );
  await guest.close();
  await openHers();
  await cited().waitFor();
  await write(`${URLS.b}/projects?work=${made.b.ref}`);
  await cited().getByRole("alert").getByText("Ese paquete no está allí").waitFor();
  await write(`${URLS.a}/projects?work=${made.a.ref}`);
  await cited().getByRole("alert").getByText("Esa dirección no es la de un paquete").waitFor();
});

test("Beatriz lets her look, and only look", async () => {
  const page = await someone("b", beatriz, "America/Lima");
  await page.goto(`${URLS.b}/projects?project=${made.b.project}`);
  await openTab(page, "Participantes");
  await page.getByRole("button", { name: "Añadir participante" }).click();
  const adding = page.locator('[data-ui="project-add"]');
  const anaThere = adding.getByRole("button", { name: /Ana Ruiz · Sede A/ });
  await anaThere.click();
  await adding.getByRole("alert").getByText("solo miran").waitFor();
  await adding.locator("select").nth(1).selectOption("lectura");
  await anaThere.click();
  await page.locator('[data-ui="project-members"]').getByText("Ana Ruiz · Sede A").waitFor();
  await shot(page, "members");
  made.page = page;
  // Whatever role somebody writes later.
  await query("b", `update project_member set role_id = 'integrante' where role_id = 'lectura'`);
  const [level] = await query(
    "b",
    `select a.level from federation_guest g, project_access(g.user_id) a
     where a.project_id = $1 and g.user_id is not null`,
    [made.b.project],
  );
  assert.equal(level.level, 1);
});

test("she cites it, reads how it goes, and A keeps none of it", async () => {
  await write(`${URLS.b}/projects?work=${made.b.ref}`);
  const row = cited().getByRole("listitem");
  await row.getByText(`Validar ${MARK}`).waitFor();
  await row.getByText("Sede B").waitFor();
  await shot(anaPage, "cited");
  await anaPage.setViewportSize({ width: 375, height: 760 });
  await cited().scrollIntoViewIfNeeded();
  await shot(anaPage, "cited-375");
  assert.ok(await fits(anaPage));
  await anaPage.setViewportSize({ width: 1280, height: 900 });
  const kept = await query("a", `select * from work_elsewhere`);
  assert.equal(kept.length, 1);
  const changes = await query("a", `select * from work_change where package_id = $1`, [made.a.id]);
  const events = await query("a", `select * from federation_event`);
  for (const rows of [kept, changes, events])
    assert.equal(JSON.stringify(rows).includes(MARK), false);
  await query("b", `update work_package set title = $1 where id = $2`, [
    `Validado ${MARK}`,
    made.b.id,
  ]);
  const [asked] = await Promise.all([
    anaPage.waitForRequest((request) => request.url() === DOOR && request.method() === "POST"),
    anaPage.reload().then(relations),
  ]);
  assert.deepEqual(JSON.parse(asked.postData()), { packages: [made.b.id] });
  await row.getByText(`Validado ${MARK}`).waitFor();
});

test("taken out of the project, or with B away, it says only that there is one", async () => {
  await query("b", `delete from project_member where project_id = $1 and role_id = 'integrante'`, [
    made.b.project,
  ]);
  await openHers();
  await cited().getByText("Un paquete que no puedes ver desde aquí.").waitFor();
  await anaPage.route(DOOR, (route) => route.abort());
  await openHers();
  await cited().getByText("Esa instancia no respondió.").waitFor({ timeout: 20_000 });
  await cited().getByRole("button", { name: "Quitar la cita" }).click();
  await cited().getByRole("listitem").waitFor({ state: "detached" });
  assert.equal((await query("a", `select 1 from work_elsewhere`)).length, 0);
});

test("B shows a project to the Hub, which asks for its figures and keeps none", async () => {
  await pages.b.locator('[name="federation.projects.read"]').check();
  await saveDelegation(pages.b);
  await until(
    async () =>
      JSON.stringify(
        await query("hub", `select delegation from federation_node where id = $1`, [ids.b]),
      ).includes("federation.projects.read"),
    "the Hub knows what B delegates",
  );
  await made.page.reload();
  await openTab(made.page, "Ajustes");
  const setting = made.page.locator('[data-ui="project-shown"]');
  await setting.getByLabel("Mostrar al Hub").check();
  await setting.getByLabel("Programa, para que el Hub los agrupe").fill("Agua");
  await setting.getByRole("button", { name: "Guardar" }).click();
  await setting.getByRole("button", { name: "Así lo ve el Hub" }).click();
  await setting.locator('[data-ui="shown-preview"]').getByText("OBRA · Obra OBRA · Agua").waitFor();
  await setting.scrollIntoViewIfNeeded();
  await shot(made.page, "shown");

  await pages.hub.reload();
  await pages.hub.getByRole("button", { name: "Preguntar a las instancias" }).click();
  const program = pages.hub.locator('[data-program="Agua"]');
  await program.getByText("OBRA · Obra OBRA").waitFor({ timeout: 40_000 });
  await program.scrollIntoViewIfNeeded();
  await shot(pages.hub, "hub");
  const heard = await pages.hub.locator('[data-ui="federated-projects"]').innerText();
  assert.equal(heard.includes(MARK), false);
  for (const table of ["federation_operation", "federation_event", "federation_node"])
    assert.equal(
      JSON.stringify(await query("hub", `select * from ${table}`)).includes("Obra OBRA"),
      false,
      table,
    );
});
