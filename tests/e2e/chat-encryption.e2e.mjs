/**
 * The end-to-end encryption of the chat, against the local test stack (project grafito-e2e): the
 * recovery code, what the server gets to see, a second browser, whoever comes and goes, and a new
 * key. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/chat-encryption.e2e.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { makeKey, makePair, wrap } from "../../src/domain/chat-crypto.ts";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
const SHOTS = process.env.E2E_SHOTS;

for (const engine of engines) {
  describe(`cifrado del chat (${engine})`, () => {
    let browser;
    const people = {};
    const codes = {};
    const field = (page) => page.locator('[data-ui="chat-text"]');
    const messages = (page) => page.locator('[data-ui="chat-messages"]');
    const padlock = (page, closed) =>
      page.locator(`[data-ui="chat-padlock"][data-closed="${closed}"]`);
    const shot = (page, file) => SHOTS && page.screenshot({ path: `${SHOTS}/${file}.png` });
    const write = async (page, text) => {
      await field(page).fill(text);
      await page.keyboard.press("Enter");
      await until(
        async () => (await page.locator('[data-ui="chat-pending"]').count()) === 0,
        "enviado",
        FAST,
      );
      await messages(page).getByText(text).first().waitFor();
    };
    const enter = async (key) => {
      const { page } = await signIn(browser, people[key], { unprotected: true });
      page.setDefaultTimeout(FAST);
      page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
      await openPlace(page, "Chat");
      return page;
    };
    const protect = async (page) => {
      const panel = page.locator('[data-ui="chat-protect"]');
      const code = await panel.locator('[data-ui="chat-recovery"]').innerText();
      await panel.getByRole("checkbox").check();
      await panel.getByRole("button", { name: "Continuar" }).click();
      await panel.waitFor({ state: "detached" });
      return code.trim();
    };
    const talkTo = async (page, name) => {
      await page.getByRole("button", { name: "Nueva conversación" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("searchbox").fill(name);
      await dialog.locator('[data-ui="chat-people"]').getByRole("button", { name }).click();
      await dialog.waitFor({ state: "detached" });
    };
    const entry = (page, name) => page.locator('[data-ui="chat-entry"]').filter({ hasText: name });
    const kept = (word) =>
      query(`select seq, body, epoch from chat_message where body like $1`, [`%${word}%`]);

    before(async () => {
      for (const key of ["ana", "luis", "eva"]) {
        const who = await member(`e2eenc-${key}`);
        who.name = `${key[0].toUpperCase()}${key.slice(1)} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
      }
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
    });
    after(() => browser?.close());

    test("al abrir el chat por primera vez se da el código, y hasta guardarlo no hay clave", async () => {
      const page = await enter("ana");
      people.ana.page = page;
      const panel = page.locator('[data-ui="chat-protect"]');
      await panel.locator('[data-ui="chat-recovery"]').waitFor();
      assert.equal(await panel.getByRole("button", { name: "Continuar" }).isEnabled(), false);
      await shot(page, "e-codigo");
      const has = () =>
        query(`select backup, public_key from chat_identity where user_id = $1`, [
          people.ana.userId,
        ]);
      assert.equal((await has()).length, 0);
      codes.ana = await protect(page);
      const [row] = await has();
      assert.ok(row.backup.length > 100);
      await page.reload();
      await page.locator('[data-ui="chat"]').waitFor();
      assert.equal(await page.locator('[data-ui="chat-unlock"]').count(), 0);
    });

    test("mientras la otra persona no abra el chat se dice que va sin cifrar; después, se cifra", async () => {
      const { page } = people.ana;
      await talkTo(page, people.luis.name);
      await padlock(page, false).waitFor();
      await write(page, `abierto-${stamp}`);
      assert.equal((await kept(`abierto-${stamp}`)).length, 1);
      const luis = await enter("luis");
      people.luis.page = luis;
      codes.luis = await protect(luis);
      await entry(luis, people.ana.name).click();
      await messages(luis).getByText(`abierto-${stamp}`).waitFor();
      await write(page, `secreto-${stamp} con **negrita**`.replaceAll("**", ""));
      await padlock(page, true).waitFor();
      await messages(luis).getByText(`secreto-${stamp}`).waitFor();
      await padlock(luis, true).waitFor();
      assert.equal((await kept(`secreto-${stamp}`)).length, 0, "el servidor no lo tiene en claro");
      await write(luis, `respuesta-${stamp}`);
      await messages(page).getByText(`respuesta-${stamp}`).waitFor();
      const rows = await query(
        `select m.epoch, m.body from chat_message m join chat_member x on x.conversation_id = m.conversation_id
         where x.user_id = $1 order by m.seq`,
        [people.luis.userId],
      );
      assert.deepEqual(
        rows.map((row) => row.epoch),
        [null, 1, 1],
      );
    });

    test("editar, responder, el aviso y la búsqueda funcionan con lo cifrado", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await messages(ana).getByText(`secreto-${stamp}`).click({ button: "right" });
      await ana.getByRole("menuitem", { name: "Editar" }).click();
      await field(ana).fill(`corregido-${stamp} Ñandú`);
      await ana.keyboard.press("Enter");
      await messages(luis).getByText(`corregido-${stamp}`).waitFor();
      assert.equal((await kept(`corregido-${stamp}`)).length, 0);
      await messages(luis).getByText(`corregido-${stamp}`).click({ button: "right" });
      await luis.getByRole("menuitem", { name: "Responder" }).click();
      await write(luis, "vale");
      await ana.locator('[data-ui="chat-quote"]').getByText(`corregido-${stamp}`).waitFor();
      await luis.getByRole("searchbox", { name: "Buscar en el chat" }).fill("nandu");
      await luis.locator('[data-ui="chat-hits"]').getByText(`corregido-${stamp}`).waitFor();
      await luis.getByRole("searchbox", { name: "Buscar en el chat" }).fill("");
      // With the chat closed the notice still says what it is.
      await luis
        .locator('[data-ui="window"]')
        .getByRole("button", { name: "Cerrar" })
        .first()
        .click();
      await luis.locator('[data-ui="chat"]').waitFor({ state: "detached" });
      await write(ana, `aviso-${stamp}`);
      await luis.locator('[data-ui="chat-notices"]').getByText(`aviso-${stamp}`).click();
      await messages(luis).getByText(`aviso-${stamp}`).waitFor();
    });

    test("otro navegador no lee nada hasta escribir el código", async () => {
      const page = await enter("ana");
      const bar = page.locator('[data-ui="chat-unlock"]');
      await bar.waitFor();
      await page.locator('[data-ui="chat-entry"][title*="Mensaje cifrado"]').first().click();
      await page.locator('[data-ui="chat-locked"]').first().waitFor();
      await messages(page).getByText(`abierto-${stamp}`).waitFor();
      await shot(page, "e-cerrado");
      // What is not found may be in what cannot be read here: it is said.
      await page.setViewportSize({ width: 382, height: 700 });
      await page.locator('[data-ui="chat"]').getByRole("button", { name: "Atrás" }).click();
      const search = page.getByRole("searchbox", { name: "Buscar en el chat" });
      const hits = page.locator('[data-ui="chat-hits"]');
      const closed = page.locator('[data-ui="chat-hits-closed"]');
      await search.fill(`inexistente-${stamp}`);
      await hits.getByText("Ningún mensaje de los que este navegador puede leer").waitFor();
      await closed.getByText("en ellos no se ha buscado").waitFor();
      await shot(page, "e-busqueda-cerrada");
      await search.fill(`abierto-${stamp}`);
      await hits
        .getByRole("button")
        .filter({ hasText: `abierto-${stamp}` })
        .waitFor();
      await closed.waitFor();
      await search.fill("");
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.locator('[data-ui="chat-entry"][title*="Mensaje cifrado"]').first().click();
      await bar.getByRole("textbox").fill("0000-0000-0000-0000-0000-0000-0000");
      await bar.getByRole("button", { name: "Desbloquear" }).click();
      await bar.getByText("Ese no es tu código.").waitFor();
      await bar.getByRole("textbox").fill(codes.ana.toLowerCase());
      await bar.getByRole("button", { name: "Desbloquear" }).click();
      await messages(page).getByText(`corregido-${stamp}`).first().waitFor();
      assert.equal(await page.locator('[data-ui="chat-locked"]').count(), 0);
      await search.fill(`inexistente-${stamp}`);
      await hits.getByText("Ningún mensaje dice eso.").waitFor();
      assert.equal(await closed.count(), 0, "all of it was read");
      await search.fill("");
      await write(page, `desde-otro-${stamp}`);
      await messages(people.luis.page).getByText(`desde-otro-${stamp}`).waitFor();
      await page.context().close();
    });

    test("en un grupo, quien llega lee lo de antes y quien sale no lee lo de después", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      const name = `Obra ${stamp}`;
      await ana.getByRole("button", { name: "Nueva conversación" }).first().click();
      const dialog = ana.getByRole("dialog");
      await dialog.getByRole("button", { name: "Nuevo grupo" }).click();
      await dialog.getByLabel("Nombre del grupo").fill(name);
      const choose = async (box, who) => {
        await box.getByRole("searchbox").fill(who.name);
        await box
          .locator('[data-ui="chat-people"]')
          .getByRole("button", { name: who.name })
          .click();
      };
      await choose(dialog, people.luis);
      await dialog.getByRole("button", { name: "Crear grupo" }).click();
      await dialog.waitFor({ state: "detached" });
      await write(ana, `grupo-${stamp}`);
      await padlock(ana, true).waitFor();
      await entry(luis, name).click();
      await messages(luis).getByText(`grupo-${stamp}`).waitFor();

      // Eva is added before she ever opens the chat.
      const [{ id }] = await query(`select id from chat_conversation where name = $1`, [name]);
      await ana.getByRole("button", { name: "Personas" }).click();
      const members = ana.getByRole("dialog");
      await members.getByRole("button", { name: "Añadir" }).first().click();
      await choose(members, people.eva);
      await members.getByRole("button", { name: "Añadir" }).last().click();
      await until(
        async () =>
          (await query(`select 1 from chat_member where conversation_id = $1`, [id])).length === 3,
        "Eva está",
        FAST,
      );
      await ana.keyboard.press("Escape");
      const eva = await enter("eva");
      people.eva.page = eva;
      codes.eva = await protect(eva);
      await entry(eva, name).click();
      await messages(eva).getByText(`grupo-${stamp}`).waitFor();
      await write(eva, `hola-de-eva-${stamp}`);
      await messages(ana).getByText(`hola-de-eva-${stamp}`).waitFor();

      await ana.getByRole("button", { name: "Personas" }).click();
      await ana
        .getByRole("dialog")
        .getByRole("button", { name: new RegExp(`(Quitar|Sacar).*${people.eva.name}`) })
        .click();
      await until(
        async () =>
          (await query(`select 1 from chat_member where conversation_id = $1`, [id])).length === 2,
        "Eva salió",
        FAST,
      );
      await ana.keyboard.press("Escape");
      await write(ana, `sin-eva-${stamp}`);
      await messages(luis).getByText(`sin-eva-${stamp}`).waitFor();
      const keys = await query(
        `select epoch, count(*)::int as n from chat_key where conversation_id = $1 group by epoch order by epoch`,
        [id],
      );
      assert.deepEqual(keys, [
        { epoch: 1, n: 2 },
        { epoch: 2, n: 2 },
      ]);
    });

    test("un código nuevo deja sin valor el anterior", async () => {
      const { page } = people.ana;
      await page.getByRole("button", { name: "Cifrado del chat" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Código nuevo" }).click();
      const old = codes.ana;
      codes.ana = (await dialog.locator('[data-ui="chat-recovery"]').innerText()).trim();
      await dialog.getByRole("checkbox").check();
      await dialog.getByRole("button", { name: "Continuar" }).click();
      await dialog.waitFor({ state: "detached" });
      const other = await enter("ana");
      const bar = other.locator('[data-ui="chat-unlock"]');
      await bar.getByRole("textbox").fill(old);
      await bar.getByRole("button", { name: "Desbloquear" }).click();
      await bar.getByText("Ese no es tu código.").waitFor();
      await bar.getByRole("textbox").fill(codes.ana);
      await bar.getByRole("button", { name: "Desbloquear" }).click();
      await bar.waitFor({ state: "detached" });
      await other.context().close();
    });

    const digits = async (page) => {
      const shown = page.locator('[data-ui="chat-number-digits"]');
      await shown.waitFor();
      return (await shown.innerText()).replace(/\D/g, "");
    };
    const openLock = async (page) => {
      await page.locator('[data-ui="chat-padlock"]').click();
      await page.locator('[data-ui="chat-number"]').waitFor();
    };
    const closeLock = async (page) => {
      await page.keyboard.press("Escape");
      await page.locator('[data-ui="chat-number"]').waitFor({ state: "detached" });
    };
    const direct = async () =>
      (
        await query(
          `select c.id, c.epoch from chat_conversation c
           join chat_member a on a.conversation_id = c.id and a.user_id = $1
           join chat_member l on l.conversation_id = c.id and l.user_id = $2
           where c.kind = 'direct'`,
          [people.ana.userId, people.luis.userId],
        )
      )[0];
    const publicKey = async (who) =>
      (await query(`select public_key from chat_identity where user_id = $1`, [who.userId]))[0]
        .public_key;

    test("los dos ven el mismo número, y compararlo se recuerda", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await entry(ana, people.luis.name).click();
      await entry(luis, people.ana.name).click();
      await openLock(ana);
      await openLock(luis);
      const number = await digits(ana);
      assert.equal(number.length, 60);
      assert.equal(await digits(luis), number);
      await shot(ana, "e-numero");
      await ana.setViewportSize({ width: 375, height: 740 });
      assert.ok(
        await ana.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      );
      await shot(ana, "e-numero-movil");
      await ana.setViewportSize({ width: 1280, height: 800 });
      await ana.getByRole("button", { name: "Es el mismo" }).click();
      await ana.getByText("Comparado en este navegador").waitFor();
      await closeLock(ana);
      await closeLock(luis);
      await ana.reload();
      await entry(ana, people.luis.name).click();
      await ana.locator('[data-ui="chat-padlock"][data-check="same"]').waitFor();
      await write(ana, `comparado-${stamp}`);
      await messages(luis).getByText(`comparado-${stamp}`).waitFor();
    });

    test("una clave que no dio nadie de la conversación se cambia antes de dar el número", async () => {
      // What whoever controls the server could do with the public keys: give everybody one of its own.
      const { id, epoch } = await direct();
      const forged = makeKey();
      for (const who of [people.ana, people.luis])
        await query(
          `update chat_key set wrapped = $1 where conversation_id = $2 and epoch = $3 and user_id = $4`,
          [await wrap(forged, await publicKey(who), id, epoch, null), id, epoch, who.userId],
        );
      const [ana, luis] = [people.ana.page, people.luis.page];
      await luis.reload();
      await entry(luis, people.ana.name).click();
      await openLock(luis);
      const number = await digits(luis);
      assert.ok((await direct()).epoch > epoch, "la conversación tiene otra clave");
      await ana.reload();
      await entry(ana, people.luis.name).click();
      await openLock(ana);
      assert.equal(await digits(ana), number);
      await closeLock(ana);
      await closeLock(luis);
      await write(ana, `clave-nuestra-${stamp}`);
      await messages(luis).getByText(`clave-nuestra-${stamp}`).waitFor();
    });

    test("con una clave cambiada en el servidor, quien comparó no escribe ni la entrega", async () => {
      const { id } = await direct();
      const [ana, real] = [people.ana.page, await publicKey(people.luis)];
      const fake = (await makePair()).publicKey;
      const swap = (value) =>
        query(`update chat_identity set public_key = $1 where user_id = $2`, [
          value,
          people.luis.userId,
        ]);
      const mine = await query(`select * from chat_key where conversation_id = $1`, [id]);
      await swap(fake);
      await query(`delete from chat_key where conversation_id = $1 and user_id = $2`, [
        id,
        people.luis.userId,
      ]);
      await query(`update chat_conversation set stale = true where id = $1`, [id]);
      await ana.reload();
      await entry(ana, people.luis.name).click();
      await ana.locator('[data-ui="chat-padlock"][data-check="changed"]').waitFor();
      await field(ana).fill(`no-sale-${stamp}`);
      await ana.keyboard.press("Enter");
      await ana.getByText("El número de esta conversación cambió.").first().waitFor();
      await openLock(ana);
      await ana.getByRole("button", { name: "Seguir con la clave nueva" }).waitFor();
      assert.equal(await ana.locator('[data-ui="chat-number-digits"]').count(), 0);
      await shot(ana, "e-numero-cambio");
      assert.equal(
        (
          await query(`select 1 from chat_key where conversation_id = $1 and user_id = $2`, [
            id,
            people.luis.userId,
          ])
        ).length,
        0,
        "nada se entregó a la otra clave",
      );
      await closeLock(ana);
      await swap(real);
      for (const row of mine.filter((one) => one.user_id === people.luis.userId))
        await query(
          `insert into chat_key (conversation_id, epoch, user_id, wrapped) values ($1, $2, $3, $4)`,
          [id, row.epoch, row.user_id, row.wrapped],
        );
      await ana.reload();
      await entry(ana, people.luis.name).click();
      await ana.locator('[data-ui="chat-padlock"][data-check="same"]').waitFor();
    });

    test("sin código ni navegador, una clave nueva: lo de antes no se lee, lo nuevo sí, y se dice", async () => {
      const other = await enter("luis");
      const bar = other.locator('[data-ui="chat-unlock"]');
      await bar.getByRole("button", { name: "Lo perdí" }).click();
      await protect(other);
      await bar.waitFor({ state: "detached" });
      const ana = people.ana.page;
      await entry(ana, people.luis.name).click();
      await messages(ana).getByText(`${people.luis.name} cambió su clave de cifrado.`).waitFor();
      // Ana had compared the number: she looks before she goes on, and there is another to compare.
      await openLock(ana);
      await ana.getByRole("button", { name: "Seguir con la clave nueva" }).click();
      const number = await digits(ana);
      await closeLock(ana);
      await write(ana, `nuevo-${stamp}`);
      await entry(other, people.ana.name).click();
      await messages(other).getByText(`nuevo-${stamp}`).waitFor();
      assert.equal(await messages(other).getByText(`corregido-${stamp}`).count(), 0);
      assert.ok((await other.locator('[data-ui="chat-locked"]').count()) > 0);
      await openLock(other);
      assert.equal(await digits(other), number);
      await closeLock(other);
      // The browser that had the old key has to be given the new one.
      await people.luis.page.reload();
      await people.luis.page.locator('[data-ui="chat-unlock"]').waitFor();
      await other.setViewportSize({ width: 375, height: 740 });
      await shot(other, "e-movil");
    });
  });
}
