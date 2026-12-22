/**
 * How messages are written, against the local test stack (project grafito-e2e): bold and the rest,
 * code with its colours, and naming somebody with @. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/chat-format.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
const SHOTS = process.env.E2E_SHOTS;

for (const engine of engines) {
  describe(`formato del chat (${engine})`, () => {
    let browser;
    const people = {};
    const group = randomUUID();
    const name = `Obra ${stamp}`;
    const field = (page) => page.locator('[data-ui="chat-text"]');
    const last = (page) => page.locator('[data-ui="chat-message"]').last();
    const shot = (page, file) => SHOTS && page.screenshot({ path: `${SHOTS}/${file}.png` });
    const write = async (page, text) => {
      await field(page).fill(text);
      await page.keyboard.press("Enter");
      await until(async () => (await field(page).inputValue()) === "", "enviado", FAST);
      await page.locator('[data-ui="chat-pending"]').waitFor({ state: "detached" });
    };

    before(async () => {
      for (const key of ["ana", "luis", "eva"]) {
        const who = await member(`e2efmt-${key}`);
        who.name = `${key[0].toUpperCase()}${key.slice(1)} Ruiz ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
      }
      await query(
        `insert into chat_conversation (id, kind, name, last_at, created_at) values ($1, 'group', $2, $3, $3)`,
        [group, name, Date.now()],
      );
      for (const key of ["ana", "luis", "eva"])
        await query(
          `insert into chat_member (conversation_id, user_id, role, read_seq, joined_at) values ($1, $2, $3, 0, $4)`,
          [group, people[key].userId, key === "ana" ? "admin" : "member", Date.now()],
        );
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const key of ["ana", "luis"]) {
        const { page } = await signIn(browser, people[key]);
        page.setDefaultTimeout(FAST);
        page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
        const listening = page.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
        await page.reload();
        await listening;
        people[key].page = page;
      }
      const { page } = people.ana;
      await openPlace(page, "Chat");
      await page.locator('[data-ui="chat-entry"]').filter({ hasText: name }).click();
    });
    after(() => browser?.close());

    test("negrita, itálica, subrayado y tachado se ven, y en la lista se leen sin signos", async () => {
      const { page } = people.ana;
      await write(page, "**Ojo**: _hoy_ __no__ ~~hay~~ `obra` un_nombre_largo\n> cita");
      const message = last(page);
      for (const [tag, text] of [
        ["strong", "Ojo"],
        ["em", "hoy"],
        ["u", "no"],
        ["s", "hay"],
        ["code", "obra"],
        ["blockquote", "cita"],
      ])
        assert.equal(await message.locator(tag).innerText(), text);
      assert.match(await message.innerText(), /un_nombre_largo/);
      await people.luis.page
        .locator('[data-ui="chat-notices"]')
        .getByText("Ojo: hoy no hay obra")
        .waitFor();
      await page.locator('[data-ui="chat-entry"][title*="Ojo: hoy no hay obra"]').waitFor();
    });

    test("los botones y los atajos ponen y quitan los signos", async () => {
      const { page } = people.ana;
      await field(page).fill("hola");
      await field(page).selectText();
      await page.keyboard.press("Control+b");
      assert.equal(await field(page).inputValue(), "**hola**");
      await page.keyboard.press("Control+b");
      assert.equal(await field(page).inputValue(), "hola");
      await page.getByRole("button", { name: "Formato" }).click();
      const bar = page.locator('[data-ui="chat-format"]');
      await bar.getByRole("button", { name: "Subrayado" }).click();
      assert.equal(await field(page).inputValue(), "__hola__");
      await page.keyboard.press("Control+z");
      assert.equal(await field(page).inputValue(), "hola");
      await field(page).fill("");
      await bar.getByRole("button", { name: "Bloque de código" }).click();
      await page.keyboard.type("SELECT 1");
      assert.equal(await field(page).inputValue(), "```\nSELECT 1\n```");
      await field(page).fill("");
    });

    test("el código sale con su lenguaje, sus colores y se copia; Intro no lo envía a medias", async () => {
      const { page } = people.ana;
      const scripts = () =>
        page.evaluate(
          () =>
            performance.getEntriesByType("resource").filter((one) => /code-colors/.test(one.name))
              .length,
        );
      assert.equal(await scripts(), 0, "los colores no se descargan sin código");
      await field(page).fill("");
      await page.keyboard.type("Mira:");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("```ts");
      await page.keyboard.press("Enter");
      await page.keyboard.type('const obra: string = "<b>**x**</b>"; // nota');
      await page.keyboard.press("Enter");
      await page.keyboard.type("```");
      await page.keyboard.press("Enter");
      const code = last(page).locator('[data-ui="chat-code"]');
      await code.getByText("TypeScript").waitFor();
      assert.equal(
        await code.locator("pre").innerText(),
        'const obra: string = "<b>**x**</b>"; // nota',
      );
      assert.equal(await code.locator("pre b").count(), 0);
      const colour = (kind) =>
        code
          .locator(`.hljs-${kind}`)
          .first()
          .evaluate((one) => getComputedStyle(one).color);
      assert.notEqual(await colour("keyword"), await colour("string"));
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await code.getByRole("button", { name: "Copiar código" }).click();
      await code.getByRole("button", { name: "Copiado" }).waitFor();
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^const obra/);
      const lines = Array.from(
        { length: 12 },
        (_, at) => `    total += filas[${at}] * ${"x".repeat(at * 12)}`,
      );
      await write(
        page,
        '```\nimport os\n\ndef suma(filas):\n    """Suma."""\n    total = 0\n' +
          lines.join("\n") +
          "\n    return total\n```",
      );
      await last(page).locator(".hljs-keyword").first().waitFor();
      await last(page).locator("figcaption").getByText("Código", { exact: true }).waitFor();
      const [box, body] = await Promise.all([
        last(page).locator("figure").boundingBox(),
        last(page).boundingBox(),
      ]);
      assert.ok(box.x + box.width <= body.x + body.width, "el código no ensancha la conversación");
    });

    test("con @ se elige a alguien, y le llega aunque tenga el grupo silenciado", async () => {
      const { page } = people.ana;
      const luis = people.luis.page;
      await query(
        `update chat_member set muted = true where conversation_id = $1 and user_id = $2`,
        [group, people.luis.userId],
      );
      const listening = luis.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
      await luis.reload();
      await listening;
      await field(page).fill("");
      await page.keyboard.type("Oye @lu");
      const list = page.locator('[data-ui="chat-people"]');
      await list.getByText(people.luis.name).waitFor();
      assert.equal(await list.getByRole("option").count(), 1);
      await page.keyboard.press("Enter");
      assert.equal(await field(page).inputValue(), `Oye @${people.luis.name} `);
      await list.waitFor({ state: "detached" });
      await page.keyboard.type("mira esto");
      await shot(page, "f-escribir");
      await page.keyboard.press("Enter");
      await last(page).locator('[data-ui="chat-mention"]').waitFor();
      await luis.locator('[data-ui="fresh-notices"]').getByText(`te mencionó en «${name}»`).click();
      const mine = luis.locator('[data-ui="chat-message"][data-mentioned]');
      await mine.getByText("mira esto").waitFor();
      await until(
        async () => (await luis.locator('[data-ui="bell"]').getAttribute("data-unread")) === "0",
        "leer la conversación lee el aviso",
        FAST,
      );
      await shot(luis, "f-leer");
      assert.equal(
        (await query(`select 1 from notice where user_id = $1`, [people.eva.userId])).length,
        0,
      );
    });

    test("@todos avisa al grupo, y escrito a mano no nombra a quien no está", async () => {
      const { page } = people.ana;
      await field(page).fill("");
      await page.keyboard.type("@tod");
      await page.locator('[data-ui="chat-people"]').getByText("Avisa a todo el grupo").click();
      await page.keyboard.type("a las diez, @nadie");
      await page.keyboard.press("Enter");
      await last(page).getByText("a las diez").waitFor();
      await page.locator('[data-ui="chat-pending"]').waitFor({ state: "detached" });
      assert.deepEqual(await last(page).locator('[data-ui="chat-mention"]').allInnerTexts(), [
        "@todos",
      ]);
      await until(
        async () =>
          (await query(`select 1 from notice where user_id = $1`, [people.eva.userId])).length ===
          1,
        "a Eva le llega",
        FAST,
      );
    });

    test("en un móvil cabe, también con un nombre largo y código", async () => {
      const { page } = people.luis;
      await page.setViewportSize({ width: 375, height: 740 });
      await page.locator('[data-ui="chat-code"]').first().waitFor();
      await page.getByRole("button", { name: "Formato" }).click();
      await shot(page, "f-movil");
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      assert.ok(over <= 0, `sobran ${over} px`);
      const send = await page.getByRole("button", { name: "Enviar" }).boundingBox();
      assert.ok(send.x + send.width <= 375);
    });
  });
}
