/**
 * The calendar in a real browser against the local test stack (project grafito-e2e): events and
 * reminders, repetitions, dragging, the calendar of an organization and who may schedule in it,
 * sharing, alerts, .ics files, and how it looks on every theme and on a phone. Not part of
 * `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 \
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome \
 *   node --test tests/e2e/calendar.e2e.mjs
 *
 * Each run creates fresh "e2ecal" members and two organizations, and removes the organizations.
 * E2E_SHOTS: a folder for screenshots.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
const pad = (value) => String(value).padStart(2, "0");
const keyOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const plus = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

for (const engine of engines) {
  describe(`calendario (${engine})`, () => {
    const org = { id: `e2ecal-${stamp}`, name: `Taller ${stamp}` };
    const other = { id: `e2ecal2-${stamp}`, name: `Vecinos ${stamp}` };
    // A Wednesday far from any daylight saving change, so every run is the same week.
    const day = "2027-01-13";
    let browser;
    let ana; // administers the organization
    let luis; // in it
    let leo; // in the other one
    const errors = [];

    const shot = async (page, name) =>
      process.env.E2E_SHOTS
        ? page.screenshot({ path: `${process.env.E2E_SHOTS}/cal-${name}.png` })
        : null;
    const open = async (page, search = `view=week&date=${day}`) => {
      await page.goto(`${base}/calendar?${search}`);
      await page.locator('[data-ui="calendar"]').waitFor();
      await page.locator('[data-ui="calendar-list"] [data-calendar]').first().waitFor();
    };
    const event = (page, title) => page.locator(`[data-ui="calendar"] [data-event="${title}"]`);
    const card = (page) => page.locator('[data-ui="calendar-event"]');
    const form = (page) => page.locator('[data-ui="calendar-form"]');
    const closed = (page) => form(page).waitFor({ state: "detached" });
    const add = async (page, kind = "Evento") => {
      await page.getByRole("button", { name: "Nuevo", exact: true }).first().click();
      await page.getByRole("menuitem", { name: kind }).click();
      await form(page).waitFor();
    };
    /** Write an event through the form. */
    const write = async (page, title, fields = {}) => {
      await add(page, fields.kind);
      const f = form(page);
      await f.getByLabel("Asunto").fill(title);
      if (fields.allDay) await f.getByLabel("Todo el día").check();
      if (fields.date)
        await f.getByLabel(fields.kind === "Recordatorio" ? "Fecha" : "Empieza").fill(fields.date);
      if (fields.from) await f.getByLabel("Hora de inicio").fill(fields.from);
      if (fields.to) await f.getByLabel("Hora de fin").fill(fields.to);
      if (fields.last) await f.getByLabel("Termina").fill(fields.last);
      if (fields.repeat) await f.getByLabel("Repetir").selectOption({ label: fields.repeat });
      if (fields.alert) await f.getByLabel("Aviso", { exact: true }).selectOption(fields.alert);
      if (fields.place) await f.getByLabel("Lugar").fill(fields.place);
      if (fields.text) await f.getByLabel("Descripción").fill(fields.text);
      if (fields.calendar)
        await f.getByLabel("Calendario").selectOption({ label: fields.calendar });
      await f.getByRole("button", { name: "Guardar" }).click();
      await closed(page);
    };
    const rows = (title) =>
      query(`select * from calendar_event where title = $1 order by created_at`, [title]);
    const organization = async ({ id, name }, people) => {
      await query(`insert into app_org (id, name) values ($1, $2)`, [id, name]);
      const owner = `ws-${randomUUID()}`;
      const share = randomUUID();
      const root = `${id}-raiz`;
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
        [share, id, Date.now()],
      );
      await query(
        `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
         values ($1, $2, $3, $4, null, $5)`,
        [id, owner, root, share, Date.now()],
      );
      for (const who of people)
        await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
          id,
          who.userId,
        ]);
      return share;
    };

    before(async () => {
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
      [ana, luis, leo] = [
        await member("e2ecal-ana"),
        await member("e2ecal-luis"),
        await member("e2ecal-leo"),
      ];
      const share = await organization(org, [ana, luis]);
      await organization(other, [leo]);
      await query(
        `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'admin', $3)`,
        [share, ana.userId, Date.now()],
      );
      for (const who of [ana, luis, leo]) {
        who.login = who.email.split("@")[0];
        Object.assign(who, await signIn(browser, who));
        await who.page.setViewportSize({ width: 1440, height: 900 });
        who.page.on("pageerror", (error) => errors.push(`${who.login}: ${error.message}`));
        who.page.on("console", (line) => {
          if (line.type() === "error" && !/Failed to load resource/.test(line.text()))
            errors.push(`${who.login}: ${line.text()}`);
        });
      }
    });
    after(async () => {
      for (const { id } of [org, other])
        await query(`delete from app_org where id = $1`, [id]).catch(() => undefined);
      await browser?.close();
    });

    test("it is on the desktop, opens in its window and starts with a calendar of one's own", async () => {
      const { page } = ana;
      await page.locator('[data-desktop-icon="place:calendar"]').waitFor();
      const win = await openPlace(page, "Calendario");
      await win.locator('[data-ui="calendar"]').waitFor();
      await win.locator('[data-calendar="Personal"]').waitFor();
      await win.locator(`[data-calendar="${org.name}"]`).waitFor();
      assert.equal(await win.locator(`[data-calendar="${other.name}"]`).count(), 0);
      // The week, with the hour it is.
      await win.locator('[data-mode="week"]').waitFor();
      await win.locator("[data-now]").first().waitFor();
    });

    test("the side agenda creates a timed reminder and marks it done", async () => {
      const { page } = ana;
      await page.goto(`${base}/`);
      const toggle = page.locator('[data-ui="agenda-toggle"]');
      await toggle.click();
      const panel = page.locator('[data-ui="agenda-dock"]');
      await panel.getByRole("button", { name: "Nuevo recordatorio" }).click();
      const title = `Agenda ${stamp}`;
      await form(page).getByLabel("Asunto").fill(title);
      await form(page).getByLabel("Hora de inicio").fill("17:30");
      await form(page).getByLabel("Aviso", { exact: true }).selectOption("15");
      await form(page).getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      await panel.getByLabel("Solo recordatorios pendientes").check();
      const item = panel.locator(`[data-event="${title}"]`);
      await item.click();
      await card(page).getByRole("button", { name: "Marcar como hecho" }).click();
      await item.waitFor({ state: "detached" });
      await until(async () => (await rows(title))[0]?.done_at, "done in the calendar");
      await panel.getByLabel("Solo recordatorios pendientes").uncheck();
      await item.getByLabel("Hecho").waitFor();
      await panel.getByRole("button", { name: "Abrir calendario completo" }).click();
      await panel.waitFor({ state: "detached" });
      await page.locator('[data-ui="calendar"] [data-mode="day"]').waitFor();
    });

    test("an event needs only its subject", async () => {
      const { page } = ana;
      await open(page);
      await add(page);
      await form(page).getByRole("button", { name: "Guardar" }).click();
      // The browser asks for it.
      assert.equal(
        await form(page)
          .getByLabel("Asunto")
          .evaluate((input) => input.validity.valueMissing),
        true,
      );
      await form(page).getByLabel("Asunto").fill(`Solo asunto ${stamp}`);
      await form(page).getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      await event(page, `Solo asunto ${stamp}`).waitFor();
      const [row] = await rows(`Solo asunto ${stamp}`);
      assert.equal(row.description, "");
      assert.equal(row.location, "");
      assert.equal(row.rule, null);
    });

    test("an event with everything, shown, changed and deleted", async () => {
      const { page } = ana;
      const title = `Revisión anual ${stamp}`;
      await write(page, title, {
        date: "2027-01-14",
        from: "11:30",
        to: "13:00",
        place: "Sala 3",
        text: "Traer los números.\nY café.",
        alert: "30",
      });
      await event(page, title).click();
      const text = await card(page).innerText();
      for (const part of [
        title,
        "14 de enero de 2027",
        "11:30",
        "13:00",
        "Sala 3",
        "Traer los números.",
        "30 minutos antes",
        "Personal",
      ])
        assert.ok(text.includes(part), `${part} in ${text}`);
      await shot(page, "ficha");
      await card(page).getByRole("button", { name: "Editar" }).click();
      await form(page).getByLabel("Hora de inicio").fill("15:00");
      // The end went along: it lasts the same.
      assert.equal(await form(page).getByLabel("Hora de fin").inputValue(), "16:30");
      await shot(page, "formulario");
      await form(page).getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      const [row] = await rows(title);
      assert.equal(Number(row.end_at) - Number(row.start_at), 90 * 60_000);
      await event(page, title).click();
      await card(page).getByRole("button", { name: "Borrar" }).click();
      await page
        .locator('[data-ui="calendar-delete"]')
        .getByRole("button", { name: "Borrar" })
        .click();
      await event(page, title).waitFor({ state: "detached" });
      assert.equal((await rows(title)).length, 0);
    });

    test("dragging over the hours makes one; dragging it moves it and its edge stretches it", async () => {
      const { page } = ana;
      const title = `A mano ${stamp}`;
      const column = page.locator(`[data-day="${day}"]`).first();
      // Eight in the morning into view.
      await page.locator('[data-mode="week"]').evaluate((view) => {
        for (const node of [view, ...view.querySelectorAll("*")])
          if (node.scrollHeight > node.clientHeight + 200) node.scrollTop = 8 * 52;
      });
      const box = await column.boundingBox();
      const perHour = box.height / 24;
      const at = (hour) => box.y + hour * perHour;
      const x = box.x + box.width / 2;
      await page.mouse.move(x, at(12) + 2);
      await page.mouse.down();
      await page.mouse.move(x, at(13), { steps: 5 });
      await page.mouse.move(x, at(14) - 2, { steps: 5 });
      await page.mouse.up();
      await form(page).waitFor();
      assert.equal(await form(page).getByLabel("Hora de inicio").inputValue(), "12:00");
      assert.equal(await form(page).getByLabel("Hora de fin").inputValue(), "14:00");
      await form(page).getByLabel("Asunto").fill(title);
      await form(page).getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      const piece = event(page, title);
      await piece.waitFor();
      const start = Number((await rows(title))[0].start_at);
      // One day later and one hour earlier.
      const from = await piece.boundingBox();
      const next = await page
        .locator(`[data-day="${keyOf(plus(new Date(2027, 0, 13), 1))}"]`)
        .first()
        .boundingBox();
      await page.mouse.move(from.x + 20, from.y + 20);
      await page.mouse.down();
      await page.mouse.move(next.x + 20, from.y + 20 - perHour, { steps: 8 });
      await page.locator("[data-ghost]").waitFor();
      await page.mouse.up();
      await until(
        async () => Number((await rows(title))[0].start_at) === start + 23 * 3_600_000,
        "moved",
        15_000,
      );
      // Its lower edge, half an hour more.
      const now = await piece.boundingBox();
      const edge = await piece.locator("[data-stretch]").boundingBox();
      await page.mouse.move(now.x + 20, edge.y + edge.height / 2);
      await page.mouse.down();
      await page.mouse.move(now.x + 20, edge.y + edge.height / 2 + perHour / 2, { steps: 6 });
      await page.mouse.up();
      await until(
        async () => {
          const [row] = await rows(title);
          return Number(row.end_at) - Number(row.start_at) === 150 * 60_000;
        },
        "stretched",
        15_000,
      );
      // A plain press neither moves it nor opens the form.
      await piece.click();
      await card(page).waitFor();
      await page.keyboard.press("Escape");
      await card(page).waitFor({ state: "detached" });
    });

    test("a right click on an hour, a day or an event says what can be done there", async () => {
      const { page } = ana;
      const item = (name) => page.getByRole("menuitem", { name, exact: true });
      const gone = () => page.getByRole("menu").waitFor({ state: "detached" });
      await open(page);
      // Scrolling closes a menu: it has to be over before one is opened.
      await page.locator('[data-mode="week"]').evaluate(
        (view) =>
          new Promise((done) => {
            view.addEventListener("scroll", () => requestAnimationFrame(done), { once: true });
            view.scrollTop = 7.5 * 52;
          }),
      );
      const target = "2027-01-15";
      const column = page.locator(`[data-day="${target}"]`).first();
      const box = await column.boundingBox();
      const press = (hour) =>
        page.mouse.click(box.x + box.width / 2, box.y + (hour * box.height) / 24, {
          button: "right",
        });
      // At half past ten and a bit: from half past ten.
      await press(10.7);
      await item("Nuevo evento, 10:30").waitFor();
      await shot(page, "menu-hora");
      await item("Nuevo evento, 10:30").click();
      const f = form(page);
      assert.equal(await f.getByLabel("Empieza").inputValue(), target);
      assert.equal(await f.getByLabel("Hora de inicio").inputValue(), "10:30");
      assert.equal(await f.getByLabel("Hora de fin").inputValue(), "11:30");
      const title = `Clic derecho ${stamp}`;
      await f.getByLabel("Asunto").fill(title);
      await f.getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      // A reminder at another hour.
      await press(15.1);
      await item("Nuevo recordatorio, 15:00").click();
      assert.equal(await f.getByLabel("Fecha").inputValue(), target);
      assert.equal(await f.getByLabel("Hora de inicio").inputValue(), "15:00");
      await page.keyboard.press("Escape");
      await closed(page);
      // The strip of what lasts all day.
      await page.locator(`[data-all-day="${target}"]`).click({ button: "right" });
      await item("Nuevo evento").click();
      assert.equal(await f.getByLabel("Todo el día").isChecked(), true);
      await page.keyboard.press("Escape");
      await closed(page);
      // The event itself: its own menu, not the hour's.
      await event(page, title).click({ button: "right" });
      assert.deepEqual(await page.getByRole("menuitem").allInnerTexts(), [
        "Abrir",
        "Editar",
        "Borrar",
      ]);
      await item("Editar").click();
      assert.equal(await f.getByLabel("Asunto").inputValue(), title);
      await page.keyboard.press("Escape");
      await closed(page);
      // A day of the month: at nine, and its hours.
      await page.keyboard.press("3");
      await page.locator('[data-mode="month"]').waitFor();
      const cell = page.locator('[data-mode="month"] [data-day="2027-01-20"]');
      await cell.click({ button: "right" });
      await item("Nuevo evento").click();
      assert.equal(await f.getByLabel("Empieza").inputValue(), "2027-01-20");
      assert.equal(await f.getByLabel("Hora de inicio").inputValue(), "09:00");
      await page.keyboard.press("Escape");
      await closed(page);
      await event(page, title).click({ button: "right" });
      await item("Borrar").click();
      await page
        .locator('[data-ui="calendar-delete"]')
        .getByRole("button", { name: "Borrar" })
        .click();
      await event(page, title).waitFor({ state: "detached" });
      await cell.click({ button: "right" });
      await item("Ver el día").click();
      await page.locator('[data-mode="day"] [data-day="2027-01-20"]').waitFor();
      await gone();
    });

    test("a year, a month or a day are chosen from the date", async () => {
      const { page } = ana;
      const title = page.locator('[data-ui="calendar-title"]');
      const jump = page.locator('[data-ui="calendar-jump"]');
      const to = async (year, month, day) => {
        await title.getByRole("button").click();
        await jump.getByLabel("Año", { exact: true }).fill(year);
        await jump.getByLabel("Mes", { exact: true }).selectOption({ label: month });
        if (day) await jump.getByLabel("Día", { exact: true }).selectOption({ label: day });
        if (day === "29") await shot(page, "ir-a-fecha");
        await jump.getByRole("button", { name: "Ver" }).click();
        await jump.waitFor({ state: "detached" });
      };
      await open(page);
      await to("2028", "febrero", "29");
      await page.locator('[data-mode="day"] [data-day="2028-02-29"]').waitFor();
      await to("2026", "agosto", "Todo el mes");
      await page.locator('[data-mode="month"] [data-day="2026-08-31"]').waitFor();
      assert.match(await title.innerText(), /agosto de 2026/i);
      // The whole year, in a list: what is in January and in November.
      const late = `Noviembre ${stamp}`;
      await write(page, late, { date: "2027-11-30", from: "10:00", to: "11:00" });
      await to("2027", "Todo el año");
      assert.equal(await title.innerText(), "2027");
      await event(page, late).waitFor();
      await event(page, `A mano ${stamp}`).first().waitFor();
      await shot(page, "anio");
      await page.keyboard.press("ArrowRight");
      assert.equal(await title.innerText(), "2028");
      await event(page, late).waitFor({ state: "detached" });
      await page.keyboard.press("ArrowLeft");
      await event(page, late).waitFor();
      // The address keeps it.
      await page.reload();
      await event(page, late).waitFor();
      assert.equal(await title.innerText(), "2027");
    });

    test("one that repeats: only a day, that and the next ones, or all", async () => {
      const { page } = ana;
      const title = `Reunión de equipo ${stamp}`;
      await open(page);
      await write(page, title, {
        date: "2027-01-11",
        from: "09:00",
        to: "09:30",
        repeat: "De lunes a viernes",
      });
      await until(async () => (await event(page, title).count()) === 5, "five days", 15_000);
      // Only Wednesday, later.
      await event(page, title).nth(2).click();
      await card(page).getByText("De lunes a viernes").waitFor();
      await card(page).getByRole("button", { name: "Editar" }).click();
      await form(page).getByLabel("Asunto").fill(`${title} (hoy no)`);
      await form(page).getByRole("button", { name: "Guardar" }).click();
      const scope = page.locator('[data-ui="calendar-scope"]');
      await shot(page, "repeticion");
      await scope.getByRole("button", { name: "Guardar" }).click();
      await event(page, `${title} (hoy no)`).waitFor();
      assert.equal(await event(page, title).count(), 4);
      // From Thursday on, gone.
      await event(page, title).nth(2).click();
      await card(page).getByRole("button", { name: "Borrar" }).click();
      await scope.getByLabel("Este y los siguientes").check();
      await scope.getByRole("button", { name: "Borrar" }).click();
      await until(async () => (await event(page, title).count()) === 2, "two left", 15_000);
      await page.getByRole("button", { name: "Siguiente", exact: true }).click();
      await page.waitForTimeout(800);
      assert.equal(await event(page, title).count(), 0);
      await page.getByRole("button", { name: "Anterior", exact: true }).click();
      // And all of it.
      await event(page, title).first().click();
      await card(page).getByRole("button", { name: "Borrar" }).click();
      await scope.getByLabel("Todos").check();
      await scope.getByRole("button", { name: "Borrar" }).click();
      await event(page, title).first().waitFor({ state: "detached" });
      assert.equal((await rows(title)).length, 0);
    });

    test("a repetition written by hand: every two weeks, on two days, six times", async () => {
      const { page } = ana;
      const title = `Quincenal ${stamp}`;
      await add(page);
      const f = form(page);
      await f.getByLabel("Asunto").fill(title);
      await f.getByLabel("Empieza").fill("2027-01-12");
      await f.getByLabel("Repetir").selectOption("custom");
      const rule = page.locator('[data-ui="calendar-custom-rule"]');
      await rule.getByLabel("Cada cuánto").fill("2");
      await rule.getByRole("button", { name: "jueves" }).click();
      await rule.getByLabel("Hasta cuándo").selectOption("count");
      await rule.getByLabel("Veces").fill("6");
      await shot(page, "personalizar");
      await f.getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      await open(page, `view=month&date=2027-01-01`);
      await until(async () => (await event(page, title).count()) === 4, "January", 15_000);
      await page.getByRole("button", { name: "Siguiente", exact: true }).click();
      await until(async () => (await event(page, title).count()) === 2, "February", 15_000);
    });

    test("a reminder is ticked, and an all-day event covers its days", async () => {
      const { page } = ana;
      await open(page);
      await write(page, `Llamar ${stamp}`, { kind: "Recordatorio", date: day, from: "17:00" });
      await event(page, `Llamar ${stamp}`).click();
      await card(page).getByRole("button", { name: "Marcar como hecho" }).click();
      await event(page, `Llamar ${stamp}`).getByLabel("Hecho").waitFor();
      assert.ok((await rows(`Llamar ${stamp}`))[0].done_at);
      await write(page, `Feria ${stamp}`, {
        allDay: true,
        date: "2027-01-12",
        last: "2027-01-14",
      });
      await event(page, `Feria ${stamp}`).waitFor();
      const [row] = await rows(`Feria ${stamp}`);
      assert.equal(row.all_day, true);
      const bar = await event(page, `Feria ${stamp}`).boundingBox();
      const column = await page.locator(`[data-day="${day}"]`).first().boundingBox();
      assert.ok(
        bar.width > column.width * 2.7 && bar.width < column.width * 3.1,
        "three days wide",
      );
    });

    test("four views, the small month, the search and the keyboard", async () => {
      const { page } = ana;
      await open(page);
      for (const [key, mode] of [
        ["1", "day"],
        ["3", "month"],
        ["4", "list"],
        ["2", "week"],
      ]) {
        await page.keyboard.press(key);
        await page.locator(`[data-ui="calendar"] [data-mode="${mode}"]`).waitFor();
        await event(page, `Llamar ${stamp}`).first().waitFor();
        await shot(page, `vista-${mode}`);
      }
      const title = page.locator('[data-ui="calendar-title"]');
      const before = await title.innerText();
      await page.keyboard.press("ArrowRight");
      assert.notEqual(await title.innerText(), before);
      await page.keyboard.press("ArrowLeft");
      assert.equal(await title.innerText(), before);
      await page.locator('[data-ui="calendar-mini"] [data-pick="2027-01-20"]').click();
      await page.locator('[data-ui="calendar"] [data-day="2027-01-20"]').first().waitFor();
      await page.keyboard.press("/");
      const search = page.locator('[data-ui="calendar-search"]');
      await search.getByLabel("Buscar eventos").fill(`llamar ${stamp}`);
      await search.locator(`[data-found="Llamar ${stamp}"]`).click();
      await event(page, `Llamar ${stamp}`).waitFor();
      // Writing never moves the calendar.
      await add(page);
      await form(page).getByLabel("Asunto").pressSequentially("1234nh");
      assert.equal(await form(page).getByLabel("Asunto").inputValue(), "1234nh");
      await page.keyboard.press("Escape");
      await closed(page);
      // The address keeps the place across a reload.
      await page.reload();
      await event(page, `Llamar ${stamp}`).waitFor();
    });

    test("the organization's calendar: its administrator schedules, everybody sees who did", async () => {
      const title = `Inventario ${stamp}`;
      await open(ana.page);
      await write(ana.page, title, {
        date: day,
        from: "10:00",
        to: "12:00",
        calendar: org.name,
        text: "Cada quien su mesa.",
      });
      await event(ana.page, title).waitFor();
      await open(luis.page);
      const { page } = luis;
      assert.equal(
        await page.locator(`[data-calendar="${org.name}"]`).getAttribute("data-level"),
        "read",
      );
      await event(page, title).click();
      await card(page).locator(`[data-author="${ana.login}"]`).waitFor();
      await shot(page, "organizacion-lectura");
      assert.equal(await card(page).getByRole("button", { name: "Editar" }).count(), 0);
      assert.equal(await card(page).getByRole("button", { name: "Borrar" }).count(), 0);
      await page.keyboard.press("Escape");
      // Luis cannot choose it for an event, nor drag what is in it.
      await add(page);
      const offered = await form(page).getByLabel("Calendario").locator("option").allInnerTexts();
      assert.deepEqual(offered, ["Personal"]);
      await page.keyboard.press("Escape");
      await closed(page);
      const box = await event(page, title).boundingBox();
      await page.mouse.move(box.x + 20, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 20, box.y + 150, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      const [row] = await rows(title);
      assert.equal(row.version, 1);
      // Nor share it.
      await page.locator(`[data-calendar="${org.name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Ver solo este" }).waitFor();
      assert.equal(await page.getByRole("menuitem", { name: "Quién puede agendar" }).count(), 0);
      assert.equal(await page.getByRole("menuitem", { name: "Importar (.ics)" }).count(), 0);
      await page.keyboard.press("Escape");
      // Somebody of another organization sees none of it.
      await open(leo.page);
      assert.equal(await leo.page.locator(`[data-calendar="${org.name}"]`).count(), 0);
      assert.equal(await event(leo.page, title).count(), 0);
    });

    test("the administrator lets a member schedule, and takes it back", async () => {
      const { page } = ana;
      await page.locator(`[data-calendar="${org.name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Quién puede agendar" }).click();
      const share = page.locator('[data-ui="calendar-share"]');
      await share.getByLabel("Persona u organización").fill(luis.login);
      await share.getByRole("option").filter({ hasText: luis.login }).click();
      const row = share.locator(`[data-share="${luis.login}"]`);
      await row.waitFor();
      assert.equal(await row.getByRole("combobox").inputValue(), "edit");
      await until(
        async () =>
          (
            await query(
              `select 1 from calendar_user_grant where user_id = $1 and access = 'edit'`,
              [luis.userId],
            )
          ).length === 1,
        "granted",
        10_000,
      );
      await shot(page, "quien-agenda");
      await share.getByRole("button", { name: "Listo" }).click();
      // Luis schedules in it, and his name goes with it.
      await open(luis.page);
      const title = `Mudanza ${stamp}`;
      await write(luis.page, title, { date: day, from: "13:00", to: "14:00", calendar: org.name });
      await page.reload();
      await event(page, title).click();
      await card(page).locator(`[data-author="${luis.login}"]`).waitFor();
      // Ana corrects it: both names.
      await card(page).getByRole("button", { name: "Editar" }).click();
      await form(page).getByLabel("Lugar").fill("Bodega");
      await form(page).getByRole("button", { name: "Guardar" }).click();
      await closed(page);
      await event(page, title).click();
      await card(page).getByText(`Lo cambió ${ana.login}`).waitFor();
      await card(page).getByText(`Lo agendó ${luis.login}`).waitFor();
      await shot(page, "organizacion-autores");
      await page.keyboard.press("Escape");
      // Luis still has the old one open: his change does not erase hers.
      await event(luis.page, title).click();
      await card(luis.page).getByRole("button", { name: "Editar" }).click();
      await form(luis.page).getByLabel("Asunto").fill(`${title} vieja`);
      await form(luis.page).getByRole("button", { name: "Guardar" }).click();
      await form(luis.page).getByRole("alert").waitFor();
      assert.equal((await rows(title))[0].location, "Bodega");
      // Taken back while his form is open: nothing more is written.
      await page.locator(`[data-calendar="${org.name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Quién puede agendar" }).click();
      await share.getByRole("button", { name: `Quitar ${luis.login}` }).click();
      await share.locator(`[data-share="${luis.login}"]`).waitFor({ state: "detached" });
      await until(
        async () =>
          (await query(`select 1 from calendar_user_grant where user_id = $1`, [luis.userId]))
            .length === 0,
        "taken back",
        10_000,
      );
      await share.getByRole("button", { name: "Listo" }).click();
      await form(luis.page).getByRole("button", { name: "Guardar" }).click();
      await form(luis.page).getByRole("alert").waitFor();
      assert.equal((await rows(`${title} vieja`)).length, 0);
      await luis.page.keyboard.press("Escape");
      // Who left the organization no longer sees it.
      await query(`delete from app_org_member where org_id = $1 and user_id = $2`, [
        org.id,
        luis.userId,
      ]);
      await open(luis.page);
      assert.equal(await luis.page.locator(`[data-calendar="${org.name}"]`).count(), 0);
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
        org.id,
        luis.userId,
      ]);
    });

    test("a calendar shared to see, then to schedule, and left", async () => {
      const { page } = ana;
      const name = `Guardias ${stamp}`;
      await page.getByRole("button", { name: "Nuevo calendario" }).click();
      const naming = page.locator('[data-ui="calendar-name"]');
      await naming.getByLabel("Nombre").fill(name);
      await naming.getByRole("radio").nth(3).click();
      await naming.getByRole("button", { name: "Guardar" }).click();
      await page.locator(`[data-calendar="${name}"]`).waitFor();
      await write(page, `Guardia ${stamp}`, {
        date: day,
        from: "08:00",
        to: "09:00",
        calendar: name,
      });
      await page.locator(`[data-calendar="${name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Compartir" }).click();
      const share = page.locator('[data-ui="calendar-share"]');
      await share.getByLabel("Persona u organización").fill(leo.login);
      await share.getByRole("option").filter({ hasText: leo.login }).click();
      const row = share.locator(`[data-share="${leo.login}"]`);
      assert.equal(await row.getByRole("combobox").inputValue(), "read");
      await until(
        async () =>
          (await query(`select 1 from calendar_user_grant where user_id = $1`, [leo.userId]))
            .length === 1,
        "shared",
        10_000,
      );
      await open(leo.page);
      const mine = leo.page.locator(`[data-calendar="${name}"]`);
      await mine.waitFor();
      assert.equal(await mine.getAttribute("data-level"), "read");
      assert.match(await mine.innerText(), new RegExp(ana.login));
      await event(leo.page, `Guardia ${stamp}`).click();
      assert.equal(await card(leo.page).getByRole("button", { name: "Editar" }).count(), 0);
      await leo.page.keyboard.press("Escape");
      await row.getByRole("combobox").selectOption("edit");
      await until(
        async () =>
          (
            await query(
              `select 1 from calendar_user_grant where user_id = $1 and access = 'edit'`,
              [leo.userId],
            )
          ).length === 1,
        "edits",
        10_000,
      );
      await share.getByRole("button", { name: "Listo" }).click();
      await open(leo.page);
      await event(leo.page, `Guardia ${stamp}`).click();
      await card(leo.page).getByRole("button", { name: "Editar" }).waitFor();
      await leo.page.keyboard.press("Escape");
      // His color and whether he sees it are his: Ana's stay.
      await mine.getByRole("checkbox").uncheck();
      await event(leo.page, `Guardia ${stamp}`).waitFor({ state: "detached" });
      await page.reload();
      await event(page, `Guardia ${stamp}`).waitFor();
      await mine.getByRole("button").click();
      await leo.page.getByRole("menuitem", { name: "Dejar de verlo" }).click();
      await mine.waitFor({ state: "detached" });
      // The whole organization at once.
      await page.locator(`[data-calendar="${name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Compartir" }).click();
      await share.getByLabel("Persona u organización").fill(org.name);
      await share.getByRole("option").filter({ hasText: org.name }).click();
      await share.locator(`[data-share="${org.name}"]`).waitFor();
      await share.getByRole("button", { name: "Listo" }).click();
      await open(luis.page);
      await luis.page.locator(`[data-calendar="${name}"]`).waitFor();
      // Deleted, it goes for everybody.
      await page.locator(`[data-calendar="${name}"]`).getByRole("button").click();
      await page.getByRole("menuitem", { name: "Borrar" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Borrar" }).click();
      await page.locator(`[data-calendar="${name}"]`).waitFor({ state: "detached" });
      await open(luis.page);
      assert.equal(await luis.page.locator(`[data-calendar="${name}"]`).count(), 0);
      assert.equal((await rows(`Guardia ${stamp}`)).length, 0);
    });

    test("calendars go out and come in as .ics files", async () => {
      const { page } = ana;
      await open(page);
      const own = page.locator('[data-calendar="Personal"]');
      await own.getByRole("button").click();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("menuitem", { name: "Exportar (.ics)" }).click(),
      ]);
      const ics = readFileSync(await download.path(), "utf8");
      assert.match(ics, /BEGIN:VCALENDAR[\s\S]*RRULE:FREQ=WEEKLY;INTERVAL=2/);
      const { page: his } = leo;
      await open(his);
      const chooser = his.waitForEvent("filechooser");
      await his.locator('[data-calendar="Personal"]').getByRole("button").click();
      await his.getByRole("menuitem", { name: "Importar (.ics)" }).click();
      await (
        await chooser
      ).setFiles({
        name: "ana.ics",
        mimeType: "text/calendar",
        buffer: Buffer.from(ics),
      });
      await his.getByText(/eventos importados/).waitFor();
      await event(his, `Feria ${stamp}`).waitFor();
      // Anything else is refused and says so.
      const again = his.waitForEvent("filechooser");
      await his.locator('[data-calendar="Personal"]').getByRole("button").click();
      await his.getByRole("menuitem", { name: "Importar (.ics)" }).click();
      await (
        await again
      ).setFiles({
        name: "foto.ics",
        mimeType: "text/calendar",
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
      });
      await his.locator('[data-ui="toast"] .text-danger').waitFor();
    });

    test("the alert shows on time, wherever the person is, and once", async () => {
      const { page } = luis;
      const title = `Pastilla ${stamp}`;
      const soon = new Date(Date.now() + 70_000);
      await open(page, "view=day");
      await write(page, title, {
        kind: "Recordatorio",
        date: keyOf(soon),
        from: `${pad(soon.getHours())}:${pad(soon.getMinutes())}`,
        alert: "0",
      });
      // In another window of the desktop.
      await openPlace(page, "Carpeta Personal");
      const notice = page.locator(`[data-ui="calendar-notices"] [data-notice="${title}"]`);
      await notice.waitFor({ timeout: 90_000 });
      await shot(page, "aviso");
      await notice.getByRole("button", { name: "Cerrar" }).click();
      await page.reload();
      await page.locator('[data-ui="taskbar"]').waitFor();
      await page.waitForTimeout(3000);
      assert.equal(await notice.count(), 0);
    });

    test("hostile text stays text", async () => {
      const { page } = ana;
      await open(page);
      const title = `<img src=x onerror="window.pwned=1"> ${stamp}`;
      await write(page, title, {
        date: day,
        from: "19:00",
        to: "20:00",
        text: "<script>window.pwned=1</script>",
      });
      await page.locator('[data-ui="calendar"] [data-event^="<img"]').click();
      await card(page).getByText("<script>").waitFor();
      assert.equal(await page.evaluate(() => window.pwned), undefined);
      await page.keyboard.press("Escape");
    });

    test("without the permission it is nowhere", async () => {
      await query(`insert into app_role (id, name) values ($1, $1) on conflict do nothing`, [
        `sincal-${stamp}`,
      ]);
      await query(
        `insert into app_role_permission (role_id, permission_key)
         select $1, permission_key from app_role_permission
         where role_id = 'miembro' and permission_key <> 'calendar.use'`,
        [`sincal-${stamp}`],
      );
      await query(`update app_user_role set role_id = $1 where user_id = $2`, [
        `sincal-${stamp}`,
        leo.userId,
      ]);
      const { page } = leo;
      await page.goto(`${base}/`);
      await page.locator('[data-desktop-icon="place:trash"]').waitFor();
      assert.equal(await page.locator('[data-desktop-icon="place:calendar"]').count(), 0);
      assert.equal(await page.locator('[data-ui="agenda-toggle"]').count(), 0);
      await page.goto(`${base}/calendar`);
      await page.waitForTimeout(1500);
      assert.equal(await page.locator('[data-ui="calendar-list"] [data-calendar]').count(), 0);
      await query(`update app_user_role set role_id = 'miembro' where user_id = $1`, [leo.userId]);
    });

    test("legible in every theme and tone, in both designs", async () => {
      const { page } = ana;
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page);
      await event(page, `A mano ${stamp}`).waitFor();
      const themes =
        "grafito papel terminal taller marea cine manuscrito plano invernadero folleto noche bosque menta artico violeta contraste";
      const poor = [];
      for (const design of ["modern", "classic"])
        for (const [theme, tone] of themes
          .split(" ")
          .flatMap((theme) => ["light", "dark"].map((tone) => [theme, tone]))) {
          await page.evaluate(
            ([design, theme, tone]) =>
              Object.assign(document.documentElement.dataset, { design, theme, tone }),
            [design, theme, tone],
          );
          await page.waitForTimeout(150);
          // WCAG contrast of each event's text over what is really painted behind it.
          const low = await page.evaluate(() => {
            const canvas = document.createElement("canvas").getContext("2d", {
              willReadFrequently: true,
            });
            const rgb = (...colors) => {
              canvas.clearRect(0, 0, 1, 1);
              for (const color of colors) {
                canvas.fillStyle = color;
                canvas.fillRect(0, 0, 1, 1);
              }
              return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const light = (color) => {
              const [r, g, b] = color
                .map((value) => value / 255)
                .map((value) =>
                  value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
                );
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const surface = getComputedStyle(document.documentElement).getPropertyValue(
              "--color-surface",
            );
            return [...document.querySelectorAll('[data-ui="calendar"] [data-event]')].flatMap(
              (node) => {
                if (Number(getComputedStyle(node).opacity) < 1) return [];
                const back = light(rgb(surface, getComputedStyle(node).backgroundColor));
                const front = light(rgb(getComputedStyle(node).color));
                const ratio = (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05);
                return ratio < 4.5 ? [`${node.dataset.event}: ${ratio.toFixed(2)}`] : [];
              },
            );
          });
          poor.push(...low.map((item) => `${design}/${theme}/${tone} ${item}`));
          await shot(page, `tema-${design}-${theme}-${tone}`);
        }
      assert.deepEqual(poor, []);
    });

    test("on a phone", async () => {
      const { page } = ana;
      await page.setViewportSize({ width: 390, height: 844 });
      await open2(page, `view=month&date=${day}`);
      await shot(page, "movil-mes");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `no sideways scroll (${wide})`);
      await page.locator('[data-ui="calendar"] [data-day="2027-01-14"]').first().click();
      await event(page, `A mano ${stamp}`).first().waitFor();
      await page.getByRole("button", { name: "3 días" }).click();
      assert.equal(await page.locator('[data-mode="week"] [data-all-day]').count(), 3);
      await shot(page, "movil-semana");
      await event(page, `A mano ${stamp}`).first().click();
      const box = await page.getByRole("dialog").boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0, "the card fits");
      await shot(page, "movil-ficha");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Calendarios" }).click();
      await page.locator('[data-ui="calendar-side"]').waitFor();
      await shot(page, "movil-calendarios");
      await page.setViewportSize({ width: 1440, height: 900 });
    });
    const open2 = async (page, search) => {
      await page.goto(`${base}/calendar?${search}`);
      await page.locator('[data-ui="calendar"]').waitFor();
    };

    test("no page error in the whole run", () => {
      assert.deepEqual(errors, []);
    });
  });
}
