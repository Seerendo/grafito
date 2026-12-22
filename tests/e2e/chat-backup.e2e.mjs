/**
 * Copies of the chat in the Carpeta Personal, against the local test stack (project grafito-e2e).
 * Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/chat-backup.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;

for (const engine of engines) {
  describe(`copias del chat (${engine})`, () => {
    let browser;
    const people = {};
    const group = randomUUID();
    const name = `Obra ${stamp}`;
    const options = async (page) => {
      await page.getByRole("button", { name: "Opciones de la conversación" }).click();
      await page.getByRole("menuitem", { name: "Guardar una copia" }).click();
      return page.locator('[data-ui="chat-backup"]');
    };
    const notes = async (who) =>
      query(
        `select d.title, d.content, p.name from vault_doc d join vault_portfolio p
           on p.id = d.portfolio_id and p.user_id = d.user_id
         where d.user_id = $1 and p.name = 'Copias del chat' order by d.title`,
        [who.userId],
      );

    before(async () => {
      for (const key of ["ana", "luis"]) {
        const who = await member(`e2ebak-${key}`);
        who.name = `${key} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
      }
      await query(
        `insert into chat_conversation (id, kind, name, last_at, created_at) values ($1, 'group', $2, $3, $3)`,
        [group, name, Date.now()],
      );
      for (const key of ["ana", "luis"])
        await query(
          `insert into chat_member (conversation_id, user_id, role, read_seq, joined_at) values ($1, $2, $3, 0, $4)`,
          [group, people[key].userId, key === "ana" ? "admin" : "member", Date.now()],
        );
      // Enough for several pages and two notes.
      await query(
        `insert into chat_message (conversation_id, seq, id, author_id, author_name, body, created_at)
         select $1, n, gen_random_uuid()::text, $2, $3, 'viejo ' || n || repeat(' texto', 80), $4::bigint + n
         from generate_series(1, 700) n`,
        [group, people.ana.userId, people.ana.name, Date.now() - 86_400_000],
      );
      await query(`update chat_conversation set last_seq = 700 where id = $1`, [group]);
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const key of ["ana", "luis"]) {
        const { page } = await signIn(browser, people[key]);
        page.setDefaultTimeout(FAST);
        page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
        await openPlace(page, "Chat");
        await page.locator('[data-ui="chat-entry"]').filter({ hasText: name }).click();
        people[key].page = page;
      }
    });
    after(() => browser?.close());

    test("quien administra el grupo guarda todo, también lo cifrado", async () => {
      const { page } = people.ana;
      await page.locator('[data-ui="chat-text"]').fill(`secreto-${stamp}`);
      await page.keyboard.press("Enter");
      await page.locator('[data-ui="chat-padlock"][data-closed="true"]').waitFor();
      const dialog = await options(page);
      await dialog.getByRole("button", { name: "Guardar copia" }).click();
      await dialog.getByText("Guardada en «Copias del chat»: 701 mensajes.").waitFor();
      await dialog.getByRole("button", { name: "Listo" }).click();
      let found = [];
      await until(async () => (found = await notes(people.ana)).length === 2, "dos notas", FAST);
      const all = found.map((note) => note.content).join("\n");
      assert.equal(all.match(/viejo \d+ /g).length, 700);
      assert.match(all, new RegExp(`secreto-${stamp}`));
      assert.match(found[0].title, new RegExp(`^${name} \\d{4}-\\d\\d-\\d\\d \\(1\\)$`));
    });

    test("quien no lo administra lo pide, y con la autorización la guarda", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      let dialog = await options(luis);
      assert.equal(await dialog.getByRole("button", { name: "Guardar copia" }).count(), 0);
      await dialog.getByRole("button", { name: "Pedir autorización" }).click();
      await dialog.getByText("Ya lo pediste.").waitFor();
      await luis.keyboard.press("Escape");
      await ana
        .locator('[data-ui="fresh-notices"]')
        .getByText(`${people.luis.name} pide guardar una copia de «${name}»`)
        .waitFor();
      const asked = await options(ana);
      await asked.getByRole("button", { name: `Autorizar a ${people.luis.name}` }).click();
      await asked.getByText("Piden guardar una copia").waitFor({ state: "detached" });
      await ana.keyboard.press("Escape");
      await luis.locator('[data-ui="fresh-notices"]').getByText("te autorizó a guardar").waitFor();
      dialog = await options(luis);
      await dialog.getByText("Autorizado hasta el").waitFor();
      await dialog.getByRole("button", { name: "Guardar copia" }).click();
      await dialog.getByText("701 mensajes.").waitFor();
      await until(async () => (await notes(people.luis)).length === 2, "sus notas", FAST);
    });
  });
}
