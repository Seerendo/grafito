/**
 * The pictures of a conversation seen without leaving it, and the right-click menus of the
 * chat's rooms, against the local test stack (project grafito-e2e). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/chat-pictures.e2e.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { engines, member, openPlace, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;
const SHOTS = process.env.E2E_SHOTS;

/** A picture of one colour. */
function png(width, height, colour) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const line = Buffer.from([0, ...Array.from({ length: width }, () => colour).flat()]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => line)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const engine of engines) {
  describe(`imágenes y menús del chat (${engine})`, () => {
    let browser;
    const people = {};
    const group = randomUUID();
    const name = `Fotos ${stamp}`;
    let page;

    const viewer = () => page.locator('[data-ui="chat-viewer"]');
    const entry = () => page.locator('[data-ui="chat-entry"]').filter({ hasText: name });
    const pictures = () => page.locator('[data-ui="chat-picture"]');
    const item = (label) => page.getByRole("menuitem", { name: label, exact: true });
    const send = async (files) => {
      await page.locator('input[type="file"][aria-label="Archivos del equipo"]').setInputFiles(
        files.map(([file, ...how]) => ({
          name: file,
          mimeType: "image/png",
          buffer: png(...how),
        })),
      );
      const ready = page.locator('[data-ui="chat-attached"] li[data-ready="true"]');
      await until(async () => (await ready.count()) === files.length, "subidas", 20_000);
      await page.locator('[data-ui="chat-text"]').press("Enter");
      await page.locator('[data-ui="chat-attached"]').waitFor({ state: "detached" });
      await page.locator('[data-ui="chat-pending"]').waitFor({ state: "detached" });
    };
    /** The picture on screen is this one, and it did load. */
    const shows = async (file, width) => {
      const image = viewer().getByRole("img", { name: file, exact: true });
      await until(
        () => image.evaluate((one, wide) => one.naturalWidth === wide, width),
        `se ve ${file}`,
        FAST,
      );
    };

    before(async () => {
      for (const key of ["ana", "luis"]) {
        const who = await member(`e2epic-${key}`);
        who.name = `${key[0].toUpperCase()}${key.slice(1)} ${stamp}`;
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
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      ({ page } = await signIn(browser, people.ana));
      page.setDefaultTimeout(FAST);
      page.on("pageerror", (error) => assert.fail(error.message));
      await openPlace(page, "Chat");
      await entry().click();
    });
    after(() => browser?.close());

    test("una imagen se ve encima del chat, sin otra pestaña, y se pasa a las demás", async () => {
      await send([
        ["uno.png", 300, 200, [200, 60, 60]],
        ["dos.png", 2400, 900, [60, 160, 90]],
      ]);
      await send([["tres.png", 320, 500, [70, 90, 200]]]);
      await until(async () => (await pictures().count()) === 3, "las tres", FAST);
      await pictures().nth(1).click();
      await shows("dos.png", 2400);
      assert.equal(page.context().pages().length, 1, "no other tab");
      await viewer().getByText("2 de 3").waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-viewer.png` });
      // It fits, and a click shows it at its size.
      const image = viewer().getByRole("img", { name: "dos.png" });
      const wide = () => image.evaluate((one) => one.clientWidth);
      assert.ok((await wide()) < 1300);
      await image.click();
      assert.equal(await wide(), 2400);

      await page.keyboard.press("ArrowRight");
      await shows("tres.png", 320);
      assert.equal(await viewer().getByRole("button", { name: "Imagen siguiente" }).count(), 0);
      await viewer().getByRole("button", { name: "Imagen anterior" }).click();
      await page.keyboard.press("ArrowLeft");
      await shows("uno.png", 300);
      const saved = page.waitForEvent("download");
      await viewer().getByRole("link", { name: "Descargar uno.png" }).click();
      assert.equal((await saved).suggestedFilename(), "uno.png");
      await page.keyboard.press("Escape");
      await viewer().waitFor({ state: "detached" });
      assert.equal(await page.locator('[data-ui="chat"]').isVisible(), true);
    });

    test("con el clic derecho en una imagen se ve o se descarga", async () => {
      // Moving the messages closes a menu: get there first.
      await pictures().first().hover();
      await page.waitForTimeout(200);
      await pictures().first().click({ button: "right" });
      await item("Descargar").waitFor();
      await item("Responder").waitFor();
      await item("Ver la imagen").click();
      await shows("uno.png", 300);
      await viewer().getByRole("button", { name: "Cerrar" }).click();
    });

    test("más allá de lo que hay en pantalla, lee los mensajes de antes", async () => {
      await query(
        `with c as (update chat_conversation set last_seq = last_seq + 160 where id = $1 returning last_seq - 160 as base)
         insert into chat_message (conversation_id, seq, id, author_id, author_name, body, created_at)
         select $1, c.base + i, gen_random_uuid()::text, $2, 'Luis', 'relleno ' || i, $3 from c, generate_series(1, 160) i`,
        [group, people.luis.userId, Date.now()],
      );
      await page.reload();
      await entry().click();
      await page.getByText("relleno 160", { exact: true }).last().waitFor();
      await send([["cuatro.png", 340, 200, [180, 160, 40]]]);
      await until(async () => (await pictures().count()) === 1, "solo la última", FAST);
      await pictures().first().click();
      await shows("cuatro.png", 340);
      await page.keyboard.press("ArrowLeft");
      await shows("tres.png", 320);
      await viewer().getByRole("button", { name: "Ir al mensaje" }).click();
      await viewer().waitFor({ state: "detached" });
      const there = page.locator('[data-ui="chat-picture"][title="tres.png"]');
      await until(
        () =>
          there.evaluate((one) => {
            const box = one.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= innerHeight;
          }),
        "a la vista",
        FAST,
      );
    });

    test("en un móvil la imagen ocupa la pantalla y se pasa con el dedo", async () => {
      await page.setViewportSize({ width: 390, height: 760 });
      await page.locator('[data-ui="chat-picture"][title="tres.png"]').click();
      await shows("tres.png", 320);
      const swipe = (dx) =>
        viewer().evaluate((box, by) => {
          const target = box.querySelector("img").parentElement;
          const touch = (x) => new Touch({ identifier: 1, target, clientX: x, clientY: 300 });
          const fire = (type, x) =>
            target.dispatchEvent(
              new TouchEvent(type, {
                bubbles: true,
                touches: type === "touchend" ? [] : [touch(x)],
                changedTouches: [touch(x)],
              }),
            );
          fire("touchstart", 200);
          fire("touchend", 200 + by);
        }, dx);
      await swipe(120);
      await shows("dos.png", 2400);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-viewer-small.png` });
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1280, height: 860 });
    });

    test("cada sala tiene su menú: en la lista, en su cabecera y en su fondo", async () => {
      await query(`update chat_member set muted = false where conversation_id = $1`, [group]);
      await entry().click({ button: "right" });
      for (const label of ["Personas", "Cambiar el nombre", "Guardar una copia", "Salir del grupo"])
        await item(label).waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-room-menu.png` });
      await item("Silenciar").click();
      await entry().getByLabel("Silenciada").waitFor();
      await page.locator("h2").filter({ hasText: name }).click({ button: "right" });
      await item("Activar avisos").click();
      await entry().getByLabel("Silenciada").waitFor({ state: "detached" });
      await page.locator("h2").filter({ hasText: name }).click({ button: "right" });
      await item("Personas").click();
      await page.getByRole("dialog").getByText(people.luis.name).first().waitFor();
      await page.keyboard.press("Escape");
      // The background of the list makes new ones.
      const list = page.locator('[data-ui="chat-list"]');
      const box = await list.boundingBox();
      await list.click({ button: "right", position: { x: box.width / 2, y: box.height - 20 } });
      await item("Nuevo grupo").click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
    });

    test("desde la lista se marca como leída y se abre", async () => {
      const { page: his } = await signIn(browser, people.luis);
      his.setDefaultTimeout(FAST);
      await openPlace(his, "Chat");
      const room = his.locator('[data-ui="chat-entry"]').filter({ hasText: name });
      await room.locator('[data-ui="chat-unread"]').waitFor();
      await room.click({ button: "right" });
      // Only who runs it changes its name.
      assert.equal(await his.getByRole("menuitem", { name: "Cambiar el nombre" }).count(), 0);
      await his.getByRole("menuitem", { name: "Marcar como leída" }).click();
      await room.locator('[data-ui="chat-unread"]').waitFor({ state: "detached" });
      await until(
        async () =>
          (
            await query(
              `select 1 from chat_member m join chat_conversation c on c.id = m.conversation_id
               where m.conversation_id = $1 and m.user_id = $2 and m.read_seq = c.last_seq`,
              [group, people.luis.userId],
            )
          ).length === 1,
        "leída en el servidor",
        FAST,
      );
      await room.click({ button: "right" });
      await his.getByRole("menuitem", { name: "Abrir", exact: true }).click();
      await his.locator('[data-ui="chat-messages"]').waitFor();
    });
  });
}
