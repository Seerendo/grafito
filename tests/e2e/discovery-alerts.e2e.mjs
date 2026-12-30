/** Run against the isolated Grafito stack using the settings in discovery.e2e.mjs. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dropTree,
  engines,
  jobEnds,
  member,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const file = (value) => ({ file: [0, Buffer.from(value).toString("base64"), "text/plain"] });
const source =
  "Vigilancia epidemiológica de dengue por cantones y provincias del sur de Ecuador con registro semanal de casos y análisis de brotes comunitarios para equipos territoriales y hospitales de referencia";
for (const engine of engines)
  test(`private discoveries, filters and new research alerts (${engine})`, async (t) => {
    const browser = await playwright.chromium.launch(
      engine === "chrome" ? { channel: "chrome" } : {},
    );

    const who = await member("e2ealerts");
    const { page } = await signIn(browser, who);
    const shot = async (name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/alerts-${name}.png` })
        : null;
    t.after(async () => {
      try {
        if (!page.isClosed()) await shot("end");
      } finally {
        await browser.close();
      }
    });
    await dropTree(page, who.dest, {
      "Vigilancia.txt": file(source),
      "Borrador.txt": file(source.replace("semanal", "mensual")),
      "Copia.txt": file(source),
      "Extracto.txt": file(
        "Introducción a los sistemas geográficos para uso urbano. " +
          source.split(" ").slice(0, 14).join(" ") +
          " Un anexo sobre presupuesto anual de carreteras y modelos financieros para entidades municipales.",
      ),
      "Vectores.txt": file("Dengue epidemiológica vigilancia brotes comunitarios"),
      "Otro.txt": file("Música instrumental y partituras"),
    });
    await jobEnds(page);
    const indexed = async (count) =>
      until(async () => {
        const [row] = await query(
          "select count(*)::int n from content_index c join vault_doc d on d.user_id=c.user_id and d.id=c.doc_id where d.user_id=$1 and c.ok and c.chars>0 and d.kind='file'",
          [who.userId],
        );
        return row.n === count;
      }, "new files indexed");
    await indexed(6);
    await page.reload();
    await page.locator('[data-ui="taskbar"]').waitFor();
    const discover = page.locator('[data-ui="graph-discovery"]');
    await until(async () => {
      if (await discover.isVisible()) return true;
      await page.keyboard.press("Control+g");
      return discover.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      );
    }, "graph plugin available");
    await discover.click();
    const panel = page.locator('[data-ui="discovery-panel"]');
    await panel.locator('[data-ui="discovery-search"]').fill("Vigilancia");
    await panel.locator('[data-ui="discovery-pick"]').click();
    for (const type of ["version", "same", "partial", "similar"])
      await panel.locator(`[data-ui="finding"][data-kind="${type}"]`).first().waitFor();
    const count = page.locator('[data-ui="discovery-count"]');
    const total = async () => Number((await count.innerText()).match(/\d+/)[0]);
    const before = await total();
    assert.ok(before >= 4);
    const matching = panel.locator('[data-ui="discovery-filter"][data-kind="version"]');
    await matching.click();
    await until(async () => (await total()) === before - 1, "filtered edge disappears");
    assert.equal(await panel.locator('[data-ui="finding"][data-kind="version"]').count(), 0);
    await matching.click();
    await until(async () => (await total()) === before, "filtered edge returns");
    assert.match(await count.locator("..").innerText(), /0 vínculos/);
    const follow = panel.locator('[data-ui="watch-research"]');
    await follow.click();
    await until(
      async () => (await follow.getAttribute("aria-pressed")) === "true",
      "new watch active",
    );
    await shot("graph");
    const toggle = page.getByRole("button", { name: "3D", exact: true });
    if (await toggle.count()) {
      await toggle.click();
      await until(async () => (await toggle.getAttribute("aria-pressed")) === "true", "3D enabled");
      const scene = page.locator('[aria-label="Grafo de documentos en 3D"] canvas');
      await scene.waitFor();
      // The layout worker needs to deliver positions before the first labels can be painted.
      await until(
        async () =>
          scene.evaluate((canvas) => {
            const labels = canvas.parentElement?.nextElementSibling;
            if (!(labels instanceof HTMLCanvasElement) || !labels.width || !labels.height)
              return false;
            const ctx = labels.getContext("2d");
            return ctx
              .getImageData(0, 0, labels.width, labels.height)
              .data.some((v, i) => i % 4 === 3 && v > 0);
          }),
        "3D graph layout drawn",
      );
      assert.equal(await total(), before);
      await shot("graph-3d");
      await toggle.click();
    }
    await page.reload();
    await page.locator('[data-ui="taskbar"]').waitFor();
    assert.equal(await page.locator('[data-ui="research-alerts"]').count(), 0);
    await dropTree(page, who.dest, {
      "Actualización.txt": file(source.replace("semanal", "quincenal")),
    });
    await jobEnds(page);
    await indexed(7);
    await page.locator('[data-ui="research-alerts"]').click({ timeout: 45000 });
    const alerts = panel.locator('[data-ui="graph-alerts"]');
    await alerts.filter({ hasText: "Actualización" }).waitFor();
    assert.match(await alerts.innerText(), /Vigilancia/);
    assert.match(await alerts.innerText(), /Posible versión/);
    await shot("alert");
    await alerts.locator('[data-ui="dismiss-discovery"]').click();
    await alerts.waitFor({ state: "detached" });
    await follow.click();
    await until(
      async () => (await follow.getAttribute("aria-pressed")) === "false",
      "stop watching",
    );
    await page.locator('[data-ui="graph-discovery"]').click();
    await panel.waitFor({ state: "detached" });
    assert.equal(await count.count(), 0);
  });
