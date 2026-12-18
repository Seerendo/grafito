/**
 * Going through the pictures of a folder, in a real browser against the local test stack
 * (project grafito-e2e): arrows, keys and a swipe, in the same window, in the order of the
 * folder, for an owned folder and a shared one. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/gallery.e2e.mjs
 *
 * Each run creates fresh "e2egal" members.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { deflateSync, crc32 } from "node:zlib";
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
} from "./vault-harness.mjs";

const PASSWORD = process.env.E2E_PASSWORD ?? "Prueba-Carga-2026";

/** A plain picture of one colour. */
function png(width, height, colour) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) raw.set(colour, y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PICTURES = [
  ["foto 1.png", png(900, 600, [190, 90, 60])],
  ["foto 2.png", png(400, 900, [60, 130, 90])],
  ["foto 10.png", png(1600, 700, [70, 90, 180])],
];

for (const engine of engines) {
  describe(`navegación de imágenes (${engine})`, () => {
    let browser;
    let owner;
    let guest;
    let ids;
    const share = randomUUID();

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      owner = await member("e2egal-owner");
      guest = await member("e2egal-guest");
      const put = (name, body) =>
        fetch(`${base}/dav/Personal/Destino/${encodeURIComponent(name)}`, {
          method: "PUT",
          headers: {
            authorization: `Basic ${Buffer.from(`${owner.email.split("@")[0]}:${PASSWORD}`).toString("base64")}`,
          },
          body,
        });
      for (const [name, body] of PICTURES) assert.equal((await put(name, body)).status, 201);
      const other = await put("foto 3.pdf", Buffer.from(await pdf("No es una imagen"), "base64"));
      assert.equal(other.status, 201);
      const rows = await query(`select id, file_name from vault_doc where user_id = $1`, [
        owner.userId,
      ]);
      ids = new Map(rows.map((row) => [row.file_name, row.id]));
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, 'Destino', 'shared', 'read')`,
        [share, owner.userId, owner.dest],
      );
      await query(`insert into share_grant (share_id, user_id, granted_at) values ($1, $2, $3)`, [
        share,
        guest.userId,
        Date.now(),
      ]);
    });
    after(() => browser?.close());

    /** The picture in the window, loaded: its name and the place it says it has. */
    async function shows(page, title, place, width) {
      const gallery = page.locator('[data-ui="window"][data-focused="true"] [data-ui="gallery"]');
      await gallery.getByText(place, { exact: true }).waitFor();
      const image = gallery.getByRole("img", { name: title, exact: true });
      await image.waitFor();
      assert.equal(
        await image.evaluate(async (img) => {
          await img.decode();
          return img.naturalWidth;
        }),
        width,
        title,
      );
      assert.equal(
        await page
          .locator(
            '[data-ui="window"][data-kind="document"], [data-ui="window"][data-kind="shared-doc"]',
          )
          .count(),
        1,
        "in the same window",
      );
      return gallery;
    }

    async function goThrough(page, prefix) {
      let gallery = await shows(page, "foto 1.png", "1 de 3", 900);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${prefix}-1.png` });
      await gallery.getByRole("button", { name: "Imagen siguiente" }).click();
      await shows(page, "foto 2.png", "2 de 3", 400);
      await page.keyboard.press("ArrowRight");
      gallery = await shows(page, "foto 10.png", "3 de 3", 1600);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${prefix}-3.png` });
      await page.keyboard.press("ArrowRight");
      await shows(page, "foto 1.png", "1 de 3", 900);
      await page.keyboard.press("ArrowLeft");
      gallery = await shows(page, "foto 10.png", "3 de 3", 1600);
      await gallery.getByRole("button", { name: "Imagen anterior" }).click();
      gallery = await shows(page, "foto 2.png", "2 de 3", 400);
      // A swipe to the left brings the next one; up or down, nothing.
      const swipe = (dx, dy) =>
        gallery
          .getByRole("img")
          .first()
          .evaluate(
            (img, { dx, dy }) => {
              const touch = (x, y) =>
                new Touch({ identifier: 1, target: img, clientX: x, clientY: y });
              const start = touch(300, 300);
              const end = touch(300 + dx, 300 + dy);
              img.dispatchEvent(
                new TouchEvent("touchstart", {
                  bubbles: true,
                  touches: [start],
                  changedTouches: [start],
                }),
              );
              img.dispatchEvent(
                new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [end] }),
              );
            },
            { dx, dy },
          );
      await swipe(20, 200);
      await shows(page, "foto 2.png", "2 de 3", 400);
      await swipe(-150, 10);
      await shows(page, "foto 10.png", "3 de 3", 1600);
    }

    test("en la carpeta propia, con flechas, teclado y dedo", async () => {
      const { page, context } = await signIn(browser, owner);
      await openDocument(page, ids.get("foto 1.png"));
      await goThrough(page, "galeria");
      await page.setViewportSize({ width: 390, height: 800 });
      await shows(page, "foto 10.png", "3 de 3", 1600);
      if (process.env.E2E_SHOTS)
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/galeria-movil.png` });
      await context.close();
    });

    test("un PDF de la misma carpeta no tiene flechas", async () => {
      const { page, context } = await signIn(browser, owner);
      await openDocument(page, ids.get("foto 3.pdf"));
      await page.locator('div[data-page="1"]:not([data-text-layer]) canvas').waitFor();
      assert.equal(await page.locator('[data-ui="gallery"]').count(), 0);
      await context.close();
    });

    test("en una carpeta compartida", async () => {
      const { page, context } = await signIn(browser, guest);
      const shares = await openPlace(page, "Compartidos conmigo");
      await shares.locator(`[data-desktop-icon="share:${share}"]`).dblclick();
      await page.locator(`[data-desktop-icon="doc:${ids.get("foto 1.png")}"]`).dblclick();
      await goThrough(page, "galeria-compartida");
      await context.close();
    });
  });
}
