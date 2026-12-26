/**
 * What a shared note lets somebody do changes while they have it open, in a real browser against
 * the local test stack (project grafito-e2e): the owner shares it for reading, then for editing,
 * both write at once, and then takes it back. Two people, each with their own session. Not part
 * of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/share-changes.e2e.mjs
 *
 * Each run creates two fresh members.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  engines,
  iconOf,
  member,
  openDocument,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

for (const engine of engines) {
  describe(`cambios en lo compartido (${engine})`, () => {
    let browser;
    let owner;
    let guest;
    let mine;
    let theirs;
    let docId;

    const stored = async () =>
      (await query(`select content from vault_doc where id = $1`, [docId]))[0].content;

    before(async () => {
      browser = await (engine === "chrome"
        ? playwright.chromium.launch({ channel: "chrome" })
        : playwright[engine].launch());
      owner = await member("e2echo");
      guest = await member("e2echg");
      docId = `${owner.dest}-cambia`;
      await query(
        `insert into vault_doc (user_id, id, title, kind, portfolio_id, content, created_at,
           updated_at, created_by, updated_by, rev)
         values ($1, $2, 'Nota que cambia', 'markdown', null, $3, $4, $4, $1, $1, 1)`,
        [owner.userId, docId, "Texto inicial.", Date.now() - 60_000],
      );
      mine = (await signIn(browser, owner)).page;
      theirs = (await signIn(browser, guest)).page;
    });
    after(() => browser?.close());

    /** The owner shares the note as the dialog does it. */
    async function share(access) {
      await mine.locator('[data-ui="show-desktop"]').click();
      await (await iconOf(mine, `doc:${docId}`)).click({ button: "right" });
      await mine.getByRole("menuitem", { name: /^Compartir/ }).click();
      const dialog = mine.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Compartida" }).click();
      await dialog.getByRole("radio", { name: access }).click();
      const login = guest.email.split("@")[0];
      await dialog.getByPlaceholder("Buscar usuario u organización").fill(login);
      const person = dialog.getByRole("checkbox", { name: new RegExp(login) });
      await person.waitFor();
      if ((await person.getAttribute("aria-checked")) !== "true") await person.click();
      await dialog.getByRole("button", { name: "Guardar" }).click();
      const row = async () =>
        (
          await query(
            `select s.access from share_item s join share_grant g on g.share_id = s.id
             where s.target_id = $1 and g.user_id = $2`,
            [docId, guest.userId],
          )
        )[0]?.access;
      await until(
        async () => (await row()) === (access === "Solo lectura" ? "read" : "edit"),
        access,
      );
      await mine.keyboard.press("Escape");
      if (await dialog.count()) await dialog.getByRole("button", { name: "Cerrar" }).last().click();
    }

    const myText = () => mine.getByLabel("Contenido de la nota");
    const theirText = () => theirs.getByLabel("Editar Nota que cambia");
    const edit = (page) => page.getByRole("button", { name: "Editar", exact: true });

    test("compartida para leer: se lee y no se edita", async () => {
      await share("Solo lectura");
      await theirs.reload();
      await openPlace(theirs, "Compartidos conmigo");
      await theirs.locator(`[data-desktop-icon^="share:"]`).dblclick();
      await theirs.getByText("Texto inicial.").first().waitFor();
      assert.equal(await edit(theirs).count(), 0);
    });

    test("al pasar a editar, quien la tiene abierta puede editarla, y las dos a la vez", async () => {
      await share("Puede editar");
      await edit(theirs).waitFor();
      await edit(theirs).click();
      await openDocument(mine, docId);
      await edit(mine).click();
      await myText().press("Control+Home");
      await theirText().press("Control+End");
      const a = "La dueña escribe esto al principio. ";
      const b = " La invitada escribe esto al final.";
      await Promise.all([
        mine.keyboard.type(a, { delay: 60 }),
        theirs.keyboard.type(b, { delay: 60 }),
      ]);
      await until(async () => (await stored()) === `${a}Texto inicial.${b}`, "las dos partes");
      await until(async () => (await theirText().inputValue()) === (await stored()), "al día");
    });

    test("al retirarla, deja de verse y lo que se escriba ya no llega", async () => {
      const before = await stored();
      await mine.locator('[data-ui="show-desktop"]').click();
      await (await iconOf(mine, `doc:${docId}`)).click({ button: "right" });
      await mine.getByRole("menuitem", { name: /^Compartir/ }).click();
      await mine.getByRole("dialog").getByRole("button", { name: "Revocar" }).click();
      await until(
        async () =>
          !(await query(`select 1 from share_grant where user_id = $1`, [guest.userId])).length,
        "sin acceso",
      );
      if (await theirText().count())
        await theirText()
          .press("Control+End")
          .then(() => theirs.keyboard.type(" Después de retirarla."))
          .catch(() => undefined);
      await theirText().waitFor({ state: "detached" });
      if (process.env.E2E_SHOTS)
        await theirs.screenshot({ path: `${process.env.E2E_SHOTS}/retirada.png` });
      assert.equal(await stored(), before);
      await theirs.reload();
      await openPlace(theirs, "Compartidos conmigo");
      await theirs.waitForTimeout(1500);
      assert.equal(await theirs.locator(`[data-desktop-icon^="share:"]`).count(), 0);
    });
  });
}
