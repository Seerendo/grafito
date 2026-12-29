/**
 * Videos in a real browser against the local test stack (project grafito-e2e): they play in the
 * chat, in a folder and in a tab of their own, a link that expired is asked for again, and what the
 * browser cannot play is said. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/media.e2e.mjs
 *
 * The videos are recorded by the browser itself: a canvas that changes colour.
 */
import assert from "node:assert/strict";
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
const FAST = 15_000;
const shot = async (page, name) => {
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/video-${name}.png` });
};

/** Three seconds of video, as this browser records it. */
async function recorded(page, mimeType) {
  const bytes = await page.evaluate(async (type) => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const pen = canvas.getContext("2d");
    let turn = 0;
    const paint = setInterval(() => {
      pen.fillStyle = `hsl(${turn++ * 9},80%,50%)`;
      pen.fillRect(0, 0, 320, 180);
    }, 40);
    const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: type });
    const parts = [];
    recorder.ondataavailable = (event) => parts.push(event.data);
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
    clearInterval(paint);
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
  }, mimeType);
  return Buffer.from(bytes);
}

const plays = (video, label) =>
  until(
    () => video.evaluate((one) => one.videoWidth === 320 && one.currentTime > 0.3),
    label,
    FAST,
  );

for (const engine of engines) {
  describe(`vídeos (${engine})`, () => {
    let browser;
    let files;
    const people = {};
    const pages = {};

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      for (const key of ["ana", "luis"]) {
        const who = await member(`e2emedia-${key}`);
        who.name = `${key[0].toUpperCase()}${key.slice(1)} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
        const { page } = await signIn(browser, who);
        page.setDefaultTimeout(FAST);
        page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
        pages[key] = page;
      }
      files = [
        {
          name: "obra.webm",
          mimeType: "video/webm",
          buffer: await recorded(pages.ana, "video/webm"),
        },
        {
          name: "movil.mp4",
          mimeType: "video/mp4",
          buffer: await recorded(pages.ana, "video/mp4"),
        },
        {
          name: "antiguo.avi",
          mimeType: "video/x-msvideo",
          buffer: Buffer.concat([
            Buffer.from("RIFF\x10\x10\0\0AVI LIST", "latin1"),
            Buffer.alloc(4096, 7),
          ]),
        },
      ];
    });
    after(() => browser?.close());

    test("en el chat se reproducen dentro, y solo se descargan al pulsar", async () => {
      const { ana, luis } = pages;
      await openPlace(luis, "Chat");
      await luis.getByRole("button", { name: "Nueva conversación" }).first().waitFor();
      await openPlace(ana, "Chat");
      await ana.getByRole("button", { name: "Nueva conversación" }).first().click();
      const dialog = ana.getByRole("dialog");
      await dialog.getByRole("searchbox").fill(people.luis.name);
      await dialog
        .locator('[data-ui="chat-people"]')
        .getByRole("button", { name: people.luis.name })
        .click();
      await ana
        .locator('input[type="file"][aria-label="Archivos del equipo"]')
        .setInputFiles(files);
      const ready = ana.locator('[data-ui="chat-attached"] li[data-ready="true"]');
      await until(async () => (await ready.count()) === 3, "subidos", 30_000);
      await ana.locator('[data-ui="chat-text"]').fill("ahí van");
      await ana.keyboard.press("Enter");

      const asked = [];
      luis.on("request", (one) => /\/api\/chat\/files\//.test(one.url()) && asked.push(one.url()));
      await luis.setViewportSize({ width: 382, height: 700 });
      await luis
        .locator('[data-ui="chat"]')
        .getByRole("button", { name: new RegExp(`^${people.ana.name}`) })
        .click();
      const message = luis.locator('[data-ui="chat-message"]').last();
      await message.getByText("ahí van").waitFor();
      const card = (name) => message.locator('[data-ui="chat-media"]').filter({ hasText: name });
      await card("obra.webm").waitFor();
      await luis.waitForTimeout(500);
      assert.deepEqual(asked, [], "nothing before it is asked for");
      await shot(luis, "chat-antes");

      for (const name of ["obra.webm", "movil.mp4"]) {
        await card(name)
          .getByRole("button", { name: `Reproducir ${name}` })
          .click();
        await plays(card(name).locator("video"), name);
        const box = await card(name).locator("video").boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 382, "inside the window");
      }
      await shot(luis, "chat");
      await card("antiguo.avi").getByRole("button", { name: "Reproducir antiguo.avi" }).click();
      const trouble = card("antiguo.avi").locator('[data-trouble="format"]');
      await trouble.getByText("Este navegador no puede reproducir este formato.").waitFor();
      await trouble.getByRole("link", { name: "Descargar" }).waitFor();
      await trouble.scrollIntoViewIfNeeded();
      await shot(luis, "chat-formato");
    });

    test("en una pestaña propia también se reproduce, sin permitir nada más", async () => {
      const { luis } = pages;
      const href = await luis
        .locator('[data-ui="chat-media"]')
        .filter({ hasText: "obra.webm" })
        .getByRole("link", { name: "obra.webm" })
        .first()
        .getAttribute("href");
      const tab = await luis.context().newPage();
      const answer = await tab.goto(new URL(href, base).href);
      const rules = answer.headers()["content-security-policy"];
      assert.match(rules, /default-src 'none'/);
      assert.match(rules, /media-src 'self'/);
      assert.doesNotMatch(rules, /script-src/);
      await plays(tab.locator("video"), "in its tab");
      await tab.close();
    });

    test("un enlace caducado se pide otra vez y sigue donde iba", async () => {
      const { luis } = pages;
      await luis.reload();
      await luis
        .locator('[data-ui="chat"]')
        .getByRole("button", { name: new RegExp(`^${people.ana.name}`) })
        .or(luis.locator('[data-ui="chat-message"]').last())
        .first()
        .waitFor();
      const media = luis.locator('[data-ui="chat-media"]').filter({ hasText: "movil.mp4" });
      if (!(await media.count()))
        await luis
          .locator('[data-ui="chat"]')
          .getByRole("button", { name: new RegExp(`^${people.ana.name}`) })
          .click();
      let old = "";
      let refused = 0;
      await luis.route("**/api/chat/files/**", (route) => {
        const pass = new URL(route.request().url()).searchParams.get("t");
        old ||= pass;
        if (pass !== old) return route.continue();
        refused += 1;
        return route.fulfill({ status: 403, body: "{}" });
      });
      await media.getByRole("button", { name: "Reproducir movil.mp4" }).click();
      await plays(media.locator("video"), "with another link");
      assert.ok(refused >= 1, "the first link was refused");
      // Cut halfway, with its link expired as well.
      const video = media.locator("video");
      old = new URL(await video.getAttribute("src"), base).searchParams.get("t");
      await video.evaluate((one) => {
        one.pause();
        one.currentTime = 2;
      });
      await until(() => video.evaluate((one) => !one.seeking), "at two seconds", FAST);
      await video.evaluate((one) => {
        Object.defineProperty(one, "error", { value: { code: 2 } });
        one.dispatchEvent(new Event("error"));
      });
      await until(
        async () => !(await video.getAttribute("src").catch(() => old)).includes(old),
        "another link",
        FAST,
      );
      await until(
        () => video.evaluate((one) => !one.error && Math.abs(one.currentTime - 2) < 0.2),
        "where it was",
        FAST,
      );
      await luis.unroute("**/api/chat/files/**");
    });

    test("en una carpeta se reproducen, se salta por ellos y se dice lo que no se puede", async () => {
      const { ana: page } = pages;
      await page.setViewportSize({ width: 1280, height: 860 });
      const win = await openPlace(page, "Carpeta Personal");
      await win.locator('[data-ui="desktop-grid"]').waitFor();
      await page.evaluate(
        (all) => {
          const data = new DataTransfer();
          for (const { name, mimeType, bytes } of all)
            data.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
          const grid = document.querySelector('[data-ui="window"] [data-ui="desktop-grid"]');
          for (const type of ["dragenter", "dragover", "drop"])
            grid.dispatchEvent(
              new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
            );
        },
        files.map(({ name, mimeType, buffer }) => ({ name, mimeType, bytes: [...buffer] })),
      );
      const idOf = async (name) => {
        let row;
        await until(
          async () =>
            (row = (
              await query(
                `select id from vault_doc where user_id = $1 and file_name = $2 and file_key is not null and not deleted`,
                [people.ana.userId, name],
              )
            )[0]),
          name,
          40_000,
        );
        return row.id;
      };
      const open = async (name) => {
        await win.locator(`[data-desktop-icon="doc:${await idOf(name)}"]`).dblclick();
        const doc = page.locator('[data-ui="window"][data-kind="document"]');
        await doc.waitFor();
        return doc;
      };
      const close = async (doc) => {
        await doc.locator('[data-ui="window-close"]').click();
        await doc.waitFor({ state: "detached" });
      };
      let doc = await open("movil.mp4");
      const video = doc.locator("video");
      await video.waitFor();
      await video.evaluate((one) => one.play());
      await plays(video, "in a folder");
      await video.evaluate((one) => {
        one.pause();
        one.currentTime = 2;
      });
      await until(
        () => video.evaluate((one) => !one.seeking && Math.abs(one.currentTime - 2) < 0.2),
        "jumps",
        FAST,
      );
      await shot(page, "carpeta");
      await close(doc);

      doc = await open("antiguo.avi");
      await doc.locator('[data-trouble="format"]').waitFor();
      await doc
        .locator('[data-trouble="format"]')
        .getByRole("link", { name: "Descargar" })
        .waitFor();
      await shot(page, "carpeta-formato");
      await close(doc);

      await win.locator(`[data-desktop-icon="doc:${await idOf("obra.webm")}"]`).click();
      await page.keyboard.press("Space");
      const quick = page.locator('[data-ui="quick-preview"] video');
      await quick.waitFor();
      await quick.evaluate((one) => one.play());
      await plays(quick, "in the quick preview");
      await page.keyboard.press("Escape");
      await quick.waitFor({ state: "detached" });
    });
  });
}
