/**
 * What comes from other tools: a table is prepared, brought, brought again with changes, and
 * undone. Against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/imports.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  playwright,
  query,
  signIn,
  until,
  openTab,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const CODE = `I${stamp.slice(-6).toUpperCase()}`;
const TABLE = `Id;Título;Tipo;Estado;Padre;Inicio;Fin;Color
1;Obra;Tarea;Haciéndose;;01/02/2026;28/02/2026;rojo
2;Pintar;Tarea;Nuevo;1;10/02/2026;12/02/2026;
3;Lijar;Rara;Nuevo;1;ayer;;
`;

for (const engine of engines)
  describe(`imports (${engine})`, { concurrency: false }, () => {
    let browser;
    let ana;
    let page;
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    let broken = false;
    const shot = (title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`), fullPage: true })
        : null;
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        try {
          await run();
        } catch (error) {
          await shot("fallo-importar");
          throw error;
        }
        broken = false;
      });
    const ui = (name) => page.locator(`[data-ui="${name}"]`);
    const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
    const open = async () => {
      await page.goto(`${base}/projects?project=${CODE}`);
      await openTab(page, "Importar");
      await ui("imports").waitFor();
    };
    const upload = async (text) => {
      await ui("imports")
        .locator('input[type="file"]')
        .setInputFiles({ name: "tareas.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
      await ui("import-prepare").waitFor();
      await ui("import-sum").waitFor();
    };
    const latest = () => page.locator('[data-import="tareas.csv"]').first();
    const rows = () =>
      query(
        `select w.id, w.title, w.version, s.name as status from work_package w
         join work_choice s on s.id = w.status_id
         where w.project_id = $1 and w.deleted_at is null order by w.number`,
        [project],
      );

    before(async () => {
      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 0, 0, 0)`,
        [project, org, `Mudanza ${stamp}`],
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
      ana = await member(`importa-${stamp}`);
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [ana.userId]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'direccion', $3, 0)`,
        [randomUUID(), project, ana.userId],
      );
      ({ page } = await signIn(browser, ana));
      page.on("pageerror", (error) => errors.push(error.message));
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

    step("a table is prepared, and says what would come before it does", async () => {
      await open();
      await shot("importar");
      await upload(TABLE);
      const sum = ui("import-sum");
      await sum.getByText("Nuevos: 2 · No entrarían: 1").waitFor();
      const prepare = ui("import-prepare");
      const field = (name) => prepare.getByRole("combobox", { name, exact: true });
      assert.equal(await field("Título").inputValue(), "title");
      await field("Haciéndose (1)").selectOption({ label: "En curso" });
      await prepare.getByRole("cell", { name: "En curso" }).waitFor();
      await prepare.getByText("Las filas que no entrarían").click();
      await prepare.getByText("«ayer» no es una fecha que se entienda.").waitFor();
      await shot("importar-preparar");
      assert.equal((await rows()).length, 0);
      await press(prepare, "Traer 2 paquetes");
      await latest().getByText("Traídos: 2 · No entraron: 1").waitFor({ timeout: 30_000 });
      await latest().getByText("Terminada").waitFor();
      const [first, second] = await rows();
      assert.deepEqual(
        [first.title, first.status, second.title, second.status],
        ["Obra", "En curso", "Pintar", "Nuevo"],
      );
    });

    step("its page says where it came from, and its history too", async () => {
      await page.goto(`${base}/projects?work=${CODE}-0002`);
      await ui("came-from").getByText("Vino de «tareas.csv», donde era 2").waitFor();
      await ui("work-parts").getByRole("button", { name: "Actividad" }).click();
      await page.getByText("lo trajo de otra herramienta", { exact: false }).waitFor();
    });

    step("brought again, what changed there is compared and taken", async () => {
      await open();
      await upload(TABLE.replace("Pintar", "Pintar de azul"));
      await ui("import-sum")
        .getByText("Nuevos: 0 · Ya estaban: 1 · Con cambios allí: 1", { exact: false })
        .waitFor();
      await press(ui("import-prepare"), "Traer");
      await latest().getByText("Con cambios allí: 1", { exact: false }).waitFor();
      await latest().getByText("Terminada").waitFor({ timeout: 30_000 });
      await press(latest(), "Ver el informe");
      await press(ui("import-report"), "Comparar");
      const look = ui("import-look");
      await look.getByText("Pintar de azul").waitFor();
      await shot("importar-comparar");
      await press(look, "Tomar lo elegido");
      await ui("import-report").getByText("Ninguno.").waitFor();
      assert.equal((await rows())[1].title, "Pintar de azul");
    });

    step("undone, what somebody changed stays", async () => {
      await open();
      const first = page.locator('[data-import="tareas.csv"]').last();
      await press(first, "Deshacer");
      await press(page.getByRole("dialog"), "Deshacer");
      await first.getByText("Deshecha").waitFor({ timeout: 30_000 });
      assert.deepEqual(
        (await rows()).map((row) => row.title),
        ["Pintar de azul"],
      );
    });

    step("the whole project goes out as JSON, and it all fits in a phone", async () => {
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Descargar en JSON" }).click(),
      ]);
      assert.equal(file.suggestedFilename(), `${CODE}.json`);
      await page.setViewportSize({ width: 375, height: 760 });
      await open();
      await shot("importar-movil");
      await upload(TABLE);
      await shot("importar-preparar-movil");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(wide <= 375, `${wide} px wide`);
      await until(async () => errors.length === 0, "no errors in the page");
    });
  });
