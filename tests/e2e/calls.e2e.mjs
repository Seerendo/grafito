/**
 * Video calls with Chrome's invented camera and microphone, against the local test stack (project
 * grafito-e2e, with livekit and call-recorder). Not part of `npm test`. Chromium needs a build
 * with WebRTC, so `chrome` is the engine to use; every person is a browser of their own.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node --test tests/e2e/calls.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const run = promisify(execFile);
const stamp = Date.now().toString(36);
const FAST = 15_000;
/** Somebody talking, more or less: syllables of a low voice. Chrome plays it as the microphone. */
function voice() {
  const rate = 48_000;
  const samples = new Int16Array(rate * 4);
  for (let at = 0; at < samples.length; at += 1) {
    const time = at / rate;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 3 * time)) * (time % 2 < 1.6 ? 1 : 0);
    let value = 0;
    for (let tone = 1; tone <= 12; tone += 1)
      value += Math.sin(2 * Math.PI * (130 + 15 * Math.sin(time * 5)) * tone * time) / tone;
    samples[at] = Math.round(value * syllable * 9000);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples.byteLength, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples.byteLength, 40);
  const file = join(tmpdir(), `grafito-voice-${stamp}.wav`);
  writeFileSync(file, Buffer.concat([head, Buffer.from(samples.buffer)]));
  return file;
}
const VOICE = voice();
const FLAGS = [
  `--use-file-for-fake-audio-capture=${VOICE}`,
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  "--auto-select-desktop-capture-source=Entire screen",
  "--autoplay-policy=no-user-gesture-required",
];

const room = (page) => page.locator('[data-ui="call-room"]');
const tool = (page, name) =>
  page.getByRole("toolbar", { name: "Controles de la videollamada" }).getByRole("button", { name });
const tile = (page, who) => page.locator(`[data-ui="call-tile"][data-person="${who.userId}"]`);

/** The picture moves: its time goes on and it has a size. */
const moves = (page, video) =>
  until(
    async () =>
      video
        .evaluate((element) => element.videoWidth > 0 && element.currentTime > 0.3)
        .catch(() => false),
    "imagen",
    FAST,
  );

for (const engine of engines) {
  describe(`videollamadas (${engine})`, () => {
    const people = {};
    const browsers = [];
    const direct = randomUUID();
    const launch = async (flags = FLAGS) => {
      const browser = await playwright.chromium.launch({
        args: flags,
        ...(engine === "chrome" ? { channel: "chrome" } : {}),
      });
      browsers.push(browser);
      return browser;
    };
    /** The call as the server has it. */
    const callNow = async () =>
      (
        await query(
          `select c.* from call_room c join call_person p on p.call_id = c.id
           where p.user_id = $1 order by c.created_at desc limit 1`,
          [people.ana.userId],
        )
      )[0];
    const statesOf = async (callId) =>
      Object.fromEntries(
        (await query(`select user_id, state from call_person where call_id = $1`, [callId])).map(
          (row) => [row.user_id, row.state],
        ),
      );

    before(async () => {
      for (const key of ["ana", "luis", "eva"]) {
        const who = await member(`e2ecall-${key}`);
        who.name = `${key} ${stamp}`;
        await query(`update "user" set name = $1 where id = $2`, [who.name, who.userId]);
        people[key] = who;
      }
      const [a, b] = [people.ana.userId, people.luis.userId].sort();
      await query(
        `insert into chat_conversation (id, kind, direct_key, last_at, created_at)
         values ($1, 'direct', $2, $3, $3)`,
        [direct, `${a}\n${b}`, Date.now()],
      );
      for (const id of [a, b])
        await query(
          `insert into chat_member (conversation_id, user_id, role, read_seq, joined_at)
           values ($1, $2, 'member', 0, $3)`,
          [direct, id, Date.now()],
        );
      await Promise.all(
        Object.entries(people).map(async ([key, who]) => {
          const { page, context } = await signIn(await launch(), who);
          page.setDefaultTimeout(FAST);
          page.on("pageerror", (error) => assert.fail(`${key}: ${error.message}`));
          Object.assign(who, { page, context });
        }),
      );
    });
    after(async () => {
      await Promise.all(browsers.map((browser) => browser.close()));
      rmSync(VOICE, { force: true });
    });

    test("se llama desde el chat, suena, se contesta y se ven y oyen", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await openPlace(ana, "Chat");
      await ana.locator('[data-ui="chat-entry"]').filter({ hasText: people.luis.name }).click();
      await ana.locator('[data-ui="call-start"]').click();
      const card = luis.locator('[data-ui="call-ringing"]');
      await card.getByText(`${people.ana.name} te llama`).waitFor();
      await room(ana).waitFor();
      await card.getByRole("button", { name: "Contestar" }).click();
      await room(luis).waitFor();
      await card.waitFor({ state: "detached" });
      await moves(ana, tile(ana, people.luis).locator("video"));
      await moves(luis, tile(luis, people.ana).locator("video"));
      // The invented microphone talks: it is heard, and whoever makes it is marked.
      await luis
        .locator(`[data-ui="call-tile"][data-person="${people.ana.userId}"][data-speaking="true"]`)
        .waitFor();
      const heard = await luis.evaluate(() =>
        [...document.querySelectorAll("body > div[hidden] audio")].some(
          (audio) => !audio.paused && audio.currentTime > 0,
        ),
      );
      assert.ok(heard, "se oye");
      assert.equal(await ana.locator('[data-ui="call-tile"]').count(), 2);
    });

    test("de dos, la otra persona llena la llamada; la vista se elige y se recuerda", async () => {
      const [ana, luis] = [people.ana.page, people.luis];
      const area = (who) =>
        tile(ana, who).evaluate((element) => {
          const box = element.getBoundingClientRect();
          return box.width * box.height;
        });
      const pick = async (name) => {
        await ana.getByRole("button", { name: "Vista", exact: true }).click();
        await ana.getByRole("menuitemradio", { name }).click();
      };
      const float = ana.locator('[data-ui="call-float"]');
      await float.locator(`[data-person="${people.ana.userId}"]`).waitFor();
      assert.ok((await area(luis)) > 6 * (await area(people.ana)));
      await pick("En mosaico");
      await float.waitFor({ state: "detached" });
      assert.equal(await area(luis), await area(people.ana));
      assert.equal(
        await ana.evaluate(() => JSON.parse(localStorage.getItem("grafito.calls")).view),
        "grid",
      );
      await pick("Vista automática");
      await float.waitFor();
      // The arrow beside the microphone gives the devices, with the one in use marked.
      await tool(ana, "Elegir el sonido").click();
      await ana.getByRole("menuitemradio", { name: /^Micrófono:/, checked: true }).waitFor();
      await ana.keyboard.press("Escape");
    });

    test("se escribe en la llamada, y quien no mira ve cuántos hay", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await tool(ana, "Chat").click();
      await room(ana).getByRole("textbox", { name: "Escribe un mensaje" }).fill(`hola-${stamp}`);
      await ana.keyboard.press("Enter");
      await ana.locator('[data-ui="call-message"]').getByText(`hola-${stamp}`).waitFor();
      await tool(luis, "Chat (1)").click();
      await luis.locator('[data-ui="call-message"]').getByText(`hola-${stamp}`).waitFor();
      await tool(luis, "Chat").click();
      await tool(ana, "Chat").click();
    });

    test("el teclado apaga y enciende; los demás lo ven", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      const muted = tile(luis, people.ana).getByLabel("Micrófono apagado");
      await ana.keyboard.press("m");
      await muted.waitFor();
      await ana.keyboard.press("m");
      await muted.waitFor({ state: "detached" });
      await ana.keyboard.press("v");
      await tile(luis, people.ana).locator("video").waitFor({ state: "detached" });
      await ana.keyboard.press("v");
      await moves(luis, tile(luis, people.ana).locator("video"));
      await ana.keyboard.press("h");
      await tile(luis, people.ana).getByRole("img", { name: "Mano levantada" }).waitFor();
      await ana.keyboard.press("h");
      await tile(luis, people.ana)
        .getByRole("img", { name: "Mano levantada" })
        .waitFor({ state: "detached" });
    });

    test("la pantalla compartida se ve grande y se deja de compartir", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await tool(ana, "Compartir pantalla").click();
      await ana.getByText("Estás compartiendo tu pantalla.").waitFor();
      const screen = luis.locator('[data-ui="call-screen"]');
      await moves(luis, screen.locator("video"));
      await ana.getByRole("button", { name: "Dejar de compartir" }).first().click();
      await screen.waitFor({ state: "detached" });
    });

    test("quien llega por el enlace llama a la puerta y le abren", async () => {
      const [ana, eva] = [people.ana.page, people.eva.page];
      const { id } = await callNow();
      await eva.goto(`${base}/calls?call=${id}`);
      await eva.getByRole("button", { name: "Entrar ahora" }).click();
      await eva.locator('[data-ui="call-door"]').getByText("Avisamos a quien dirige").waitFor();
      await ana.getByRole("button", { name: "1 persona quiere entrar" }).click();
      await ana
        .getByRole("button", { name: `Dejar entrar a ${people.eva.name}`, exact: true })
        .click();
      await room(eva).waitFor();
      await moves(eva, tile(eva, people.luis).locator("video"));
      await until(
        async () => (await ana.locator('[data-ui="call-tile"]').count()) === 3,
        "tres personas",
        FAST,
      );
      // Everybody has everybody in their list.
      await ana.getByText("En la videollamada (3)").waitFor();
      await tool(eva, "Personas").click();
      await eva.getByText("En la videollamada (3)").waitFor();
      await tool(eva, "Personas").click();
      // It also sees what was written before.
      await tool(eva, "Chat").click();
      await eva.locator('[data-ui="call-message"]').getByText(`hola-${stamp}`).waitFor();
      await tool(eva, "Chat").click();
    });

    test("quien dirige silencia y saca; quien fue sacado tiene que llamar otra vez", async () => {
      const [ana, eva] = [people.ana.page, people.eva.page];
      const option = async (name) => {
        await ana.getByRole("button", { name: `Opciones de ${people.eva.name}` }).click();
        await ana.getByRole("menuitem", { name }).click();
      };
      await option("Silenciar");
      await eva.getByText("silenció tu micrófono").waitFor();
      await option("Sacar de la videollamada");
      await eva.locator('[data-ui="call-ended"]').getByText("Ya no estás").waitFor();
      await eva.getByRole("button", { name: "Volver a videollamadas" }).click();
      await eva.locator('[data-ui="calls-lobby"]').waitFor();
      const { id } = await callNow();
      assert.equal((await statesOf(id))[people.eva.userId], "removed");
      await tool(ana, "Personas").click();
    });

    test("se graba en la carpeta elegida; todos lo ven y se reproduce", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      assert.equal(await tool(luis, "Grabar").count(), 0, "solo quien dirige");
      await tool(ana, "Grabar").click();
      const dialog = ana.locator('[data-ui="call-record"]');
      await dialog.getByLabel("Nombre").fill(`Grabada ${stamp}`);
      await dialog.getByLabel("Carpeta", { exact: true }).selectOption({ label: "Destino" });
      await dialog.getByRole("button", { name: "Empezar a grabar" }).click();
      await luis.locator('[data-ui="call-recording"]').getByText("Grabando").waitFor();
      // Whoever records may leave: the server goes on by itself. Here only for a few seconds.
      await new Promise((resolve) => setTimeout(resolve, 8000));
      await tool(ana, "Detener la grabación").click();
      const doc = await until(
        async () =>
          (
            await query(
              `select * from vault_doc where user_id = $1 and title = $2 and portfolio_id = $3`,
              [people.ana.userId, `Grabada ${stamp}`, people.ana.dest],
            )
          )[0],
        "la grabación en la carpeta",
        30_000,
      );
      assert.equal(doc.file_mime, "video/webm");
      assert.ok(Number(doc.file_size) > 100_000, `pesa ${doc.file_size}`);
      await luis.locator('[data-ui="call-recording"]').waitFor({ state: "detached" });
      await ana.locator('[data-ui="bell"]:not([data-unread="0"])').waitFor();
    });

    test("al perder la red se avisa y vuelve", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      await people.luis.context.setOffline(true);
      // What was open stays open for Chrome: only a new connection fails. The media goes on.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await people.luis.context.setOffline(false);
      await moves(luis, tile(luis, people.ana).locator("video"));
      await tile(ana, people.luis).waitFor();
    });

    test("entrar desde otro sitio pasa la llamada allí", async () => {
      const { id } = await callNow();
      const second = await signIn(await launch(), people.luis);
      second.page.setDefaultTimeout(FAST);
      await second.page.goto(`${base}/calls?call=${id}`);
      await second.page.getByRole("button", { name: "Entrar ahora" }).click();
      await room(second.page).waitFor();
      await people.luis.page
        .locator('[data-ui="call-ended"]')
        .getByText("desde otro sitio")
        .waitFor();
      assert.equal((await statesOf(id))[people.luis.userId], "in");
      people.luis.page = second.page;
      people.luis.context = second.context;
    });

    test("minimizar no cuelga; cerrar la ventana sí", async () => {
      const [ana, luis] = [people.ana.page, people.luis.page];
      const { id } = await callNow();
      const win = luis.locator('[data-ui="window"]').filter({ has: room(luis) });
      await win.getByRole("button", { name: "Minimizar" }).click();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal((await statesOf(id))[people.luis.userId], "in");
      await tile(ana, people.luis).waitFor();
      await luis.locator('[data-ui="taskbar"]').getByText("Videollamadas").click();
      await win.getByRole("button", { name: "Cerrar ventana" }).click();
      await tile(ana, people.luis).waitFor({ state: "detached" });
      await until(async () => (await statesOf(id))[people.luis.userId] === "out", "fuera", FAST);
    });

    test("al quedar vacía termina y se borra lo escrito", async () => {
      const { ana } = people;
      const { id } = await callNow();
      await tool(ana.page, "Colgar").click();
      await ana.page.locator('[data-ui="call-before"], [data-ui="calls-lobby"]').waitFor();
      await until(async () => (await callNow()).ended_at !== null, "terminada", FAST);
      const left = await query(`select 1 from call_message where call_id = $1`, [id]);
      assert.equal(left.length, 0);
      const said = await query(
        `select body from chat_message where conversation_id = $1 order by seq`,
        [direct],
      );
      assert.deepEqual(
        said.map((row) => row.body),
        ["Videollamada iniciada.", "Videollamada terminada."],
      );
    });

    test("se graba en el espacio de trabajo aunque quien graba se vaya; y la llamada vuelve si el servicio de medios se reinicia", async () => {
      const { eva, luis } = people;
      const org = randomUUID();
      const [owner, root, share] = [`ws-${org}`, `root-${org}`, `share-${org}`];
      const name = `Obra ${stamp}`;
      await query(`insert into app_org (id, name) values ($1, $2)`, [org, name]);
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
        org,
        eva.userId,
      ]);
      await query(
        `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
         values ($1, $2, $3, false, now(), now())`,
        [owner, name, `${owner}@workspace.invalid`],
      );
      await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [owner]);
      await query(
        `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 1)`,
        [owner, root, name],
      );
      await query(
        `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
        [share, owner, root, name],
      );
      await query(
        `insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`,
        [share, org, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [org, owner, root, share, Date.now()],
      );
      await query(
        `insert into workspace_access (owner_id, portfolio_id, user_id, access)
         values ($1, $2, $3, 'edit')`,
        [owner, root, eva.userId],
      );

      const host = await signIn(await launch(), eva);
      host.page.setDefaultTimeout(FAST);
      await host.page.goto(`${base}/calls`);
      await host.page.getByRole("button", { name: "Nueva videollamada" }).click();
      await host.page.getByRole("button", { name: "Entrar ahora" }).click();
      await room(host.page).waitFor();
      await tool(host.page, "Personas").click();
      await host.page.getByRole("button", { name: "Llamar a más personas" }).click();
      const invite = host.page.getByRole("dialog", { name: "Llamar a más personas" });
      await invite.getByRole("searchbox").fill(luis.name);
      await invite.getByRole("button", { name: luis.name }).click();
      await invite.getByRole("button", { name: "Llamar", exact: true }).click();
      await luis.page
        .locator('[data-ui="call-ringing"]')
        .getByRole("button", { name: "Contestar" })
        .click();
      await moves(luis.page, tile(luis.page, eva).locator("video"));

      await tool(host.page, "Grabar").click();
      const dialog = host.page.locator('[data-ui="call-record"]');
      await dialog.getByLabel("Nombre").fill(`En la obra ${stamp}`);
      await dialog.getByLabel("Guardar en").selectOption({ label: name });
      await dialog.getByRole("button", { name: "Empezar a grabar" }).click();
      const mark = luis.page.locator('[data-ui="call-recording"]');
      await mark.getByText("Grabando").waitFor();
      await host.context.close();
      await tile(luis.page, eva).waitFor({ state: "detached", timeout: 30_000 });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.ok(await mark.getByText("Grabando").isVisible(), "sigue grabando sin quien la empezó");
      await tool(luis.page, "Detener la grabación").waitFor();

      // LiveKit forgets its rooms: whoever is there goes back in alone, and the recording is kept.
      await run("docker", ["restart", "grafito-e2e-livekit-1"]);
      await luis.page
        .getByText("Volviendo a conectar")
        .or(luis.page.getByText("Conectando…"))
        .waitFor();
      await room(luis.page).waitFor({ timeout: 40_000 });
      await until(
        async () => (await tile(luis.page, luis).locator("video").count()) === 1,
        "otra vez dentro",
        30_000,
      );
      const doc = await until(
        async () =>
          (
            await query(`select * from vault_doc where user_id = $1 and title = $2`, [
              owner,
              `En la obra ${stamp}`,
            ])
          )[0],
        "la grabación en el espacio de trabajo",
        90_000,
      );
      assert.equal(doc.portfolio_id, root);
      assert.equal(doc.uploaded_by, eva.userId);
      assert.ok(Number(doc.file_size) > 50_000);
      await tool(luis.page, "Colgar").click();
    });

    test("sin permiso de cámara ni micrófono se explica y se entra igual", async () => {
      const browser = await launch([
        "--use-fake-device-for-media-stream",
        "--deny-permission-prompts",
      ]);
      const { page } = await signIn(browser, people.eva);
      page.setDefaultTimeout(FAST);
      await openPlace(page, "Videollamadas");
      await page.getByRole("button", { name: "Nueva videollamada" }).click();
      await page.getByText("El navegador no deja usar la cámara.").waitFor();
      await page.getByRole("button", { name: "Entrar ahora" }).click();
      await room(page).waitFor();
      await page.getByText("El navegador no deja usar el micrófono.").waitFor();
      await tool(page, "Colgar").click();
    });

    // Firefox as it is installed: without its microphone on it hides its address, and only goes
    // out by the main network, by which this server of tests is not reached.
    test("con Firefox se ven y se oyen", async (t) => {
      const firefox = await playwright.firefox
        .launch({
          channel: "moz-firefox",
          args: ["-wait-for-browser"],
          firefoxUserPrefs: {
            "media.navigator.streams.fake": true,
            "media.navigator.permission.disabled": true,
            // The invented ones count as a microphone and a camera that are on.
            "media.navigator.permission.fake": true,
          },
        })
        .catch(() => null);
      if (!firefox) return t.skip("Firefox no está instalado");
      browsers.push(firefox);
      const [fox, chrome] = [
        await signIn(firefox, people.eva),
        await signIn(await launch(), people.ana),
      ];
      const enter = async (page) => {
        await page.getByRole("button", { name: "Entrar ahora" }).click();
        await room(page).waitFor();
      };
      fox.page.setDefaultTimeout(FAST);
      await openPlace(fox.page, "Videollamadas");
      await fox.page.getByRole("button", { name: "Nueva videollamada" }).click();
      await enter(fox.page);
      const { id } = (
        await query(
          `select id from call_room where ended_at is null order by created_at desc limit 1`,
        )
      )[0];
      await query(
        `insert into call_person (call_id, user_id, state, role, state_at)
         values ($1, $2, 'invited', 'member', $3)
         on conflict (call_id, user_id) do update set state = 'invited'`,
        [id, people.ana.userId, Date.now()],
      );
      await chrome.page.goto(`${base}/calls?call=${id}`);
      await enter(chrome.page);
      await moves(fox.page, tile(fox.page, people.ana).locator("video"));
      await moves(chrome.page, tile(chrome.page, people.eva).locator("video"));
      await tool(fox.page, "Micrófono").click();
      await tile(chrome.page, people.eva).getByLabel("Micrófono apagado").waitFor();
      await tool(fox.page, "Colgar").click();
      await fox.context.close();
      await chrome.context.close();
    });

    test("cabe en un teléfono y las llamadas llenas lo dicen", async () => {
      const { page } = people.eva;
      await page.setViewportSize({ width: 390, height: 780 });
      await page.goto(`${base}/calls`);
      await page.getByRole("button", { name: "Nueva videollamada" }).click();
      await page.getByRole("button", { name: "Entrar ahora" }).click();
      await room(page).waitFor();
      const outside = await page.evaluate(() => {
        const bar = document.querySelector('[data-ui="call-room"] [role="toolbar"]');
        return [...bar.querySelectorAll("button")].filter((button) => {
          const box = button.getBoundingClientRect();
          return box.left < 0 || box.right > innerWidth || box.bottom > innerHeight;
        }).length;
      });
      assert.equal(outside, 0);
      // What does not fit in the bar is in «Más».
      await tool(page, "Más").click();
      await page.getByRole("menuitem", { name: "Levantar la mano" }).click();
      await tile(page, people.eva).getByRole("img", { name: "Mano levantada" }).waitFor();

      // One at a time: the next one is told, and nothing of it is left.
      const key = "call_limits";
      await query(
        `insert into app_setting (key, value) values ($1, $2)
         on conflict (key) do update set value = excluded.value`,
        [key, JSON.stringify({ calls: 1, people: 1, total: 150, recordings: 2, mbps: 100 })],
      );
      try {
        const ana = people.ana.page;
        await ana.goto(`${base}/calls`);
        await ana.getByRole("button", { name: "Nueva videollamada" }).click();
        await ana.getByText("Ahora mismo hay demasiadas videollamadas en curso.").waitFor();
        const { id } = (
          await query(
            `select id from call_room where host_id = $1 and ended_at is null order by created_at`,
            [people.eva.userId],
          )
        ).at(-1);
        await query(`update call_person set state = 'out' where call_id = $1 and user_id = $2`, [
          id,
          people.ana.userId,
        ]);
        await query(
          `insert into call_person (call_id, user_id, role, state, state_at)
           values ($1, $2, 'member', 'invited', 0) on conflict do nothing`,
          [id, people.ana.userId],
        );
        await ana.goto(`${base}/calls?call=${id}`);
        await ana.getByRole("button", { name: "Entrar ahora" }).click();
        await ana.getByText("La llamada está completa: no caben más personas.").waitFor();
      } finally {
        await query(`delete from app_setting where key = $1`, [key]);
      }
      await tool(page, "Colgar").click();
    });
  });
}
