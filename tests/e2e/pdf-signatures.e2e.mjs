/**
 * PDF signature rectangles in real browser engines (Chromium, Firefox, WebKit) against a running
 * Grafito on the local test stack. Not part of `npm test`: it needs the stack and
 * Playwright, which is not a project dependency.
 *
 *   E2E_BASE_URL=http://127.0.0.1:3200 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chromium,firefox,webkit,chrome \
 *   node --test tests/e2e/pdf-signatures.e2e.mjs
 *
 * The app must use the test stack's Postgres and MinIO (see signature-seed.mjs).
 * Each browser reseeds the "e2esig-" rows, so runs are repeatable.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { deflateSync, crc32 } from "node:zlib";
import { AwsClient } from "aws4fetch";
import { PDFDocument, PDFName, decodePDFRawStream } from "pdf-lib";
import pg from "pg";
import { PASSWORD, seed } from "./signature-seed.mjs";
import { openDocument, openPlace, until } from "./vault-harness.mjs";

const base = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3200").replace(/\/+$/, "");
const playwright = await import(process.env.E2E_PLAYWRIGHT ?? "playwright");
const engines = (process.env.E2E_BROWSERS ?? "chromium,firefox,webkit").split(",");
const WAIT = 90_000;
/** Geometry tolerance as a fraction of the page: about 2 px on an 800 px page. */
const TOLERANCE = 0.004;

const SIGNER = "e2esig-signer";
const OWNER = "e2esig-owner";
const OUTSIDER = "e2esig-outsider";

/** The rectangle the owner draws for the signer in the first test, as fractions of page 3. */
const DRAWN = { page: 3, x: 0.55, y: 0.6, w: 0.3, h: 0.1 };

function database() {
  return new pg.Client({
    connectionString:
      process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito",
  });
}

/** A small opaque PNG to sign with. */
function signaturePng() {
  const width = 60;
  const height = 24;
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
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const ink = Math.abs(y - height / 2 - Math.sin(x / 6) * 6) < 2 ? 20 : 255;
      raw[at] = ink;
      raw[at + 1] = ink;
      raw[at + 2] = ink === 255 ? 255 : 120;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A large opaque photo of a signature: dark ink on yellowish paper, wider than any rectangle,
 * with wide empty margins.
 */
function paperSignaturePng() {
  const width = 900;
  const height = 300;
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
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const ink = x > 120 && x < 780 && Math.abs(y - 150 - Math.sin(x / 30) * 40) < 6;
      raw.set(ink ? [25, 30, 80] : [240, 228, 190], at);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** An object of the test stack's bucket. */
async function objectBytes(key) {
  const s3 = new AwsClient({
    accessKeyId: process.env.S3_ACCESS_KEY ?? "grafito",
    secretAccessKey: process.env.S3_SECRET_KEY ?? "grafito-secret",
    service: "s3",
    region: process.env.S3_REGION ?? "us-east-1",
  });
  const endpoint = process.env.S3_ENDPOINT ?? "http://127.0.0.1:19000";
  const response = await s3.fetch(`${endpoint}/${process.env.S3_BUCKET ?? "grafito"}/${key}`);
  assert.equal(response.status, 200, `object ${key}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Sign in the way the app does (password sign-in, bearer token in localStorage). Without
 * cookies the session lives only in that token, as on a plain-HTTP address other than
 * localhost, where browsers refuse the Secure __Host- cookies.
 */
async function signIn(browser, login, { cookies = true, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT);
  await page.goto(`${base}/login`);
  const attempt = () =>
    page.evaluate(
      async ({ email, password }) => {
        const response = await fetch("/api/auth/sign-in/email", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const token = response.headers.get("set-auth-token");
        if (token) localStorage.setItem("grafito-auth.bearer-token", token);
        return { status: response.status, token };
      },
      { email: `${login}@grafito.app`, password: PASSWORD },
    );
  let { status, token } = await attempt();
  // With no earlier token to fall back on, wait for the sign-in limit to reopen.
  for (let tries = 0; status === 429 && !tokens.has(login) && tries < 30; tries += 1) {
    await page.waitForTimeout(3000);
    ({ status, token } = await attempt());
  }
  if (status === 429 && tokens.has(login)) {
    // Sign-in is rate limited: later sessions of a login reuse its first bearer token.
    await page.evaluate(
      (value) => localStorage.setItem("grafito-auth.bearer-token", value),
      tokens.get(login),
    );
    await context.clearCookies();
    return { context, page };
  }
  assert.equal(status, 200, `sign-in ${login}`);
  if (token) tokens.set(login, token);
  if (!cookies) await context.clearCookies();
  return { context, page };
}

/** First bearer token of each login, for when sign-in starts answering 429. */
const tokens = new Map();

/** Wait until the signature state settled and page 1 of the PDF is laid out. */
async function pdfReady(page, state = "ready") {
  await page.locator(`[data-ui="pdf-signatures"][data-state="${state}"]`).waitFor();
  await page.locator('div[data-page="1"]:not([data-text-layer]) canvas').waitFor();
}

/**
 * Every signature rectangle with its page, status, label, buttons and position relative to its
 * page. Each one is scrolled into view and hit-tested at its centre, so a box hidden under
 * another layer counts as not visible (signed boxes let clicks through and are not hit-tested).
 */
async function boxes(page) {
  const count = await page.locator('[data-ui="pdf-sign"]').count();
  const out = [];
  for (let index = 0; index < count; index += 1) {
    const box = page.locator('[data-ui="pdf-sign"]').nth(index);
    await box.scrollIntoViewIfNeeded();
    // Let the scroll settle before measuring.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    out.push(
      await box.evaluate((element) => {
        const host = element.closest("div[data-page]:not([data-text-layer])");
        const rect = element.getBoundingClientRect();
        const frame = host.getBoundingClientRect();
        const style = getComputedStyle(element);
        const centre = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          page: Number(host.dataset.page),
          status: element.dataset.status,
          label: element.querySelector("span")?.textContent ?? "",
          buttons: [...element.querySelectorAll("button")].map((button) => button.textContent),
          x: (rect.left - frame.left) / frame.width,
          y: (rect.top - frame.top) / frame.height,
          w: rect.width / frame.width,
          h: rect.height / frame.height,
          pixels: { width: rect.width, height: rect.height },
          shown: style.visibility !== "hidden" && style.display !== "none" && rect.width > 4,
          onTop:
            element.dataset.status === "signed" ||
            Boolean(centre && (element === centre || element.contains(centre))),
        };
      }),
    );
  }
  return out;
}

/** The seeded rectangles plus the one the owner draws, as each viewer should see them. */
function expected(boxRows, { drawn = true } = {}) {
  const rows = boxRows.map(([id, , signer, status, page, x, y, w, h]) => ({
    id,
    signer,
    status,
    page,
    x,
    y,
    w,
    h,
  }));
  if (drawn) rows.push({ id: "drawn", signer: SIGNER, status: "pending", ...DRAWN });
  return rows;
}

function sameGeometry(actual, want, tolerance = TOLERANCE) {
  return ["x", "y", "w", "h"].every((key) => Math.abs(actual[key] - want[key]) <= tolerance);
}

/** Each wanted rectangle is present once, visible, on top, at its place on its page. */
function assertBoxes(actual, wanted, viewer, tolerance = TOLERANCE) {
  assert.equal(actual.length, wanted.length, `${viewer}: number of rectangles`);
  const left = [...actual];
  for (const want of wanted) {
    const near = want.id === "drawn" ? 0.02 : tolerance;
    const at = left.findIndex(
      (box) =>
        box.page === want.page && box.status === want.status && sameGeometry(box, want, near),
    );
    assert.ok(
      at >= 0,
      `${viewer}: missing ${want.status} rectangle on page ${want.page} at ${want.x},${want.y}; got ${JSON.stringify(actual)}`,
    );
    const [box] = left.splice(at, 1);
    assert.ok(box.shown, `${viewer}: rectangle ${want.id} is not visible`);
    assert.ok(box.onTop, `${viewer}: rectangle ${want.id} is covered by another layer`);
    assert.ok(box.pixels.width > 20 && box.pixels.height > 10, `${viewer}: ${want.id} too small`);
    const mine = want.signer === viewer && want.status === "pending";
    assert.equal(
      box.buttons.includes("Firmar"),
      mine,
      `${viewer}: "Firmar" on ${want.id} only for its pending signer`,
    );
    if (want.status === "declined") assert.match(box.label, /Rechazada/);
    if (want.status === "pending") assert.match(box.label, /Pendiente/);
  }
}

/** Open a document shared with this person, from «Compartidos conmigo» on the desktop. */
async function openShared(page, title) {
  const shares = await openPlace(page, "Compartidos conmigo");
  await shares.locator("[data-desktop-icon^='share:']").filter({ hasText: title }).dblclick();
}

/** Any server function call; a build names them with a hash, so what they carry tells them apart. */
const isServerFn = (url) => url.pathname.includes("/_serverFn/");

/**
 * Replay a captured server function call with the session of `page`. The app sends the bearer
 * token inside the call too, so the captured one (`from`) is replaced there as well.
 */
async function replay(page, call, from) {
  const token = await page.evaluate(() => localStorage.getItem("grafito-auth.bearer-token"));
  assert.ok(token, "a session to replay with");
  const url = call.url.replaceAll(encodeURIComponent(from), encodeURIComponent(token));
  const body = call.body?.replaceAll(from, token);
  return page.evaluate(
    async ({ url, method, headers, body, token }) => {
      const response = await fetch(url, {
        method,
        headers: { ...headers, authorization: `Bearer ${token}` },
        body,
      });
      return { status: response.status, text: await response.text() };
    },
    { ...call, url, body, token },
  );
}

/** What is needed to send a request again, without the session it was sent with. */
function captured(request) {
  const headers = Object.fromEntries(
    Object.entries(request.headers()).filter(([name]) => /^(accept|content-type|x-)/.test(name)),
  );
  return { url: request.url(), method: request.method(), headers, body: request.postData() };
}

/**
 * Draw a signature rectangle as the owner and assign it to the signer. `at` is in fractions of
 * its page. With click, the owner only clicks at its top-left corner and the app gives it the
 * stamp's size.
 */
async function drawBox(page, at, { click = false } = {}) {
  await page.getByRole("button", { name: "Añadir espacio de firma" }).click();
  const target = page.locator(`div[data-page="${at.page}"]:not([data-text-layer])`);
  await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
  // Pages take their own size once PDF.js renders them (page 3 is Letter, not A4).
  await target.locator("canvas").evaluate(
    (canvas) =>
      new Promise((done) => {
        const check = () => (canvas.height > 150 ? done(null) : requestAnimationFrame(check));
        check();
      }),
  );
  await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
  if (click) {
    // A click far down the page would land below the window: bring that spot into view.
    await target.evaluate((element, fy) => {
      element.closest(".overflow-auto").scrollBy(0, element.offsetHeight * fy - 200);
    }, at.y);
  }
  const frame = await target.boundingBox();
  const point = (fx, fy) => [frame.x + frame.width * fx, frame.y + frame.height * fy];
  await page.mouse.move(...point(at.x, at.y));
  await page.mouse.down();
  if (!click) {
    await page.mouse.move(...point(at.x + at.w / 2, at.y + at.h / 2), { steps: 4 });
    await page.mouse.move(...point(at.x + at.w, at.y + at.h), { steps: 4 });
  }
  await page.mouse.up();
  await page.getByRole("radio", { name: new RegExp(SIGNER) }).click();
  await page.getByRole("button", { name: "Asignar" }).click();
}

/** Sign the signer's pending rectangle on `pageNumber` with the test image. */
async function signAsSigner(page, pageNumber) {
  const mine = page.locator(
    `div[data-page="${pageNumber}"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]`,
  );
  await mine.scrollIntoViewIfNeeded();
  const chooser = page.waitForEvent("filechooser");
  await mine.getByRole("button", { name: "Firmar" }).click();
  await (
    await chooser
  ).setFiles({ name: "firma.png", mimeType: "image/png", buffer: signaturePng() });
  await page
    .locator(
      `div[data-page="${pageNumber}"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="signed"]`,
    )
    .waitFor();
}

/** One row of the test database. */
async function row(text, values) {
  const client = database();
  await client.connect();
  try {
    return (await client.query(text, values)).rows[0];
  } finally {
    await client.end();
  }
}

/** Open the owner's copy of the contract. */
async function openAsOwner(page) {
  await page.goto(`${base}/`);
  await openDocument(page, "e2esig-doc");
  await pdfReady(page);
}

for (const engine of engines) {
  describe(`firmas PDF en ${engine}`, { concurrency: false }, () => {
    let browser;
    let data;
    let wanted;
    const opened = [];
    const track = (session) => {
      opened.push(session.context);
      return session;
    };

    before(async () => {
      data = await seed();
      wanted = expected(data.boxes, { drawn: false });
      // "chrome" is the installed Google Chrome; the others are Playwright's own engines.
      browser =
        engine === "chrome"
          ? await playwright.chromium.launch({ channel: "chrome" })
          : await playwright[engine].launch();
    });

    after(async () => {
      for (const context of opened) await context.close().catch(() => undefined);
      await browser?.close();
    });

    test("el propietario dibuja un recuadro y elige a quién firma", async () => {
      const { page } = track(await signIn(browser, OWNER));
      await page.goto(`${base}/`);
      await openDocument(page, data.docId);
      await pdfReady(page);
      assertBoxes(await boxes(page), expected(data.boxes, { drawn: false }), OWNER);
      await page.getByRole("button", { name: "Añadir espacio de firma" }).click();
      const target = page.locator(`div[data-page="${DRAWN.page}"]:not([data-text-layer])`);
      await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
      // Pages take their own size once PDF.js renders them (page 3 is Letter, not A4).
      await target.locator("canvas").evaluate(
        (canvas) =>
          new Promise((done) => {
            const check = () => (canvas.height > 150 ? done(null) : requestAnimationFrame(check));
            check();
          }),
      );
      // The document window is shorter than the page: bring the place to draw on into view.
      await target.evaluate((element, y) => {
        let pane = element.parentElement;
        while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY))
          pane = pane.parentElement;
        const page = element.getBoundingClientRect();
        pane.scrollTop += page.top + page.height * y - pane.getBoundingClientRect().top - 40;
      }, DRAWN.y);
      const frame = await target.boundingBox();
      const point = (fx, fy) => [frame.x + frame.width * fx, frame.y + frame.height * fy];
      await page.mouse.move(...point(DRAWN.x, DRAWN.y));
      await page.mouse.down();
      await page.mouse.move(...point(DRAWN.x + DRAWN.w / 2, DRAWN.y + DRAWN.h / 2), { steps: 4 });
      await page.mouse.move(...point(DRAWN.x + DRAWN.w, DRAWN.y + DRAWN.h), { steps: 4 });
      await page.mouse.up();
      await page.getByRole("radio", { name: new RegExp(SIGNER) }).click();
      await page.getByRole("button", { name: "Asignar" }).click();
      await page.locator('[data-ui="pdf-sign"]').nth(data.boxes.length).waitFor();
      wanted = expected(data.boxes);
      assertBoxes(await boxes(page), wanted, OWNER);
    });

    test("la persona invitada lo ve desde su lista de firmas pendientes", async () => {
      const { page } = track(await signIn(browser, SIGNER, { cookies: false }));
      await page.goto(`${base}/`);
      // Pending signatures sit on the desktop, above its icons.
      const list = page.locator("section").filter({ hasText: "Firmas pendientes" });
      await list.getByText("Contrato e2e").first().click();
      await pdfReady(page);
      assertBoxes(await boxes(page), wanted, SIGNER);

      // Another document and back again.
      await openShared(page, "Otra nota e2e");
      await page.locator('[data-ui="pdf-signatures"]').waitFor({ state: "detached" });
      await openShared(page, "Contrato e2e");
      await pdfReady(page);
      assertBoxes(await boxes(page), wanted, SIGNER);
    });

    test("por enlace directo, tras recargar y en una sesión nueva", async () => {
      const first = track(await signIn(browser, SIGNER));
      await first.page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(first.page);
      assertBoxes(await boxes(first.page), wanted, SIGNER);
      await first.page.reload();
      await pdfReady(first.page);
      assertBoxes(await boxes(first.page), wanted, SIGNER);

      // A second session of the same person, only with the bearer token, while the first is open.
      const second = track(await signIn(browser, SIGNER, { cookies: false }));
      await second.page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(second.page);
      assertBoxes(await boxes(second.page), wanted, SIGNER);
    });

    test("un fallo de red se ve como error y se recupera al reintentar", async () => {
      const { page } = track(await signIn(browser, SIGNER));
      let blocked = true;
      await page.route(isServerFn, async (route) => {
        if (!blocked || route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        // Only the answer of signatureState says whether one may ask for signatures.
        if ((await response.text()).includes("canRequest")) return route.abort("failed");
        return route.fulfill({ response });
      });
      await page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(page, "error");
      await page.getByText("No se pudieron leer las firmas.").first().waitFor();
      assert.equal(await page.locator('[data-ui="pdf-sign"]').count(), 0);
      blocked = false;
      await page.getByRole("button", { name: "Reintentar" }).click();
      await pdfReady(page);
      assertBoxes(await boxes(page), wanted, SIGNER);
    });

    test("al redimensionar y con otra densidad de píxeles siguen en su sitio", async () => {
      const { page } = track(await signIn(browser, SIGNER));
      await page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(page);
      for (const size of [
        { width: 1600, height: 1000 },
        { width: 820, height: 900 },
        { width: 390, height: 844 },
      ]) {
        const before = await page
          .locator('div[data-page="1"]:not([data-text-layer])')
          .boundingBox();
        await page.setViewportSize(size);
        await page.waitForFunction(
          (width) =>
            document
              .querySelector('div[data-page="1"]:not([data-text-layer])')
              ?.getBoundingClientRect().width !== width,
          before.width,
        );
        await page.locator('div[data-page="1"]:not([data-text-layer]) canvas').waitFor();
        assertBoxes(await boxes(page), wanted, SIGNER);
      }
      for (const deviceScaleFactor of [1.25, 2]) {
        const dense = track(await signIn(browser, SIGNER, { deviceScaleFactor }));
        await dense.page.goto(`${base}/shared/${data.shareId}`);
        await pdfReady(dense.page);
        assertBoxes(await boxes(dense.page), wanted, SIGNER);
      }
    });

    test("quien no tiene acceso no ve los recuadros ni puede firmar", async () => {
      // The calls the viewer makes for the signer: reading the state, and an answer that is
      // captured and never reaches the server.
      const signer = track(await signIn(browser, SIGNER));
      const calls = {};
      await signer.page.route(isServerFn, async (route) => {
        const request = route.request();
        if (request.method() === "POST" && /declined/.test(request.postData() ?? "")) {
          calls.answer = captured(request);
          return route.abort("failed");
        }
        if (request.method() !== "GET") return route.continue();
        const response = await route.fetch();
        if ((await response.text()).includes("canRequest")) calls.state = captured(request);
        return route.fulfill({ response });
      });
      await signer.page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(signer.page);
      const mine = signer.page
        .locator('[data-ui="pdf-sign"][data-status="pending"]')
        .filter({ has: signer.page.getByRole("button", { name: "Rechazar" }) })
        .first();
      await mine.scrollIntoViewIfNeeded();
      await mine.getByRole("button", { name: "Rechazar" }).click();
      await until(() => Boolean(calls.state && calls.answer), "the signer's calls");
      const statuses = () =>
        row(
          `select string_agg(id || ':' || status, ',' order by id) as all
            from doc_signature where doc_id = $1`,
          [data.docId],
        );
      const before = (await statuses()).all;

      const { page } = track(await signIn(browser, OUTSIDER));
      await page.goto(`${base}/shared/${data.shareId}`);
      await page.getByText("No existe o ya no está compartido contigo.").waitFor();
      assert.equal(await page.locator('[data-ui="pdf-sign"]').count(), 0);
      // The same calls with the outsider's session. The signer's own session does read the state.
      const from = await signer.page.evaluate(() =>
        localStorage.getItem("grafito-auth.bearer-token"),
      );
      assert.ok(calls.state.url.includes(encodeURIComponent(from)), "the call carries its token");
      assert.ok(calls.answer.body.includes(from), "the answer carries its token");
      const allowed = await replay(signer.page, calls.state, from);
      assert.ok(allowed.text.includes(SIGNER), "the replayed call works for the signer");
      const state = await replay(page, calls.state, from);
      assert.ok(state.text.includes("canRequest"), `outsider state: ${state.status}`);
      assert.ok(!state.text.includes(SIGNER), "the outsider sees no signature");
      const answer = await replay(page, calls.answer, from);
      assert.notEqual(answer.status, 401, "the outsider is signed in");
      assert.equal((await statuses()).all, before, "the outsider's answer changes nothing");
    });

    test("firmar y rechazar cambian el estado de cada recuadro", async () => {
      // The owner declines their own request on page 1.
      const owner = track(await signIn(browser, OWNER));
      await owner.page.goto(`${base}/`);
      await openDocument(owner.page, data.docId);
      await pdfReady(owner.page);
      const ownBox = owner.page.locator(
        'div[data-page="1"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]',
      );
      await ownBox.scrollIntoViewIfNeeded();
      await ownBox.getByRole("button", { name: "Rechazar" }).click();
      await owner.page
        .locator(
          'div[data-page="1"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="declined"]',
        )
        .waitFor();

      // The signer signs the rectangle drawn for them on page 3 with an image.
      const { page } = track(await signIn(browser, SIGNER));
      await page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(page);
      const mine = page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]',
      );
      await mine.scrollIntoViewIfNeeded();
      const chooser = page.waitForEvent("filechooser");
      await mine.getByRole("button", { name: "Firmar" }).click();
      await (
        await chooser
      ).setFiles({ name: "firma.png", mimeType: "image/png", buffer: signaturePng() });
      await page
        .locator(
          'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="signed"]',
        )
        .waitFor();
      await pdfReady(page);
      const now = wanted.map((box) =>
        box.id === "e2esig-owner-box"
          ? { ...box, status: "declined" }
          : box.id === "drawn"
            ? { ...box, status: "signed" }
            : box,
      );
      assertBoxes(await boxes(page), now, SIGNER);
      wanted = now;
    });

    test("el propietario rechaza una firma estampada y el PDF vuelve a antes del sello", async () => {
      const stamp = await row(
        `select id, file_before, file_after from doc_signature
          where doc_id = $1 and signer_id = $2 and status = 'signed'`,
        [data.docId, data.ids[SIGNER]],
      );
      assert.ok(stamp?.file_before && stamp.file_after, "the stamp's file keys are recorded");
      const before = await row(`select file_key from vault_doc where id = $1`, [data.docId]);
      assert.equal(before.file_key, stamp.file_after, "the current PDF is the stamped one");

      const { page } = track(await signIn(browser, OWNER));
      await openAsOwner(page);
      const signed = page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="signed"]',
      );
      await signed.scrollIntoViewIfNeeded();
      const labels = await signed.locator("button").allTextContents();
      assert.ok(labels.includes("Rechazar firma"), `owner buttons: ${labels}`);
      assert.ok(labels.includes("Quitar"), `owner buttons: ${labels}`);
      await signed.getByRole("button", { name: "Rechazar firma" }).click();
      const dialog = page.getByRole("dialog", { name: "Rechazar firma" });
      await dialog.getByText("e2esig-signer").waitFor();
      await dialog.getByRole("button", { name: "Rechazar firma" }).click();
      await dialog.waitFor({ state: "detached" });
      await page
        .locator(
          'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]',
        )
        .waitFor();

      const after = await row(`select status from doc_signature where id = $1`, [stamp.id]);
      assert.equal(after.status, "pending", "the request is open again");
      // The PDF before the stamp comes back as a new version: a copy of it under a new key.
      const file = await row(`select file_key from vault_doc where id = $1`, [data.docId]);
      assert.notEqual(file.file_key, stamp.file_after, "the stamped PDF is no longer current");
      const copy = await row(
        `select source_key from doc_signature_copy where doc_id = $1 and file_key = $2`,
        [data.docId, file.file_key],
      );
      assert.equal(copy?.source_key, stamp.file_before, "the PDF before the stamp is back");
      const audit = await row(
        `select outcome from audit_event where action = 'signature.reject' and target = $1
          order by at desc limit 1`,
        [`${data.docId}:${stamp.id}`],
      );
      assert.equal(audit?.outcome, "ok", "the rejection is audited");

      // The signer sees the rectangle pending again and can sign it.
      const signer = track(await signIn(browser, SIGNER));
      await signer.page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(signer.page);
      const box = signer.page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]',
      );
      await box.scrollIntoViewIfNeeded();
      assert.ok((await box.locator("button").allTextContents()).includes("Firmar"));
    });

    test("tras restaurar una versión, el propietario quita el recuadro firmado y pone otro", async () => {
      // The signer signs again, so the PDF carries a stamp.
      const signer = track(await signIn(browser, SIGNER));
      await signer.page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(signer.page);
      await signAsSigner(signer.page, 3);
      const stamped = await row(`select file_key from vault_doc where id = $1`, [data.docId]);

      // The owner restores the version before the stamp.
      const { page } = track(await signIn(browser, OWNER));
      await openAsOwner(page);
      await page.getByRole("button", { name: "Más acciones" }).click();
      await page.getByRole("button", { name: "Historial" }).click();
      const history = page.getByRole("dialog", { name: "Historial" });
      const versions = history.locator("li button");
      await versions.first().waitFor();
      assert.ok((await versions.count()) >= 2, "there is an earlier version");
      await versions.nth(1).click();
      await history.getByRole("button", { name: "Restaurar esta versión" }).click();
      await history.waitFor({ state: "detached" });
      const restored = await row(`select file_key from vault_doc where id = $1`, [data.docId]);
      assert.notEqual(restored.file_key, stamped.file_key, "the restored PDF is current");

      // The signed rectangle no longer matches the PDF: the owner can still remove it.
      await page.reload();
      await pdfReady(page);
      const signed = page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="signed"]',
      );
      await signed.scrollIntoViewIfNeeded();
      const labels = await signed.locator("button").allTextContents();
      assert.ok(labels.includes("Quitar"), `owner buttons after restore: ${labels}`);
      const count = await page.locator('[data-ui="pdf-sign"]').count();
      await signed.getByRole("button", { name: "Quitar" }).click();
      await page.waitForFunction(
        (n) => document.querySelectorAll('[data-ui="pdf-sign"]').length === n - 1,
        count,
      );

      // And place a new rectangle for the same signer.
      // This time with one click: the rectangle takes the stamp's own size (170 x 52 points on
      // the 612 x 792 Letter page).
      const again = { page: 3, x: 0.1, y: 0.75, w: 170 / 612, h: 52 / 792 };
      await drawBox(page, again, { click: true });
      await page.waitForFunction(
        (n) => document.querySelectorAll('[data-ui="pdf-sign"]').length === n,
        count,
      );
      const fresh = await row(
        `select count(*)::int as n from doc_signature
          where doc_id = $1 and signer_id = $2 and status = 'pending'`,
        [data.docId, data.ids[SIGNER]],
      );
      assert.equal(fresh.n, 1, "a new pending request for the signer");
      wanted = expected(data.boxes, { drawn: false })
        .map((box) => (box.id === "e2esig-owner-box" ? { ...box, status: "declined" } : box))
        .concat([{ id: "drawn", signer: SIGNER, status: "pending", ...again }]);
      assertBoxes(await boxes(page), wanted, OWNER);
    });

    test("firmar no recarga el visor: la firma sale transparente y dentro de su recuadro", async () => {
      const { page } = track(await signIn(browser, SIGNER));
      await page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(page);
      const pending = page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="pending"]',
      );
      await pending.scrollIntoViewIfNeeded();
      await page.locator('div[data-page="3"]:not([data-text-layer]) canvas').evaluate(
        (canvas) =>
          new Promise((done) => {
            const check = () => (canvas.height > 150 ? done(null) : requestAnimationFrame(check));
            check();
          }),
      );
      // Watch the viewer while signing: a reload would remove the page canvases or show
      // "Cargando…", and would lose the scroll position.
      const scrollBefore = await page.evaluate(() => {
        const page3 = document.querySelector('div[data-page="3"]:not([data-text-layer])');
        const scroller = page3.closest(".overflow-auto");
        for (const canvas of document.querySelectorAll("div[data-page] canvas"))
          canvas.dataset.e2eKeep = "1";
        window.__e2eReload = { removed: [], loading: 0 };
        new MutationObserver((records) => {
          for (const record of records) {
            // Only page canvases count (libraries add and drop scratch canvases on body).
            for (const node of record.removedNodes)
              if (
                node instanceof Element &&
                (node.querySelector("div[data-page] canvas") ||
                  (node.matches("canvas") && record.target.closest?.("div[data-page]")) ||
                  (node.matches("div[data-page]") && node.querySelector("canvas")))
              )
                window.__e2eReload.removed.push(`${node.tagName} ${node.className}`);
            for (const node of record.addedNodes)
              if (node.textContent === "Cargando…") window.__e2eReload.loading += 1;
          }
        }).observe(document.body, { childList: true, subtree: true });
        return scroller.scrollTop;
      });
      const before = await row(`select file_key from vault_doc where id = $1`, [data.docId]);

      const chooser = page.waitForEvent("filechooser");
      await pending.getByRole("button", { name: "Firmar" }).click();
      await (
        await chooser
      ).setFiles({ name: "firma.png", mimeType: "image/png", buffer: paperSignaturePng() });
      const signed = page.locator(
        'div[data-page="3"]:not([data-text-layer]) [data-ui="pdf-sign"][data-status="signed"]',
      );
      await signed.waitFor();
      // Let the stamped version and its new link arrive and be drawn.
      await page.waitForTimeout(6000);

      const watch = await page.evaluate(() => ({
        ...window.__e2eReload,
        kept: [...document.querySelectorAll("div[data-page] canvas")].every(
          (canvas) => canvas.dataset.e2eKeep === "1",
        ),
        scroll: document
          .querySelector('div[data-page="3"]:not([data-text-layer])')
          .closest(".overflow-auto").scrollTop,
      }));
      assert.deepEqual(watch.removed, [], "no page canvas was removed");
      assert.equal(watch.loading, 0, "the viewer never went back to loading");
      assert.ok(watch.kept, "the same page canvases are on screen");
      assert.ok(Math.abs(watch.scroll - scrollBefore) < 4, `scroll kept: ${watch.scroll}`);
      const tint = await signed.evaluate((element) => getComputedStyle(element).backgroundColor);
      assert.match(tint, /rgba\(0, 0, 0, 0\)|transparent/, `no tint over the signature: ${tint}`);

      // The stamped PDF carries a transparent image inside the rectangle, not stretched.
      const after = await row(`select file_key from vault_doc where id = $1`, [data.docId]);
      assert.notEqual(after.file_key, before.file_key, "the PDF was stamped");
      const pdf = await PDFDocument.load(await objectBytes(after.file_key));
      const page3 = pdf.getPage(2);
      const { width: pw, height: ph } = page3.getCropBox();
      const stream = page3.node.Contents();
      const refs = stream && "asArray" in stream ? stream.asArray() : [stream];
      const ops = refs
        .map((ref) => pdf.context.lookup(ref))
        .map((raw) => Buffer.from(decodePDFRawStream(raw).decode()).toString("latin1"))
        .join("\n");
      const draws = [
        ...ops.matchAll(
          /1 0 0 1 ([\d.]+) ([\d.]+) cm\s+1 0 0 1 0 0 cm\s+([\d.]+) 0 0 ([\d.]+) 0 0 cm[\s\S]*?\/(\S+) Do/g,
        ),
      ];
      assert.ok(draws.length > 0, "an image is drawn on page 3");
      const [, x, y, w, h, name] = draws
        .at(-1)
        .map((value, index) => (index > 0 && index < 5 ? Number(value) : value));
      const box = { x: 0.1 * pw, y: ph - 0.75 * ph - 52, w: 170, h: 52 };
      const near = 0.01;
      assert.ok(
        x >= box.x - near && x + w <= box.x + box.w + near,
        `inside horizontally: ${x} ${w}`,
      );
      assert.ok(y >= box.y - near && y + h <= box.y + box.h + near, `inside vertically: ${y} ${h}`);
      assert.ok(Math.abs(w - box.w) < near || Math.abs(h - box.h) < near, "it fills one side");
      const image = pdf.context.lookup(
        page3.node.Resources().lookup(PDFName.of("XObject")).get(PDFName.of(name)),
      );
      assert.ok(image.dict.get(PDFName.of("SMask")), "the image has an alpha channel");
      const ratio =
        image.dict.get(PDFName.of("Width")).asNumber() /
        image.dict.get(PDFName.of("Height")).asNumber();
      assert.ok(Math.abs(w / h - ratio) < 0.02, `proportions kept: ${w / h} vs ${ratio}`);
      wanted = wanted.map((item) => (item.id === "drawn" ? { ...item, status: "signed" } : item));
    });

    test("si se retira el acceso, deja de ver los recuadros y lo dice", async () => {
      const { page } = track(await signIn(browser, SIGNER));
      await page.goto(`${base}/shared/${data.shareId}`);
      await pdfReady(page);
      assertBoxes(await boxes(page), wanted, SIGNER);
      const client = database();
      await client.connect();
      try {
        await client.query(`delete from share_grant where share_id = $1`, [data.shareId]);
      } finally {
        await client.end();
      }
      // Opening the signature list asks the server again.
      await page
        .locator('[data-ui="pdf-signatures"]')
        .getByRole("button", { name: "Firmas" })
        .click();
      await pdfReady(page, "denied");
      await page.getByText("Sin acceso a las firmas de este documento.").first().waitFor();
      assert.equal(await page.locator('[data-ui="pdf-sign"]').count(), 0);
    });
  });
}
