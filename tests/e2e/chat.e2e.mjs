/**
 * The chat between people: direct conversations and groups live in two browsers, what is unread
 * with the window closed, several tabs of one person, workspaces' channels and what each role may
 * do. In a real browser against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/chat.e2e.mjs
 *
 * It passes the same with several copies of the app (`up -d --scale app=2`).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  base,
  engines,
  member,
  openPlace,
  playwright,
  query,
  signIn,
  until,
} from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
/** A picture of two pixels by one. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==",
  "base64",
);

for (const engine of engines) {
  describe(`chat (${engine})`, () => {
    let browser;
    const people = {};
    const pages = {};

    before(async () => {
      for (const key of ["ana", "luis", "eva"]) {
        const who = await member(`e2echat-${key}`);
        who.name = `${key[0].toUpperCase()}${key.slice(1)} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
      }
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const key of ["ana", "luis", "eva"]) {
        const { page } = await signIn(browser, people[key]);
        page.setDefaultTimeout(FAST);
        page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
        pages[key] = page;
        // Listening before anybody writes: what came earlier is counted, but gives no notice.
        const listening = page.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
        await page.reload();
        await listening;
      }
    });
    after(() => browser?.close());

    const chat = (page) => page.locator('[data-ui="chat"]');
    const entryOf = (page, name) =>
      chat(page).getByRole("button", { name: new RegExp(`^${name}`) });
    const messages = (page) => page.locator('[data-ui="chat-messages"]');
    const unread = (page) => page.locator('[data-ui="chat-button"]').getAttribute("data-unread");
    const write = async (page, text) => {
      await page.locator('[data-ui="chat-text"]').fill(text);
      await page.keyboard.press("Enter");
    };
    const showsUnread = async (page, count) => {
      let now;
      try {
        await until(async () => (now = await unread(page)) === String(count), "", FAST);
      } catch {
        assert.fail(`sin leer: ${now}, y no ${count}`);
      }
    };
    const talkTo = async (page, name) => {
      await page.getByRole("button", { name: "Nueva conversación" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("searchbox").fill(name);
      await dialog.locator('[data-ui="chat-people"]').getByRole("button", { name }).click();
      await dialog.waitFor({ state: "detached" });
    };

    test("la ventana del chat no se descarga hasta abrirla", async () => {
      const page = pages.ana;
      const scripts = () =>
        page.evaluate(
          () =>
            performance
              .getEntriesByType("resource")
              .filter((entry) => /ChatScreen/.test(entry.name)).length,
        );
      assert.equal(await scripts(), 0);
      await openPlace(page, "Chat");
      await chat(page).waitFor();
      assert.ok((await scripts()) > 0);
    });

    test("un mensaje llega al momento, avisa y se cuenta con el chat cerrado", async () => {
      const { ana, luis } = pages;
      await talkTo(ana, people.luis.name);
      await write(ana, "Hola, Luis: https://grafito.test/x");
      const notice = luis.locator('[data-ui="chat-notices"]').getByText("Hola, Luis");
      await notice.waitFor();
      await showsUnread(luis, 1);
      await until(async () => (await luis.title()).startsWith("(1) "), "el título lo dice", FAST);
      await notice.click();
      await messages(luis).getByText("Hola, Luis").waitFor();
      assert.equal(
        await messages(luis).getByRole("link").getAttribute("href"),
        "https://grafito.test/x",
      );
      await showsUnread(luis, 0);
      await until(
        async () =>
          (
            await query(
              `select 1 from chat_member m join chat_conversation c on c.id = m.conversation_id
               where m.user_id = $1 and m.read_seq = c.last_seq and c.last_seq > 0`,
              [people.luis.userId],
            )
          ).length === 1,
        "queda leído en el servidor",
        FAST,
      );
      const start = Date.now();
      await write(luis, "Hola, Ana");
      await messages(ana).getByText("Hola, Ana").waitFor();
      assert.ok(Date.now() - start < 2000, `tardó ${Date.now() - start} ms`);
      assert.equal(await luis.locator('[data-ui="chat-notices"]').count(), 0);
    });

    test("varios seguidos llegan en orden y una sola vez", async () => {
      const { ana, luis } = pages;
      for (let index = 1; index <= 12; index += 1) await write(ana, `seguido ${index}`);
      await messages(luis).getByText("seguido 12", { exact: true }).waitFor();
      const seen = (await messages(luis).locator('[data-ui="chat-message"]').allInnerTexts())
        .map((text) => /seguido (\d+)/.exec(text)?.[1])
        .filter(Boolean)
        .map(Number);
      assert.deepEqual(
        seen,
        Array.from({ length: 12 }, (_, index) => index + 1),
      );
      await until(
        async () => (await ana.locator('[data-ui="chat-pending"]').count()) === 0,
        "enviados",
        FAST,
      );
    });

    test("editar y borrar se ven en el otro lado, y solo lo propio", async () => {
      const { ana, luis } = pages;
      await write(ana, "con erata");
      const mine = messages(ana).locator('[data-ui="chat-message"]').last();
      await mine.getByText("con erata").click({ button: "right" });
      await ana.getByRole("menuitem", { name: "Editar" }).click();
      await write(ana, "sin errata");
      await messages(luis).getByText("sin errata").waitFor();
      await messages(luis).getByText("editado").waitFor();
      await messages(luis).getByText("sin errata").click({ button: "right" });
      assert.equal(await luis.getByRole("menuitem", { name: "Eliminar" }).count(), 0);
      await luis.keyboard.press("Escape");
      await messages(ana).getByText("sin errata").click({ button: "right" });
      await ana.getByRole("menuitem", { name: "Eliminar" }).click();
      await ana.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
      await messages(luis).getByText("Mensaje eliminado").waitFor();
      assert.equal(await messages(luis).getByText("sin errata").count(), 0);
    });

    test("un grupo: se crea, se habla, se silencia y se saca a alguien", async () => {
      const { ana, luis, eva } = pages;
      const name = `Obra ${stamp}`;
      await ana.getByRole("button", { name: "Nueva conversación" }).click();
      const dialog = ana.getByRole("dialog");
      await dialog.getByRole("button", { name: "Nuevo grupo" }).click();
      await dialog.getByLabel("Nombre del grupo").fill(name);
      for (const key of ["luis", "eva"]) {
        await dialog.getByRole("searchbox").fill(people[key].name);
        await dialog
          .locator('[data-ui="chat-people"]')
          .getByRole("button", { name: people[key].name })
          .click();
      }
      await dialog.getByRole("button", { name: "Crear grupo" }).click();
      await dialog.waitFor({ state: "detached" });
      await write(ana, "Reunión a las diez");
      await showsUnread(eva, 2);
      await openPlace(eva, "Chat");
      await entryOf(eva, name).click();
      await messages(eva).getByText("Reunión a las diez").waitFor();
      await messages(eva).getByText("Mensajes nuevos").waitFor();
      await showsUnread(eva, 0);

      // Luis lo silencia: le llega, pero ni avisa ni cuenta.
      await entryOf(luis, name).click();
      await luis.getByRole("button", { name: "Opciones de la conversación" }).click();
      await luis.getByRole("menuitem", { name: "Silenciar" }).click();
      await chat(luis).getByLabel("Silenciada").first().waitFor();
      await entryOf(luis, people.ana.name).click();
      await write(ana, "¿Venís?");
      await chat(luis)
        .locator(`[data-ui="chat-entry"][title^="${people.ana.name}: ¿Venís?"]`)
        .waitFor();
      assert.equal(await unread(luis), "0");
      assert.equal(await luis.locator('[data-ui="chat-notices"]').count(), 0);

      await ana.getByRole("button", { name: "Opciones de la conversación" }).click();
      await ana.getByRole("menuitem", { name: "Personas" }).click();
      await ana.getByRole("button", { name: `Quitar a ${people.eva.name} del grupo` }).click();
      await chat(eva).getByText("Esa conversación no existe o ya no estás en ella.").waitFor();
      await ana.keyboard.press("Escape");
      await messages(ana).getByText(`${people.ana.name} quitó a ${people.eva.name}.`).waitFor();
    });

    test("lo de antes se lee hacia arriba sin que salte lo que se mira", async () => {
      const { ana } = pages;
      const [{ id }] = await query(`select id from chat_conversation where direct_key = $1`, [
        [people.ana.userId, people.luis.userId].sort().join("\n"),
      ]);
      await query(
        `with c as (update chat_conversation set last_seq = last_seq + 200 where id = $1 returning last_seq - 200 as base)
         insert into chat_message (conversation_id, seq, id, author_id, author_name, body, created_at)
         select $1, c.base + i, gen_random_uuid()::text, $2, 'Luis', 'relleno ' || i, $3 from c, generate_series(1, 200) i`,
        [id, people.luis.userId, Date.now()],
      );
      await query(
        `update chat_member set read_seq = (select last_seq from chat_conversation where id = $1) where conversation_id = $1`,
        [id],
      );
      // Written in the database behind the server's back: nobody was told.
      await pages.luis.reload();
      await ana.goto(`${base}/chat?conversation=${id}`);
      await messages(ana).getByText("relleno 200", { exact: true }).waitFor();
      assert.equal(await messages(ana).locator('[data-ui="chat-message"]').count(), 50);
      const box = messages(ana);
      await box.evaluate((element) => {
        element.scrollTop = 350;
      });
      const top = () =>
        box.evaluate((element) => {
          const edge = element.getBoundingClientRect().top;
          for (const item of element.querySelectorAll('[data-ui="chat-message"]')) {
            const at = item.getBoundingClientRect().top - edge;
            if (at >= 0) return { seq: item.getAttribute("data-seq"), at: Math.round(at) };
          }
        });
      const was = await top();
      await until(
        async () => (await box.locator('[data-ui="chat-message"]').count()) === 100,
        "la página anterior",
        FAST,
      );
      const now = await top();
      assert.equal(now.seq, was.seq);
      assert.ok(Math.abs(now.at - was.at) <= 24, `se movió ${now.at - was.at} px`);
    });

    test("dos pestañas de una persona usan una sola conexión y saben lo mismo", async () => {
      const { ana, luis } = pages;
      await luis.locator('[data-ui="window"][data-kind="chat"] [data-ui="window-close"]').click();
      // The windows are saved a moment later, and another tab opens those that were saved.
      await until(
        () =>
          luis.evaluate(
            (key) => !/"kind":"chat"/.test(localStorage.getItem(key) ?? ""),
            `grafito.windows:${people.luis.userId}`,
          ),
        "el chat cerrado queda guardado",
        FAST,
      );
      let streams = 0;
      luis.context().on("request", (request) => {
        if (request.url().endsWith("/api/chat/stream")) streams += 1;
      });
      const second = await luis.context().newPage();
      await second.goto(`${base}/`);
      await second.locator('[data-ui="chat-button"]').waitFor();
      await second.waitForTimeout(3500);
      assert.equal(streams, 0);
      await openPlace(ana, "Chat");
      await write(ana, "para las dos");
      await showsUnread(luis, 1);
      await showsUnread(second, 1);
      await second.locator('[data-ui="chat-button"]').click();
      await entryOf(second, people.ana.name).click();
      await showsUnread(second, 0);
      await showsUnread(luis, 0);
      // La que escuchaba se cierra: la otra sigue.
      await luis.close();
      pages.luis = second;
      second.setDefaultTimeout(FAST);
      await until(() => streams === 1, "la otra pestaña toma la conexión", FAST);
      await second.waitForTimeout(500);
      await write(ana, "¿sigues?");
      await messages(second).getByText("¿sigues?").waitFor();
    });

    test("sin conexión lo escrito no se pierde ni se repite", async () => {
      const { ana, luis } = pages;
      await ana.route("**/_serverFn/**", async (route) => {
        const sending =
          route.request().method() === "POST" && route.request().postData()?.includes("a medias");
        if (!sending) return route.continue();
        // Llega al servidor, pero la respuesta se pierde.
        await route.fetch();
        await route.abort();
      });
      await write(ana, "a medias");
      const again = ana.getByRole("button", { name: "Reintentar" });
      // El aviso del servidor puede llegar antes que el fallo: entonces ya está enviado.
      await Promise.race([again.waitFor(), messages(luis).getByText("a medias").waitFor()]);
      await ana.unroute("**/_serverFn/**");
      if (await again.count()) await again.click();
      await messages(luis).getByText("a medias").waitFor();
      await ana.waitForTimeout(500);
      assert.equal(await messages(luis).getByText("a medias").count(), 1);
      assert.equal(await messages(ana).getByText("a medias").count(), 1);
    });

    test("archivos: se mandan, se ven y se guardan, y solo en su conversación", async () => {
      const { ana, luis } = pages;
      await ana.locator('input[type="file"][aria-label="Archivos del equipo"]').setInputFiles([
        { name: "foto.png", mimeType: "image/png", buffer: PNG },
        { name: "acta.txt", mimeType: "text/plain", buffer: Buffer.from("Acta de la reunión") },
        { name: "sobra.txt", mimeType: "text/plain", buffer: Buffer.from("no va") },
      ]);
      const ready = ana.locator('[data-ui="chat-attached"] li[data-ready="true"]');
      await until(async () => (await ready.count()) === 3, "subidos", 20_000);
      await ana.getByRole("button", { name: "Quitar sobra.txt" }).click();
      await write(ana, "ahí van");
      const got = messages(luis).locator('[data-ui="chat-message"]').last();
      await got.getByText("ahí van").waitFor();
      const picture = got.locator('[data-ui="chat-picture"] img');
      await until(() => picture.evaluate((image) => image.naturalWidth === 2), "la foto", FAST);
      const file = got.getByRole("link", { name: "acta.txt", exact: false }).first();
      const href = await file.getAttribute("href");
      const read = (page, url) =>
        page.evaluate(async (at) => {
          const answer = await fetch(at, { cache: "no-store" });
          return [answer.status, await answer.text()];
        }, url);
      assert.deepEqual(await read(luis, href), [200, "Acta de la reunión"]);
      assert.equal((await read(luis, href.replace(/t=[^&]+/, "t=x")))[0], 403);
      assert.equal(await got.getByText("sobra.txt").count(), 0);
      await until(
        async () => (await query(`select 1 from chat_file where name = 'sobra.txt'`)).length === 0,
        "lo quitado se borra",
        FAST,
      );
      // Al borrar el mensaje se van también los archivos.
      await messages(ana).getByText("ahí van").click({ button: "right" });
      await ana.getByRole("menuitem", { name: "Eliminar" }).click();
      await ana.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
      await messages(luis).getByText("Mensaje eliminado").last().waitFor();
      await until(async () => (await read(luis, href))[0] === 404, "ya no está", FAST);
    });

    test("algo de Grafito: quien puede lo abre, y quien no, ni sabe cómo se llama", async () => {
      const { ana, luis } = pages;
      const now = Date.now();
      for (const title of ["Presupuesto", "Reservado"])
        await query(
          `insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, created_by, updated_by, rev)
           values ($1, $2, $3, 'markdown', 'Texto', $4, $4, '', '', $4)`,
          [people.ana.userId, `${title}-${stamp}`, `${title} ${stamp}`, now],
        );
      // El navegador de Ana tiene que saber de ellos: lo que no conoce lo deja de compartir.
      await ana.reload();
      await chat(ana).getByRole("button", { name: people.luis.name }).first().click();
      const send = async (title, give) => {
        await ana.getByRole("button", { name: "De la Carpeta Personal" }).click();
        const picker = ana.locator('[data-ui="chat-vault-picker"]');
        await picker.getByRole("searchbox").fill(`${title} ${stamp}`);
        await picker.locator(`[data-doc="${title} ${stamp}"]`).click();
        await picker.getByRole("button", { name: /Adjuntar \(1\)/ }).click();
        const share = ana.locator('[data-ui="chat-attached"]').getByRole("checkbox");
        if (!give) await share.uncheck();
        await ana.getByRole("button", { name: "Enviar" }).click();
        await messages(ana)
          .getByRole("button", { name: `${title} ${stamp}` })
          .waitFor();
      };
      await send("Presupuesto", true);
      const item = messages(luis).getByRole("button", { name: `Presupuesto ${stamp}` });
      await item.click();
      await luis
        .locator('[data-ui="window"][data-kind="shared-doc"]')
        .getByText("Texto")
        .first()
        .waitFor();
      await luis
        .locator('[data-ui="window"][data-kind="shared-doc"] [data-ui="window-close"]')
        .click();
      await send("Reservado", false);
      await messages(luis).getByText("Algo de Grafito que no está compartido contigo").waitFor();
      assert.equal(await luis.getByText(`Reservado ${stamp}`).count(), 0);
      const given = await query(
        `select s.target_id, g.user_id from share_item s join share_grant g on g.share_id = s.id where s.owner_id = $1`,
        [people.ana.userId],
      );
      assert.deepEqual(given, [{ target_id: `Presupuesto-${stamp}`, user_id: people.luis.userId }]);
    });

    test("responder, reaccionar y saber quién está y quién escribe", async () => {
      const { ana, luis } = pages;
      await write(ana, "¿comemos?");
      const asked = messages(luis).getByText("¿comemos?", { exact: true });
      await asked.click({ button: "right" });
      await luis.getByRole("menuitem", { name: "Responder" }).click();
      await luis.locator('[data-ui="chat-replying"]').getByText("¿comemos?").waitFor();
      // Ana ve que Luis está y que escribe.
      await ana.locator('[data-ui="chat-presence"]').getByText("Con Grafito abierto").waitFor();
      await luis.locator('[data-ui="chat-text"]').pressSequentially("vale", { delay: 40 });
      await ana
        .locator('[data-ui="chat-presence"]')
        .getByText(`${people.luis.name} está escribiendo…`)
        .waitFor();
      await luis.keyboard.press("Enter");
      const answer = messages(ana).locator('[data-ui="chat-message"]').last();
      await answer.locator('[data-ui="chat-quote"]').getByText("¿comemos?").waitFor();
      await ana.locator('[data-ui="chat-presence"]').getByText("Con Grafito abierto").waitFor();

      await answer.hover();
      await answer.getByRole("button", { name: "Reaccionar", exact: true }).click();
      await ana.locator('[data-ui="chat-emojis"]').locator('[data-emoji="🎉"]').first().click();
      const put = messages(luis).locator('[data-ui="chat-reactions"] [aria-pressed]');
      await put.waitFor();
      assert.equal(await put.getAttribute("aria-pressed"), "false");
      assert.match(await put.getAttribute("title"), new RegExp(people.ana.name));
      await put.click();
      const seen = answer.locator('[data-ui="chat-reactions"] [aria-pressed]');
      await until(async () => /2/.test(await seen.innerText()), "dos reacciones", FAST);
      assert.equal(await seen.getAttribute("aria-pressed"), "true");
      await seen.click();
      await until(async () => /1/.test(await put.innerText()), "una se quita", FAST);

      // Lo que contesta se cambia: la respuesta lo cita como está ahora.
      await messages(ana)
        .getByText("¿comemos?", { exact: true })
        .first()
        .click({ button: "right" });
      await ana.getByRole("menuitem", { name: "Eliminar" }).click();
      await ana.getByRole("dialog").getByRole("button", { name: "Eliminar" }).click();
      await messages(luis)
        .locator('[data-ui="chat-quote"]')
        .getByText("Mensaje eliminado")
        .waitFor();
      assert.equal(await messages(luis).getByText("¿comemos?").count(), 0);
    });

    test("buscar un mensaje de hace tiempo lleva a él, y de ahí se baja hasta el último", async () => {
      const { ana } = pages;
      const [{ last_seq: last }] = await query(
        `select last_seq from chat_conversation where direct_key = $1`,
        [[people.ana.userId, people.luis.userId].sort().join("\n")],
      );
      await query(
        `update chat_message set body = 'La LICITACIÓN salió' where body = 'relleno 20' and conversation_id =
           (select id from chat_conversation where direct_key = $1)`,
        [[people.ana.userId, people.luis.userId].sort().join("\n")],
      );
      await ana.reload();
      const search = chat(ana).getByRole("searchbox");
      await search.fill("licitacion");
      await ana.locator('[data-ui="chat-hits"]').getByText("La LICITACIÓN salió").click();
      const found = messages(ana).getByText("La LICITACIÓN salió");
      await found.waitFor();
      await until(
        () =>
          found.evaluate((element) => {
            const box = element.closest('[data-ui="chat-messages"]').getBoundingClientRect();
            const { top, bottom } = element.getBoundingClientRect();
            return top >= box.top && bottom <= box.bottom;
          }),
        "a la vista",
        FAST,
      );
      const end = messages(ana).locator(`[data-seq="${last}"]`);
      assert.equal(await end.count(), 0);
      await until(
        async () => {
          await messages(ana).evaluate((element) => element.scrollTo(0, element.scrollHeight));
          return (await end.count()) === 1;
        },
        "hasta el último",
        20_000,
      );
      await search.fill("");
      await write(ana, "ya bajé");
      await messages(pages.luis).getByText("ya bajé").waitFor();
      await messages(ana).getByText("ya bajé").waitFor();
    });

    test("el canal del espacio es de los miembros de su organización", async () => {
      const org = `e2echat-org-${stamp}`;
      const owner = `ws-${randomUUID()}`;
      const [name, root, share, now] = [
        `Dirección ${stamp}`,
        `${org}-raiz`,
        randomUUID(),
        Date.now(),
      ];
      for (const [text, values] of [
        [`insert into app_org (id, name) values ($1, $2)`, [org, name]],
        [
          `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
           values ($1, $2, $3, false, now(), now())`,
          [owner, name, `${owner}@workspace.invalid`],
        ],
        [`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]],
        [
          `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 1)`,
          [owner, root, name],
        ],
        [
          `insert into vault_doc (user_id, id, portfolio_id, title, kind, content, created_at, updated_at, created_by, updated_by, rev)
           values ($1, $2, $3, $4, 'markdown', 'Normas', $5, $5, '', '', $5)`,
          [owner, `${org}-doc`, root, `Reglamento ${stamp}`, now],
        ],
        [
          `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
           values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
          [share, owner, root, name],
        ],
        [
          `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
          [share, org, now],
        ],
        [
          `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
           values ($1, $2, $3, $4, null, $5)`,
          [org, owner, root, share, now],
        ],
        [
          `insert into workspace_default_access (owner_id, portfolio_id, access) values ($1, $2, 'read')`,
          [owner, root],
        ],
      ])
        await query(text, values);
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2), ($1, $3)`, [
        org,
        people.ana.userId,
        people.eva.userId,
      ]);
      const { ana, eva } = pages;
      await eva.reload();
      await ana.reload();
      const entry = (page) =>
        chat(page)
          .locator('[data-ui="chat-entry"]')
          .filter({ hasText: `Dirección ${stamp}` });
      await entry(eva).waitFor();
      await entry(ana).click();
      await write(ana, "a toda la organización");
      await chat(eva).locator('[data-ui="chat-entry"][title*="a toda la organización"]').waitFor();
      assert.equal(await entry(pages.luis).count(), 0);

      // Un documento de la organización: el botón abre directamente su carpeta.
      await ana.getByRole("button", { name: "De una organización" }).click();
      const picker = ana.locator('[data-ui="chat-vault-picker"]');
      await picker.locator(`button[aria-pressed="true"]`).getByText(name).waitFor();
      await picker.locator(`[data-doc="Reglamento ${stamp}"]`).click();
      await picker.getByRole("button", { name: /Adjuntar \(1\)/ }).click();
      await ana.getByRole("button", { name: "Enviar", exact: true }).click();
      await entry(eva).click();
      await messages(eva)
        .getByRole("button", { name: `Reglamento ${stamp}` })
        .click();
      await eva
        .locator('[data-ui="window"][data-kind="shared-doc"]')
        .getByText("Normas")
        .first()
        .waitFor();
    });

    test("los emojis se buscan y se escriben donde está el cursor", async () => {
      const { ana } = pages;
      const text = ana.locator('[data-ui="chat-text"]');
      await text.fill("bien hecho");
      await text.evaluate((element) => element.setSelectionRange(4, 4));
      await ana.getByRole("button", { name: "Emojis", exact: true }).click();
      const picker = ana.locator('[data-ui="chat-emojis"]');
      await picker.getByRole("searchbox").fill("cohete");
      await picker.locator('[data-emoji="🚀"]').click();
      await picker.waitFor({ state: "detached" });
      await until(async () => (await text.inputValue()) === "bien🚀 hecho", "en su sitio", FAST);
      await text.pressSequentially("!");
      await ana.keyboard.press("Enter");
      await messages(ana).getByText("bien🚀! hecho").waitFor();

      // The button closes it too, and Escape gives the focus back.
      const open = ana.getByRole("button", { name: "Emojis", exact: true });
      await open.click();
      await picker.waitFor();
      await open.click();
      await picker.waitFor({ state: "detached" });
      await open.click();
      await picker.getByRole("searchbox").press("Escape");
      await picker.waitFor({ state: "detached" });
      assert.equal(await open.evaluate((element) => element === document.activeElement), true);
    });

    test("lo último se sigue viendo al editar y al escribir mucho", async () => {
      const { ana } = pages;
      const text = ana.locator('[data-ui="chat-text"]');
      for (let line = 0; line < 20; line += 1) {
        await text.fill(`relleno ${line}`);
        await ana.keyboard.press("Enter");
      }
      const last = messages(ana).locator('[data-ui="chat-message"]').last();
      await last.getByText("relleno 19").waitFor();
      const below = () =>
        messages(ana).evaluate((element) =>
          Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
        );
      await until(async () => (await below()) <= 1, "abajo", FAST);
      await last.hover();
      await last.getByRole("button", { name: "Opciones del mensaje" }).click();
      await ana.getByRole("menuitem", { name: "Editar" }).click();
      await ana.getByText("Editando un mensaje").waitFor();
      await ana.waitForTimeout(200);
      assert.ok((await below()) <= 1, "se ve lo que se edita");
      await ana.keyboard.press("Escape");
      await ana.waitForTimeout(200);
      assert.ok((await below()) <= 1);
      await text.fill("línea\n".repeat(15));
      await ana.waitForTimeout(200);
      assert.ok((await below()) <= 1);
      await text.fill("");
      await ana.waitForTimeout(200);
      assert.ok((await below()) <= 1);
    });

    test("lo que llega mientras se lee la lista no se pierde", async () => {
      const { ana, luis } = pages;
      const page = await luis.context().newPage();
      let release;
      const held = new Promise((resolve) => (release = resolve));
      let read = false;
      await page.route("**/_serverFn/**", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const body = await response.body();
        if (body.includes("conversations")) {
          read = true;
          await held;
        }
        await route.fulfill({ response, body });
      });
      await page.goto(`${base}/chat`);
      await until(() => read, "la lista está leída y en camino", FAST);
      const before = Number((await unread(page)) ?? 0);
      const [{ id }] = await query(`select id from chat_conversation where direct_key = $1`, [
        [people.ana.userId, people.luis.userId].sort().join("\n"),
      ]);
      await ana.goto(`${base}/chat?conversation=${id}`);
      await write(ana, "justo entonces");
      await until(async () => Number(await unread(page)) > before, "el aviso llega", FAST);
      release();
      await until(
        async () =>
          (await chat(page).locator('[data-ui="chat-entry"][title*="justo entonces"]').count()) ===
          1,
        "la lista lo muestra",
        FAST,
      );
      await page.close();
    });

    test("Administración pone cuántos mensajes se guardan por conversación", async () => {
      const boss = await member("e2echat-jefa");
      await query(`update app_user_role set role_id = 'admin' where user_id = $1`, [boss.userId]);
      const kept = await query(`select key, value from app_setting where key like 'chat_%'`);
      const { page } = await signIn(browser, boss);
      try {
        await page.goto(`${base}/admin`);
        await page.getByRole("button", { name: "Seguridad" }).first().click();
        await page
          .getByRole("button", { name: "Limpieza automática", exact: true })
          .first()
          .click();
        const form = page.locator('[data-ui="chat-retention"]');
        const most = form.getByLabel("Mensajes por conversación");
        await most.fill("20000");
        await form.getByText("quedan los últimos 20000 mensajes").waitFor();
        await form.getByRole("button", { name: "Guardar" }).click();
        await form.getByText("Guardado.").waitFor();
        await page.reload();
        await page.locator('[data-ui="chat-retention"]').waitFor();
        assert.equal(await most.inputValue(), "20000");
      } finally {
        await query(
          `delete from app_setting where key in ('chat_max_messages', 'chat_retention_days')`,
        );
        for (const { key, value } of kept)
          await query(`insert into app_setting (key, value) values ($1, $2)`, [key, value]);
      }
    });

    test("sin el permiso no hay chat, ni siquiera por su dirección", async () => {
      const role = `e2echat-${stamp}`;
      await query(`insert into app_role (id, name) values ($1, $1)`, [role]);
      await query(
        `insert into app_role_permission (role_id, permission_key)
         select $1, permission_key from app_role_permission where role_id = 'miembro' and permission_key <> 'chat.use'`,
        [role],
      );
      await query(`update app_user_role set role_id = $1 where user_id = $2`, [
        role,
        people.eva.userId,
      ]);
      const { eva } = pages;
      await eva.goto(`${base}/`);
      await eva.locator('[data-ui="start"]').click();
      await eva.getByRole("menuitem", { name: "Calendario" }).waitFor();
      assert.equal(await eva.getByRole("menuitem", { name: "Chat" }).count(), 0);
      assert.equal(await eva.locator('[data-ui="chat-button"]').count(), 0);
      // The connection stays for the bell, without anything of the chat in it.
      const [{ id }] = await query(
        `select conversation_id as id from chat_member where user_id = $1 limit 1`,
        [people.eva.userId],
      );
      await query(`update chat_conversation set last_seq = last_seq + 1 where id = $1`, [id]);
      const hello = await eva.evaluate(async () => {
        const token = localStorage.getItem("grafito-auth.bearer-token");
        const answer = await fetch("/api/chat/stream", {
          headers: { authorization: `Bearer ${token}` },
        });
        const reader = answer.body.getReader();
        const text = new TextDecoder().decode((await reader.read()).value);
        await reader.cancel();
        return JSON.parse(text.replace("data: ", ""));
      });
      assert.deepEqual(hello.marks, {});
      assert.equal(typeof hello.notices, "number");
      assert.equal((await fetch(`${base}/api/chat/stream`)).status, 401);
    });
  });
}
