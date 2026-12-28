/**
 * Webhooks: a real address, with its own authority, told by a rule. Against the local test stack
 * (project grafito-e2e). Not part of `npm test`. Needs openssl and an app that reaches this machine
 * by host.docker.internal.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/hooks.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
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
const CODE = `H${stamp.slice(-6).toUpperCase()}`;
const NAME = `Avisos ${stamp}`;

/** A certificate for the address by which the app reaches this machine, and who vouches for it. */
function certificates(address) {
  const folder = mkdtempSync(join(tmpdir(), "grafito-hooks-"));
  const at = (name) => join(folder, name);
  const run = (...args) =>
    execFileSync("openssl", args, {
      stdio: "ignore",
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    });
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  run("req", "-x509", ...key, "-keyout", at("ca.key"), "-out", at("ca.pem"), "-days", "2",
    "-subj", "/CN=Pruebas"); // prettier-ignore
  run("req", ...key, "-keyout", at("key.pem"), "-out", at("csr.pem"), "-subj", "/CN=aviso");
  writeFileSync(at("ext"), `subjectAltName=IP:${address}\n`);
  run("x509", "-req", "-in", at("csr.pem"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"),
    "-CAcreateserial", "-days", "2", "-extfile", at("ext"), "-out", at("cert.pem")); // prettier-ignore
  const read = (name) => readFileSync(at(name), "utf8");
  const made = { ca: read("ca.pem"), cert: read("cert.pem"), key: read("key.pem") };
  rmSync(folder, { recursive: true, force: true });
  return made;
}

for (const engine of engines)
  describe(`webhooks (${engine})`, { concurrency: false }, () => {
    let browser;
    let server;
    let address;
    let files;
    let secret = "";
    const got = [];
    const people = {};
    const pages = {};
    const errors = [];
    const org = randomUUID();
    const project = randomUUID();
    let broken = false;
    const shot = (page, title) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: join(process.env.E2E_SHOTS, `${title}.png`) })
        : null;
    const step = (title, run) =>
      test(title, async (context) => {
        if (broken) return context.skip("a step before failed");
        broken = true;
        try {
          await run();
        } catch (error) {
          for (const [who, page] of Object.entries(pages)) await shot(page, `fallo-${who}`);
          throw error;
        }
        broken = false;
      });
    const ui = (page, name) => page.locator(`[data-ui="${name}"]`);
    const press = (place, name) => place.getByRole("button", { name, exact: true }).click();
    const signed = ({ headers, body }) =>
      `v1,${createHmac("sha256", Buffer.from(secret.replace("whsec_", ""), "base64"))
        .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`)
        .digest("base64")}`;

    before(async () => {
      address = execFileSync(
        "docker",
        ["exec", "grafito-e2e-app-1", "getent", "ahostsv4", "host.docker.internal"],
        { encoding: "utf8" },
      ).split(/\s+/)[0];
      files = certificates(address);
      server = createServer(files, (request, response) => {
        const parts = [];
        request.on("data", (part) => parts.push(part));
        request.on("end", () => {
          got.push({ headers: request.headers, body: Buffer.concat(parts).toString("utf8") });
          response.writeHead(204).end();
        });
      });
      await new Promise((resolve) => server.listen(0, "0.0.0.0", resolve));

      const type = engine === "chrome" ? playwright.chromium : playwright[engine];
      browser = await type.launch(engine === "chrome" ? { channel: "chrome" } : {});
      await query("update app_plugin set enabled = true where id = 'proyectos'");
      await query("insert into app_org (id, name) values ($1, $2)", [org, `Pruebas ${stamp}`]);
      await query(
        `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
         values ($1, $2, $3, 'project-active', 5, 0, 0)`,
        [project, org, `Taller ${stamp}`],
      );
      await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
        CODE,
        project,
      ]);
      await query(
        `insert into project_type (project_id, type_id, flow_id, flow_number)
         select $1, id, flow_id, 1 from work_type where id = 'task'`,
        [project],
      );
      people.root = await member(`hook-root-${stamp}`);
      await query("update app_user_role set role_id = 'admin' where user_id = $1", [
        people.root.userId,
      ]);
      await query("insert into app_org_member (org_id, user_id) values ($1, $2)", [
        org,
        people.root.userId,
      ]);
      await query(
        `insert into project_member (id, project_id, role_id, user_id, added_at)
         values ($1, $2, 'direccion', $3, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      const { page } = await signIn(browser, people.root);
      page.on("pageerror", (error) => errors.push(error.message));
      pages.root = page;
      // The switch is kept for 5 s in the server.
      await new Promise((resolve) => setTimeout(resolve, 6000));
    });
    after(async () => {
      await query("update app_plugin set enabled = false where id = 'proyectos'");
      await query("delete from work_hook where name = $1", [NAME]);
      await query("delete from work_package where project_id = $1", [project]);
      await query("delete from project where id = $1", [project]);
      await query("delete from app_org where id = $1", [org]);
      for (const who of Object.values(people))
        await query('delete from "user" where id = $1', [who.userId]);
      await browser?.close();
      server?.closeAllConnections();
      server?.close();
    });

    step("the address is approved, its secret shown once, and it is tried", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?tab=configuracion`);
      await root.getByRole("button", { name: "Webhooks", exact: true }).click();
      await press(ui(root, "work-hooks"), "Nuevo webhook");
      const form = ui(root, "hook-form");
      await form.getByLabel("Nombre", { exact: true }).fill(NAME);
      await form
        .getByLabel("Dirección", { exact: true })
        .fill(`https://${address}:${server.address().port}/aqui/clave`);
      await press(form, "Guardar");
      await form.getByText("Esa dirección es de la red del servidor.").waitFor();
      await form.getByLabel("Está en la red del servidor").check();
      await form.getByLabel(/^Certificado de la autoridad/).fill(files.ca);
      await press(form, "Guardar");
      const shown = ui(root, "hook-secret");
      secret = (await shown.locator("code").textContent()).trim();
      assert.match(secret, /^whsec_/);
      await press(shown, "Ya lo he copiado");
      const one = root.locator(`[data-hook="${NAME}"]`);
      assert.doesNotMatch(await one.innerText(), /clave/);
      await press(one, "Probar");
      await until(() => got.length === 1, "the ping");
      assert.equal(got[0].headers["webhook-signature"], signed(got[0]));
      assert.equal(JSON.parse(got[0].body).type, "ping");
      await one.locator("summary").click();
      await one.getByText("Entregado (204)").waitFor();
      await shot(root, "webhooks");
    });

    step("a rule tells it when a package is made, signed and naming nobody", async () => {
      const { root } = pages;
      await root.goto(`${base}/projects?project=${CODE}`);
      await openTab(root, "Reglas");
      await press(ui(root, "rules"), "Nueva regla");
      const form = ui(root, "rule-form");
      await form.getByLabel("Nombre", { exact: true }).fill("Avisar fuera");
      await form
        .getByRole("combobox", { name: "Qué hace", exact: true })
        .selectOption({ label: "Avisar a un webhook" });
      await form
        .getByRole("combobox", { name: "Webhook", exact: true })
        .selectOption({ label: NAME });
      await form.getByLabel("Nota (opcional)").fill("Nuevo trabajo");
      await shot(root, "regla-webhook");
      await press(form, "Guardar");
      const mine = ui(root, "rules").locator('[data-rule="Avisar fuera"]');
      await press(mine, "Encender");
      await mine.getByText("Encendida", { exact: true }).waitFor();
      await query(
        `insert into work_package (id, project_id, number, type_id, title, status_id, position,
           author_id, created_at, updated_at)
         values ($1, $2, 1, 'task', 'Pintar', 'status-new', 1, $3, 0, 0)`,
        [randomUUID(), project, people.root.userId],
      );
      // As the change that making it leaves, which is what wakes the rules.
      await query(
        `insert into work_change (project_id, package_id, actor_id, kind, at)
         select project_id, id, author_id, 'created', $2::bigint from work_package
         where project_id = $1`,
        [project, Date.now()],
      );
      await until(() => got.length === 2, "the notice of the rule");
      assert.equal(got[1].headers["webhook-signature"], signed(got[1]));
      const said = JSON.parse(got[1].body);
      assert.equal(said.data.ref, `${CODE}-0001`);
      assert.equal(said.data.title, "Pintar");
      assert.equal(said.data.note, "Nuevo trabajo");
      assert.ok(!got[1].body.includes(people.root.userId));
    });

    step("on a phone, whole; and no page failed", async () => {
      const { root } = pages;
      await root.setViewportSize({ width: 390, height: 844 });
      await root.goto(`${base}/projects?tab=configuracion`);
      await root.getByRole("button", { name: "Webhooks", exact: true }).click();
      await root.locator(`[data-hook="${NAME}"]`).waitFor();
      assert.ok(
        await root.evaluate(() => {
          const screen = document.querySelector('[data-ui="window-screen"]');
          return screen.scrollWidth <= screen.clientWidth;
        }),
      );
      await shot(root, "webhooks-movil");
      assert.deepEqual(errors, []);
    });
  });
