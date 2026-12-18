/**
 * Signatures are asked for on a copy of the PDF, in a real browser against the local test stack
 * (project grafito-e2e): the original keeps its file, the copy is shared with the same people,
 * and requests left on an original by an earlier version are signed on a copy too. Not part of
 * `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/signature-copy.e2e.mjs
 *
 * Each run creates fresh "e2ecopy" members.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { storedFile } from "./stored-file.mjs";
import {
  base,
  engines,
  member,
  openDocument,
  openPlace,
  pdf,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";
/** One black pixel: enough to sign with. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const login = (who) => who.email.split("@")[0];

for (const engine of engines) {
  describe(`copia para firmar (${engine})`, () => {
    let browser;
    let owner;
    let signer;
    let mine;
    let theirs;

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      owner = await member("e2ecopy-owner");
      signer = await member("e2ecopy-signer");
      mine = (await signIn(browser, owner)).page;
      theirs = (await signIn(browser, signer)).page;
    });
    after(() => browser?.close());

    const doc = async (id) =>
      (await query(`select * from vault_doc where id = $1 and not deleted`, [id]))[0];
    const digest = async (row) =>
      createHash("sha256")
        .update(await storedFile(query, row.file_key))
        .digest("hex");
    const copiesOf = (id) =>
      query(
        `select d.* from doc_signature_document s join vault_doc d on d.id = s.doc_id
         where s.source_doc_id = $1 and not d.deleted order by s.created_at`,
        [id],
      );

    /** A PDF in the owner's Destino, uploaded as a file manager does. */
    async function upload(name) {
      const response = await fetch(`${base}/dav/Personal/Destino/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: {
          authorization: `Basic ${Buffer.from(`${login(owner)}:${PASSWORD}`).toString("base64")}`,
          "content-type": "application/pdf",
        },
        body: Buffer.from(await pdf(`Original ${name}`), "base64"),
      });
      assert.equal(response.status, 201, await response.text());
      const [row] = await query(`select * from vault_doc where user_id = $1 and file_name = $2`, [
        owner.userId,
        name,
      ]);
      return row;
    }

    async function shareWith(kind, target, title, access) {
      const id = randomUUID();
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, $3, $4, $5, 'shared', $6)`,
        [id, owner.userId, kind, target, title, access],
      );
      await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
        id,
        signer.userId,
        Date.now(),
      ]);
      return id;
    }

    /** The document window in front, with its PDF drawn and its signatures read. */
    async function frontPdf(page, title) {
      const win = page
        .locator('[data-ui="window"][data-focused="true"]')
        .filter({ has: page.locator('[data-ui="pdf-signatures"][data-state="ready"]') });
      if (title)
        await win.locator("header, [data-ui='window-title']").getByText(title).first().waitFor();
      await win.locator('div[data-page="1"]:not([data-text-layer]) canvas').waitFor();
      return win;
    }

    async function askFor(page, win, who) {
      await win.getByRole("button", { name: "Añadir espacio de firma" }).click();
      const sheet = win.locator('div[data-page="1"]:not([data-text-layer])');
      const box = await sheet.boundingBox();
      await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.3);
      await page.getByRole("radio", { name: new RegExp(login(who)) }).click();
      await page.getByRole("button", { name: "Asignar" }).click();
    }

    async function sign(page, win) {
      const box = win.locator('[data-ui="pdf-sign"][data-status="pending"]').first();
      const chooser = page.waitForEvent("filechooser");
      await box.getByRole("button", { name: "Firmar" }).click();
      await (await chooser).setFiles({ name: "firma.png", mimeType: "image/png", buffer: PNG });
      await page
        .locator(
          '[data-ui="window"][data-focused="true"] [data-ui="pdf-sign"][data-status="signed"]',
        )
        .first()
        .waitFor();
    }

    test("pedir una firma crea una copia, y el original no cambia al firmar", async () => {
      const original = await upload("Contrato.pdf");
      const before = await digest(original);
      await shareWith("document", original.id, original.title, "read");
      await mine.reload();
      await openDocument(mine, original.id);
      await askFor(mine, await frontPdf(mine), signer);
      const [copy] = await until(async () => {
        const rows = await copiesOf(original.id);
        return rows.length ? rows : null;
      }, "la copia");
      assert.match(copy.file_name, /^Contrato \(firmas\)\.pdf$/);
      assert.equal(copy.portfolio_id, original.portfolio_id, "in the same folder");
      assert.notEqual(copy.file_key, original.file_key);
      assert.equal(await digest(copy), before, "the same PDF");
      // The copy is what shows now, with its rectangle.
      const win = await frontPdf(mine, "Contrato (firmas)");
      await win.locator('[data-ui="pdf-sign"][data-status="pending"]').waitFor();
      if (process.env.E2E_SHOTS)
        await mine.screenshot({ path: `${process.env.E2E_SHOTS}/firma-copia.png` });

      // The signer finds the copy among what they have to sign, and signs it.
      await theirs.reload();
      await theirs
        .locator("section", { hasText: "Firmas pendientes" })
        .getByText("Contrato (firmas)")
        .click();
      await sign(theirs, await frontPdf(theirs));
      const signed = await doc(copy.id);
      assert.notEqual(signed.file_key, copy.file_key, "the copy carries the stamp");
      const after = await doc(original.id);
      assert.equal(after.file_key, original.file_key, "the original is the same file");
      assert.equal(await digest(after), before);
      assert.equal(
        (await query(`select 1 from doc_signature where doc_id = $1`, [original.id])).length,
        0,
        "and has no requests",
      );
    });

    test("otra firma desde el original va a la misma copia, y el original lleva a ella", async () => {
      const [original] = await query(
        `select * from vault_doc where user_id = $1 and file_name = 'Contrato.pdf'`,
        [owner.userId],
      );
      await mine.reload();
      await openDocument(mine, original.id);
      const win = await frontPdf(mine);
      await win.locator('[data-ui="signing-copy"]').waitFor();
      if (process.env.E2E_SHOTS)
        await mine.screenshot({ path: `${process.env.E2E_SHOTS}/firma-original.png` });
      await askFor(mine, win, owner);
      const [copy, ...more] = await copiesOf(original.id);
      assert.equal(more.length, 0, "still one copy");
      await until(
        async () =>
          (
            await query(
              `select 1 from doc_signature where doc_id = $1 and signer_id = $2 and status = 'pending'`,
              [copy.id, owner.userId],
            )
          ).length === 1,
        "la segunda petición, en la copia",
      );
    });

    test("una petición abierta de antes, en el original, se firma en una copia", async () => {
      const original = await upload("Acta.pdf");
      const before = await digest(original);
      await shareWith("document", original.id, original.title, "read");
      const id = randomUUID();
      await query(
        `insert into doc_signature (id, owner_id, doc_id, signer_id, signer_name, status,
           requested_by, requested_by_name, requested_at, page, box_x, box_y, box_w, box_h)
         values ($1, $2, $3, $4, $5, 'pending', $2, 'e2e', $6, 1, 0.1, 0.1, 0.4, 0.2)`,
        [id, owner.userId, original.id, signer.userId, login(signer), Date.now()],
      );
      await theirs.reload();
      // The window left from before covers the desktop, where the list is.
      await theirs.locator('[data-ui="show-desktop"]').click();
      await theirs
        .locator("section", { hasText: "Firmas pendientes" })
        .getByText("Acta.pdf", { exact: true })
        .click();
      await sign(theirs, await frontPdf(theirs));
      const [copy] = await copiesOf(original.id);
      const [request] = await query(`select * from doc_signature where id = $1`, [id]);
      assert.equal(request.doc_id, copy.id);
      assert.equal(request.status, "signed");
      assert.equal(request.file_after, copy.file_key);
      const after = await doc(original.id);
      assert.equal(after.file_key, original.file_key);
      assert.equal(await digest(after), before);
    });

    test("en una carpeta compartida, quien edita pide la firma y la copia queda en ella", async () => {
      const original = await upload("Informe.pdf");
      const share = await shareWith("portfolio", owner.dest, "Destino", "edit");
      await theirs.reload();
      const shares = await openPlace(theirs, "Compartidos conmigo");
      await shares.locator(`[data-desktop-icon="share:${share}"]`).dblclick();
      await theirs.locator(`[data-desktop-icon="doc:${original.id}"]`).dblclick();
      await askFor(theirs, await frontPdf(theirs), signer);
      const win = await frontPdf(theirs, "Informe (firmas)");
      await sign(theirs, win);
      const [copy] = await copiesOf(original.id);
      assert.equal(copy.portfolio_id, owner.dest);
      assert.equal(copy.uploaded_by, signer.userId, "its space counts for who asked");
      assert.equal((await doc(original.id)).file_key, original.file_key);
    });

    test("con la copia en la papelera, la siguiente petición hace otra", async () => {
      const original = await upload("Anexo.pdf");
      await shareWith("document", original.id, original.title, "read");
      for (const expected of ["Anexo (firmas).pdf", "Anexo (firmas).pdf"]) {
        await mine.reload();
        await openDocument(mine, original.id);
        await askFor(mine, await frontPdf(mine), signer);
        const [copy] = await until(async () => {
          const rows = await copiesOf(original.id);
          return rows.length ? rows : null;
        }, "copia");
        assert.equal(copy.file_name, expected);
        await frontPdf(mine, "Anexo (firmas)");
        const [{ revision }] = await query(
          `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
          [owner.userId],
        );
        await query(
          `update vault_doc set deleted = true, deleted_at = $2, rev = $3 where id = $1`,
          [copy.id, Date.now(), revision],
        );
      }
    });
  });
}
