/**
 * Finding files (docs/DISCOVERY.md) against the local test stack (project grafito-e2e): the quick
 * preview with Space and from Ctrl+K, search by extension and topic, saved rules, lineage, copies, the
 * suggested folder with its move, and the network of a document. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/discovery.e2e.mjs
 *
 * Each run creates a fresh "e2edis-" member. E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { after, before, describe, test } from "node:test";
import {
  dropTree,
  engines,
  jobEnds,
  member,
  pdf,
  playwright,
  query,
  showFolder,
  signIn,
  until,
} from "./vault-harness.mjs";

const localModel = process.env.GRAFITO_TEST_EMBEDDINGS === "1";
const text = (value) => ({ file: [0, Buffer.from(value).toString("base64"), "text/plain"] });

for (const engine of engines) {
  describe(`encontrar archivos (${engine})`, { concurrency: false }, () => {
    let browser;
    let who;
    let page;
    const id = {};
    const shot = (name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/discovery-${name}.png` })
        : null;
    const palette = async (words) => {
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill(words);
    };

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      who = await member("e2edis");
      ({ page } = await signIn(browser, who));
      const paper = (await pdf("Recibo del agua de marzo")).toString("base64");
      const booklet = async (lines) => {
        const doc = await PDFDocument.create();
        const font = await doc.embedFont(StandardFonts.Helvetica);
        for (const line of lines) {
          const sheet = doc.addPage([550, 760]);
          if (line) sheet.drawText(line, { x: 48, y: 620, size: 21, font });
        }
        return { file: [0, Buffer.from(await doc.save()).toString("base64"), "application/pdf"] };
      };
      await dropTree(page, who.dest, {
        "boletin.pdf": await booklet([
          "Portada centinela",
          "Anexos",
          "",
          "Notificación centinela de Loja",
        ]),
        "manual.pdf": await booklet([
          "Ejecución presupuestaria anual",
          "",
          "Notificación centinela fronteriza",
        ]),
        "costos.txt": text("Control de ejecución presupuestaria anual"),
        ...(localModel
          ? {
              "cartilla.pdf": await booklet([
                "La receta del pan de banana.",
                "",
                "Consulta pediátrica y control del recién nacido.",
              ]),
              "guia.pdf": await booklet([
                "Superficies de una figura geométrica.",
                "Atención médica a niños y bebés.",
              ]),
            }
          : {}),
        Vectores: {
          folder: {
            "campo-uno.txt": text("Inspección de criaderos de Aedes con larvicida en patios"),
            "campo-dos.txt": text("Criaderos de Aedes: larvicida, patios y tanques"),
          },
        },
        "suelto.txt": text("Larvicida para criaderos de Aedes en patios del norte"),
        "recibo.pdf": { file: [0, paper, "application/pdf"] },
        "otro nombre.pdf": { file: [0, paper, "application/pdf"] },
      });
      await jobEnds(page);
      await until(async () => {
        const rows = await query(
          `select d.id, d.file_name, d.portfolio_id, c.ok from vault_doc d
           left join content_index c on c.user_id = d.user_id and c.doc_id = d.id and c.rev = d.rev
           where d.user_id = $1 and d.file_name is not null`,
          [who.userId],
        );
        for (const row of rows) id[row.file_name] = row.id;
        return rows.length === (localModel ? 10 : 8) && rows.every((row) => row.ok);
      }, "all sample files indexed");
      await page.reload();
    });

    after(async () => {
      await browser?.close();
    });

    test("Space shows the selected file and closes it", async () => {
      const win = await showFolder(page, who.dest);
      const panel = page.locator('[data-ui="quick-preview"]');
      await win.locator(`[data-desktop-icon="doc:${id["suelto.txt"]}"]`).click();
      await page.keyboard.press("Space");
      await panel.getByText("Larvicida para criaderos").waitFor();
      await shot("text");
      await page.keyboard.press("Space");
      await panel.waitFor({ state: "detached" });
      await win.locator(`[data-desktop-icon="doc:${id["recibo.pdf"]}"]`).click();
      await page.keyboard.press("Space");
      await panel.locator("canvas").waitFor();
      await shot("pdf");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
    });

    test("Ctrl+K filters by extension, previews and searches by topic", async () => {
      await palette("ext:pdf");
      const options = page.locator("[cmdk-item]");
      await options.filter({ hasText: "recibo" }).waitFor();
      assert.equal(await options.filter({ hasText: "suelto" }).count(), 0);
      await options.filter({ hasText: "recibo" }).locator('[data-ui="search-preview"]').click();
      await page.locator('[data-ui="quick-preview"] canvas').waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[data-ui="quick-preview"]').waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await palette("larvicida tanques");
      await page.locator('[data-ui="search-topic"]').click();
      await page.locator('[data-ui="topic-evidence"]').first().waitFor();
      assert.ok(await options.filter({ hasText: "campo-dos" }).count());
      assert.equal(await options.filter({ hasText: "recibo" }).count(), 0);
      await shot("topic");
      await page.keyboard.press("Escape");
    });

    test("a saved rule filters matching passages by folder and extension", async () => {
      await palette("larvicida in:Vectores ext:txt");
      const results = page.locator("[cmdk-item]");
      await results.filter({ hasText: "campo-dos" }).first().waitFor();
      assert.equal(await results.filter({ hasText: "suelto" }).count(), 0);
      await page.locator('[data-ui="open-spaces"]').click();
      const spaces = page.locator('[data-ui="smart-spaces"]');
      await spaces.locator('[data-ui="space-name"]').fill("Inspecciones");
      await spaces.locator('button[type="submit"]').click();
      await page.locator('[data-ui="open-spaces"]').filter({ hasText: "Inspecciones" }).waitFor();
      await results.filter({ hasText: "campo-uno" }).first().waitFor();
      await shot("space");
      await page.keyboard.press("Escape");
      await page.locator("[cmdk-input]").waitFor({ state: "detached" });
    });

    test("the details find the exact copy, and suggest a folder and move there", async () => {
      const win = await showFolder(page, who.dest);
      await win.locator(`[data-desktop-icon="doc:${id["recibo.pdf"]}"]`).click();
      const organize = win.locator('[data-ui="organize"]');
      await organize.locator('[data-ui="find-copies"]').click();
      const copy = organize.locator('[data-ui="exact-copy"]');
      await copy.filter({ hasText: "otro nombre" }).waitFor();
      assert.equal(await copy.count(), 1);
      await win.locator(`[data-desktop-icon="doc:${id["suelto.txt"]}"]`).click();
      const network = win.locator('[data-ui="file-connections"]');
      await network.locator('[data-ui="compare-content"]').check();
      await network.locator('[data-ui="connection-node"]').first().waitFor();
      await network.locator('[data-ui="connection-depth"]').click();
      await network.locator('[data-ui="connection-tree"]').waitFor();
      await network.getByRole("button", { name: "Acercar la red" }).click();
      await network.getByText("125%", { exact: true }).waitFor();
      await shot("details");
      await organize.locator('[data-ui="suggest-folder"]').click();
      await organize.getByText(/Vectores/).waitFor();
      await organize.locator('[data-ui="confirm-folder"]').click();
      await until(async () => {
        const [row] = await query(
          `select p.name from vault_doc d join vault_portfolio p
             on p.id = d.portfolio_id and p.user_id = d.user_id where d.id = $1`,
          [id["suelto.txt"]],
        );
        return row?.name === "Vectores";
      }, "the file in the suggested folder");
    });

    test("reopening the space includes the file moved into scope", async () => {
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      await palette("ext:pdf");
      await page.locator('[data-ui="open-spaces"]').click();
      await page.locator('[data-ui="space-open"]').filter({ hasText: "Inspecciones" }).click();
      assert.equal(
        await page.locator("[cmdk-input]").inputValue(),
        "larvicida in:Vectores ext:txt",
      );
      await page.locator("[cmdk-item]").filter({ hasText: "suelto" }).first().waitFor();
      const manager = page.locator('[data-ui="open-spaces"]');
      await manager.click();
      const spaces = page.locator('[data-ui="smart-spaces"]');
      await spaces.getByRole("button", { name: "Editar Inspecciones" }).click();
      await spaces.locator('[data-ui="space-name"]').fill("Patios");
      await spaces.locator('button[type="submit"]').click();
      await manager.filter({ hasText: "Patios" }).click();
      await spaces.getByRole("button", { name: "Quitar Patios" }).click();
      await spaces.getByRole("button", { name: "Quitar", exact: true }).click();
      await spaces.locator('[data-ui="space-open"]').waitFor({ state: "detached" });
      await spaces.getByRole("button", { name: "Cerrar", exact: true }).click();
      await manager.waitFor();
      assert.equal((await manager.innerText()).trim(), "Espacios inteligentes");
      await page.locator("[cmdk-item]").filter({ hasText: "suelto" }).first().waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[cmdk-input]").waitFor({ state: "detached" });
    });

    test("creating a note from a PDF records the source after synchronization", async () => {
      const win = await showFolder(page, who.dest);
      const icon = win.locator(`[data-desktop-icon="doc:${id["recibo.pdf"]}"]`);
      await icon.click();
      const timeline = win.locator('[data-ui="document-timeline"]');
      await timeline.locator('button[aria-expanded="false"]').click();
      await timeline.locator('[data-ui="derive-note"]').click();
      await until(async () => {
        const rows = await query(
          `select d.title from vault_derivation l join vault_doc d on d.user_id=l.user_id and d.id=l.child
             where l.user_id=$1 and l.parent=$2 and d.kind='markdown'`,
          [who.userId, id["recibo.pdf"]],
        );
        return rows.length === 1;
      }, "the note derived from the receipt");
    });

    test("compare two PDF excerpts, follow only the selected passage and open the target page", async () => {
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      await palette("boletin ext:pdf");
      await page
        .locator("[cmdk-item]")
        .filter({ hasText: "boletin" })
        .locator('[data-ui="search-connections"]')
        .click();
      const network = page.locator('[data-ui="dialog"] [data-ui="file-connections"]');
      await network.locator('[data-ui="compare-content"]').check();
      const pair = network.locator('[data-ui="passage-pair"]').filter({ hasText: "manual" });
      await pair.locator("summary").click();
      const from = pair.locator('[data-ui="pair-source"]');
      const to = pair.locator('[data-ui="pair-target"]');
      assert.match(await from.innerText(), /Pág. 4/);
      assert.match(await to.innerText(), /Pág. 3/);
      assert.match(await from.innerText(), /Notificación centinela de Loja/);
      assert.match(await to.innerText(), /Notificación centinela fronteriza/);
      await to.scrollIntoViewIfNeeded();
      await shot("paired");
      await to.locator('[data-ui="follow-passage"]').click();
      await network
        .locator('[data-ui="connection-focus"]')
        .filter({ hasText: "centinela fronteriza" })
        .waitFor();
      await network.locator('[data-ui="connection-node"]').filter({ hasText: "boletin" }).waitFor();
      assert.equal(
        await network.locator('[data-ui="connection-node"]').filter({ hasText: "costos" }).count(),
        0,
      );
      await shot("pinned");
      await network.getByRole("button", { name: "Comparar todo el documento" }).click();
      await network.locator('[data-ui="connection-node"]').filter({ hasText: "costos" }).waitFor();
      await network.getByRole("button", { name: "Atrás", exact: true }).click();
      await network
        .locator('[data-ui="connection-focus"]')
        .filter({ hasText: "centinela fronteriza" })
        .waitFor();
      await network.getByRole("button", { name: "Atrás", exact: true }).click();
      await pair.locator("summary").click();
      await to.locator('[data-ui="open-passage"]').click();
      const current = page.locator('[data-ui="pdf-page"]').filter({ hasText: "3 / 3" });
      await current.waitFor();
      const search = page.locator('[data-ui="pdf-find"]').last();
      await until(
        async () => (await search.innerText()).includes("1 de 1"),
        "the matched phrase in manual.pdf",
      );
      assert.equal(await search.locator("input").inputValue(), "Notificación centinela");
      await shot("pair-open");
    });

    if (localModel)
      test("the local model connects paraphrases on distinct pages in the details pane", async () => {
        await page.reload();
        await page.locator('[data-ui="taskbar"]').waitFor();
        const win = await showFolder(page, who.dest);
        await win.locator(`[data-desktop-icon="doc:${id["cartilla.pdf"]}"]`).click();
        const network = win.locator('[data-ui="file-connections"]');
        await network.locator('[data-ui="compare-content"]').check();
        const pair = network.locator('[data-ui="passage-pair"]').filter({ hasText: "guia" });
        await pair.locator("summary").click();
        assert.match(await pair.innerText(), /El modelo local sugiere/);
        const source = pair.locator('[data-ui="pair-source"]');
        const target = pair.locator('[data-ui="pair-target"]');
        assert.match(await source.innerText(), /Pág. 3/);
        assert.match(await target.innerText(), /Pág. 2/);
        assert.match(await target.innerText(), /Atención médica a niños y bebés/);
        await target.scrollIntoViewIfNeeded();
        await shot("local-meaning");
        await source.locator('[data-ui="open-passage"]').click();
        const search = page.locator('[data-ui="pdf-find"]').last();
        await until(
          async () => (await search.innerText()).includes("1 de 1"),
          "the source citation",
        );
        assert.match(await search.locator("input").inputValue(), /Consulta pediátrica/);
      });
    test("a citation opens the correct PDF page across an empty sheet", async () => {
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      await palette("notificacion centinela ext:pdf");
      await page.locator('[data-ui="search-topic"]').click();
      const result = page.locator("[cmdk-item]").filter({ hasText: "boletin" });
      const quote = result.locator('[data-ui="topic-passage"]');
      await quote.waitFor();
      assert.match(await quote.innerText(), /Pág. 4/);
      assert.match(await quote.innerText(), /Notificación centinela de Loja/);
      await shot("evidence");
      await quote.click();
      const current = page.locator('[data-ui="pdf-page"]').last();
      await until(async () => (await current.innerText()).trim() === "4 / 4", "the cited page");
      const search = page.locator('[data-ui="pdf-find"]').last();
      await until(
        async () => (await search.innerText()).includes("1 de 1"),
        "the highlighted citation",
      );
      assert.equal(await search.locator("input").inputValue(), "Notificación centinela");
      await shot("landing");
    });
  });
}
