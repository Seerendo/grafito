/**
 * How the Gantt takes 100, 1,000, 5,000 and 10,000 packages (docs/PROJECTS-SCHEDULING.md, 7.5),
 * against the local test stack (project grafito-e2e). It measures and checks nothing: not part
 * of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node tests/e2e/gantt-load.mjs [size...]
 */
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { base, member, playwright, query, signIn } from "./vault-harness.mjs";

const sizes = process.argv.slice(2).map(Number);
const HOURS = [
  [480, 720],
  [780, 1020],
];
const ms = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (part) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]);
  return `P50 ${at(0.5)}, P95 ${at(0.95)}, worst ${at(1)}`;
};
const tell = (what, value) => console.log(`  ${what.padEnd(44)}${value}`);

const browser = await playwright.chromium.launch({ channel: "chrome" });
const [was] = await query("select * from work_calendar where scope = 'instance'");
const enabled = await query("select enabled from app_plugin where id = 'proyectos'");
await query("update app_plugin set enabled = true where id = 'proyectos'");
if (!was)
  await query(
    `insert into work_calendar (id, scope, week, time_zone, version, updated_at)
     values ($1, 'instance', $2, 'Europe/Madrid', 1, 0)`,
    [randomUUID(), JSON.stringify([HOURS, HOURS, HOURS, HOURS, HOURS, [], []])],
  );
const ana = await member("gantt-load");
const org = randomUUID();
await query("insert into app_org (id, name) values ($1, 'Medidas')", [org]);
const projects = [];

/** Phases with groups inside, and in each group chains of ten; one in twenty is a milestone. */
async function seed(size) {
  const id = randomUUID();
  projects.push(id);
  const code = `M${size}${id.slice(0, 3).toUpperCase()}`;
  await query(
    `insert into project (id, org_id, name, state_id, start_date, last_number, created_at, updated_at)
     values ($1, $2, $3, 'project-active', '2027-01-04', $4, 0, 0)`,
    [id, org, `Medida ${size}`, size],
  );
  await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    code,
    id,
  ]);
  await query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type where id in ('task', 'milestone')`,
    [id],
  );
  await query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     values ($1, $2, 'direccion', $3, 0)`,
    [randomUUID(), id, ana.userId],
  );
  // Of each hundred, the first is a phase and those that end in 1 are its groups.
  await query(
    `insert into work_package (id, project_id, number, type_id, title, status_id, schedule_mode,
       duration_days, parent_id, position, author_id, created_at, updated_at)
     select $1 || '-' || n, $1, n, case when n % 20 = 7 then 'milestone' else 'task' end,
       'Paquete ' || n || ' con un título de una longitud corriente', 'status-new',
       case when n % 10 = 1 then 'manual' else 'auto' end, 1 + n % 7,
       case when n % 100 = 1 then null when n % 10 = 1 then $1 || '-' || (n - n % 100 + 1)
         else $1 || '-' || ((n - 1) / 10 * 10 + 1) end,
       n, $3, 0, 0 from generate_series(1, $2::int) n`,
    [id, size, ana.userId],
  );
  // Each waits for the one before in its group, and one in five also for one of the group before.
  await query(
    `insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_at)
     select $1 || '-d' || n, $1 || '-' || (n - 1), $1 || '-' || n, 'FS', 0, 'working', 0
       from generate_series(3, $2::int) n where n % 10 not in (1, 2)
     union all
     select $1 || '-e' || n, $1 || '-' || (n - 10), $1 || '-' || n, 'FS', 0, 'working', 0
       from generate_series(12, $2::int) n where n % 5 = 2 and n % 10 <> 1`,
    [id, size],
  );
  await query("analyze work_package, work_dependency");
  return code;
}

/** The time of each frame while the drawing scrolls for a second and a half. */
const frames = (page, side) =>
  page.evaluate(
    (side) =>
      new Promise((resolve) => {
        const place = document.querySelector('[role="treegrid"]');
        const times = [];
        const began = performance.now();
        let before = began;
        const step = (now) => {
          times.push(now - before);
          before = now;
          place[side] += side === "scrollTop" ? 180 : 60;
          if (now - began < 1500) requestAnimationFrame(step);
          else resolve(times.slice(1));
        };
        requestAnimationFrame(step);
      }),
    side,
  );

try {
  // The switch is kept for 5 s in the server.
  const [{ page }] = await Promise.all([
    signIn(browser, ana),
    new Promise((resolve) => setTimeout(resolve, 6000)),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  const cdp = await page.context().newCDPSession(page);
  const gantt = page.locator('[data-ui="gantt"]');
  const bar = gantt.locator('[data-part="bar"]').first();
  for (const size of sizes.length ? sizes : [100, 1000, 5000, 10_000]) {
    const code = await seed(size);
    console.log(`${size.toLocaleString("en")} packages`);
    const tab = async (name) =>
      page.locator('[data-ui="project-tabs"]').getByRole("button", { name, exact: true }).click();
    await page.goto(`${base}/projects?project=${code}`);
    await tab("Planificación");
    await page.getByRole("button", { name: "Planificar de nuevo" }).click();
    const accept = page.getByRole("button", { name: "Mover las fechas" });
    await accept.waitFor({ timeout: 60_000 });
    let from = performance.now();
    await accept.click();
    await accept.waitFor({ state: "detached", timeout: 60_000 });
    tell("writing the dates of all, ms", Math.round(performance.now() - from));

    const opened = [];
    let weight = 0;
    let plain = 0;
    const weigh = async (answer) => {
      if (!answer.url().includes("_serverFn")) return;
      const body = await answer.body().catch(() => null);
      if (!body || body.length < plain) return;
      plain = body.length;
      // As the gateway compresses it: the browser only tells how long it is once opened.
      weight = gzipSync(body, { level: 5 }).length;
    };
    page.on("response", weigh);
    for (let round = 0; round < 6; round++) {
      await tab("Resumen");
      from = performance.now();
      await tab("Gantt");
      await bar.waitFor({ timeout: 60_000 });
      opened.push(performance.now() - from);
    }
    tell("opening until there are bars, ms", ms(opened));
    page.off("response", weigh);
    tell(
      "largest answer, kB",
      `${Math.round(plain / 1024)}, compressed ${Math.round(weight / 1024)}`,
    );
    tell("elements in the page", await page.evaluate(() => document.querySelectorAll("*").length));
    tell("frame scrolling down, ms", ms(await frames(page, "scrollTop")));
    tell("frame scrolling across, ms", ms(await frames(page, "scrollLeft")));
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    tell("the same with the processor 4 times slower", ms(await frames(page, "scrollTop")));
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    // The third row starts a chain: pulled a day, it moves those that wait for it.
    await page.evaluate(() => {
      const place = document.querySelector('[role="treegrid"]');
      place.scrollTop = 0;
      place.scrollLeft = 0;
    });
    const first = gantt.locator(`[data-part="bar"][title^="${code}-0003 "]`);
    const shown = [];
    for (let round = 0; round < 6; round++) {
      const box = await first.boundingBox();
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.move(box.x + box.width + 1, y, { steps: 2 });
      await page.mouse.down();
      await page.mouse.move(box.x + box.width + 60, y, { steps: 5 });
      from = performance.now();
      await page.mouse.up();
      await accept.waitFor({ timeout: 60_000 });
      shown.push(performance.now() - from);
      await page.getByRole("button", { name: "Cancelar", exact: true }).click();
      await accept.waitFor({ state: "detached" });
    }
    tell("letting go of a bar until the preview, ms", ms(shown));
    await tab("Resumen");
    await cdp.send("HeapProfiler.collectGarbage");
    const heap = await page.evaluate(() => performance.memory.usedJSHeapSize);
    tell("memory after closing it, MB", Math.round(heap / 1048576));
  }
} finally {
  for (const id of projects) {
    await query("delete from work_package where project_id = $1", [id]);
    await query("delete from project where id = $1", [id]);
  }
  await query("delete from app_org where id = $1", [org]);
  await query('delete from "user" where id = $1', [ana.userId]);
  if (!was) await query("delete from work_calendar where scope = 'instance'");
  await query("update app_plugin set enabled = $1 where id = 'proyectos'", [enabled[0].enabled]);
  await browser.close();
}
process.exit(0);
