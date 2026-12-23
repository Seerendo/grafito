/**
 * How the rest of Grafito answers while several video calls go on, two of them recorded, on the
 * local test stack (project grafito-e2e, with livekit and call-recorder). Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 E2E_BROWSERS=chrome node tests/e2e/calls-load.mjs
 *
 * It measures the same requests without calls and with them, and what each container takes. The
 * people of the calls come from LiveKit's own load tool, so they weigh on this same computer.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { base, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const run = promisify(execFile);
const docker = async (...args) => (await run("docker", args)).stdout.trim();
const PROJECT = "grafito-e2e";
const SECONDS = Number(process.env.LOAD_SECONDS ?? 12);
/** People who send picture and sound, and people who only watch, of each call. */
const CALLS = [
  { send: 3, watch: 0, record: true },
  { send: 3, watch: 0, record: true },
  { send: 4, watch: 0 },
  { send: 4, watch: 0 },
  { send: 2, watch: 0 },
  { send: 6, watch: 24 },
];

const at = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];

/** Eight people asking all the time for the page, the list of notes and one search. */
async function measure(label, token) {
  const headers = { authorization: `Bearer ${token}` };
  const asks = {
    page: [`${base}/login`, {}],
    notes: [`${base}/api/v1/notes`, { headers }],
    health: [`${base}/api/health`, {}],
  };
  const took = Object.fromEntries(Object.keys(asks).map((name) => [name, []]));
  let failed = 0;
  const until_ = performance.now() + SECONDS * 1000;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (performance.now() < until_)
        for (const [name, [url, options]] of Object.entries(asks)) {
          const from = performance.now();
          const answer = await fetch(url, options);
          await answer.arrayBuffer();
          if (!answer.ok) failed += 1;
          took[name].push(performance.now() - from);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
    }),
  );
  console.log(`\n${label} (${failed} failed)`);
  for (const [name, all] of Object.entries(took)) {
    all.sort((a, b) => a - b);
    console.log(
      `  ${name.padEnd(7)} ${String(all.length).padStart(5)} answers  p50 ${at(all, 0.5).toFixed(1)} ms  p95 ${at(all, 0.95).toFixed(1)} ms  p99 ${at(all, 0.99).toFixed(1)} ms`,
    );
  }
}

const stats = async () =>
  docker(
    "stats",
    "--no-stream",
    "--format",
    "  {{.Name}}  {{.CPUPerc}}  {{.MemUsage}}",
    ...["app", "gateway", "postgres", "livekit", "call-recorder"].map((it) => `${PROJECT}-${it}-1`),
  );

const who = await member("e2ecload");
const token = `gft_${randomBytes(32).toString("base64url")}`;
await query(
  `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'load', $3, $4)`,
  [randomUUID(), who.userId, token.slice(0, 10), createHash("sha256").update(token).digest("hex")],
);
const image = "livekit/livekit-cli";
const tools = [];
let browser;
try {
  await measure("Without calls", token);
  console.log(await stats());

  const secret = (await docker("exec", `${PROJECT}-app-1`, "cat", "/app/.data/calls/keys.yaml"))
    .replace(/^grafito:\s*/, "")
    .replace(/["']/g, "");
  const access = ["--url", "ws://livekit:7880", "--api-key", "grafito", "--api-secret", secret];
  const inside = (...args) =>
    docker("run", "--rm", "--network", `${PROJECT}_calls`, image, ...args);
  browser = await playwright.chromium.launch({
    channel: "chrome",
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  const hosts = [];
  for (const call of CALLS) {
    if (!call.record) {
      call.room = `load-${randomUUID()}`;
      await inside(...["room", "create", ...access, call.room]);
      continue;
    }
    // A real call: Grafito opens the room and records it.
    const host = await member("e2ecload-host");
    const { page } = await signIn(browser, host);
    page.setDefaultTimeout(20_000);
    await page.goto(`${base}/calls`);
    await page.getByRole("button", { name: "Nueva videollamada" }).click();
    await page.getByRole("button", { name: "Entrar ahora" }).click();
    await page.locator('[data-ui="call-room"]').waitFor();
    call.room = (await query(`select id from call_room where host_id = $1`, [host.userId]))[0].id;
    hosts.push({ host, page });
  }
  for (const { room, send, watch } of CALLS) {
    const name = `calls-load-${randomUUID().slice(0, 8)}`;
    tools.push(name);
    await docker(
      ...["run", "-d", "--name", name, "--network", `${PROJECT}_calls`, image, "--legacy-auth"],
      ...["perf", "load-test", ...access, "--room", room, "--duration", "3m"],
      ...["--video-publishers", `${send}`, "--audio-publishers", `${send}`],
      ...["--subscribers", `${watch}`, "--video-codec", "vp8", "--simulate-speakers"],
    );
  }
  for (const { page } of hosts) {
    await page.getByRole("button", { name: "Grabar", exact: true }).click();
    await page.getByRole("button", { name: "Empezar a grabar" }).click();
    await page.locator('[data-ui="call-recording"]').waitFor();
  }
  await new Promise((resolve) => setTimeout(resolve, 8000));
  const people = CALLS.reduce((sum, call) => sum + call.send + call.watch, hosts.length);
  const [taken] = await Promise.all([
    new Promise((resolve) => setTimeout(resolve, 3000)).then(stats),
    measure(`With ${CALLS.length} calls, ${people} people and ${hosts.length} recordings`, token),
  ]);
  console.log(taken);
  for (const { page } of hosts)
    await page.getByRole("button", { name: "Detener la grabación" }).click();
  for (const { host } of hosts) {
    const [doc] = await until(async () => {
      const rows = await query(
        `select file_size from vault_doc where user_id = $1 and file_mime = 'video/webm'`,
        [host.userId],
      );
      return rows.length ? rows : null;
    }, "the recording");
    console.log(`  recording saved: ${(Number(doc.file_size) / 1e6).toFixed(1)} MB`);
  }
} finally {
  await browser?.close();
  for (const name of tools) {
    if (process.env.LOAD_LOGS) console.log(await docker("logs", "--tail", "15", name));
    await docker("rm", "-f", name).catch(() => undefined);
  }
}
