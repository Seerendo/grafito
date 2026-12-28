/**
 * What the load tests share: a database whose name ends in «_load», filling it in pieces, asking
 * as many people at once and telling how long it took. LOAD_DATABASE_URL and LOAD_URL.
 */
import http from "node:http";
import { performance } from "node:perf_hooks";
import pg from "pg";

const DATABASE_URL =
  process.env.LOAD_DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito_load";
if (!/_load$/.test(new URL(DATABASE_URL).pathname))
  throw new Error("the load test only runs on a database whose name ends in _load");

export const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: 10,
  options: "-c session_replication_role=replica -c synchronous_commit=off -c work_mem=64MB",
});

/** `sql` over 1..total in pieces, several at once. `$1` and `$2` are the ends of each piece. */
export async function fill(label, total, sql, size = 50_000) {
  const start = performance.now();
  let next = 1;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (next <= total) {
        const from = next;
        next += size;
        await pool.query(sql, [from, Math.min(total, from + size - 1)]);
      }
    }),
  );
  console.log(
    `${label}: ${total.toLocaleString("en")} in ${((performance.now() - start) / 1000).toFixed(1)} s`,
  );
}

const urls = (process.env.LOAD_URL ?? "http://127.0.0.1:18081").split(",");
const agents = urls.map(() => new http.Agent({ keepAlive: true, maxSockets: Infinity }));
let turn = 0;

function send(method, path, headers, body) {
  const at = turn++ % urls.length;
  const url = new URL(path, urls[at]);
  return new Promise((resolve, reject) => {
    const request = http.request(
      url,
      {
        method,
        agent: agents[at],
        headers: {
          ...headers,
          ...(body ? { "content-length": Buffer.byteLength(body) } : {}),
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString() }),
        );
      },
    );
    request.setTimeout(30_000, () => request.destroy(new Error("timeout")));
    // A kept connection the server had just closed: asked again, as any client does.
    request.on("error", (error) =>
      request.reusedSocket && error.code === "ECONNRESET"
        ? send(method, path, headers, body).then(resolve, reject)
        : reject(error),
    );
    if (body) request.write(body);
    request.end();
  });
}

/** Requests of person number `index`, whose key is `tokenOf(index)`. */
export function client(tokenOf) {
  async function mcp(index, name, args) {
    const answer = await send(
      "POST",
      "/api/mcp",
      {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${tokenOf(index)}`,
      },
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    if (
      answer.status !== 200 ||
      !answer.text.includes('"result"') ||
      answer.text.includes('\\"error\\"')
    )
      throw new Error(`${name} ${answer.status} ${answer.text.slice(0, 200)}`);
  }

  async function rest(index, method, path, body) {
    const answer = await send(
      method,
      path,
      {
        authorization: `Bearer ${tokenOf(index)}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body && JSON.stringify(body),
    );
    if (answer.status >= 300)
      throw new Error(`${path} ${answer.status} ${answer.text.slice(0, 200)}`);
  }

  const close = () => {
    for (const agent of agents) agent.destroy();
  };
  return { mcp, rest, close };
}

export async function measure(label, clients, seconds, work) {
  const times = [];
  const problems = new Map();
  const end = performance.now() + seconds * 1000;
  const start = performance.now();
  await Promise.all(
    Array.from({ length: clients }, async () => {
      while (performance.now() < end) {
        const from = performance.now();
        try {
          await work();
          times.push(performance.now() - from);
        } catch (error) {
          const text = String(error.message).slice(0, 160);
          problems.set(text, (problems.get(text) ?? 0) + 1);
        }
      }
    }),
  );
  const spent = (performance.now() - start) / 1000;
  times.sort((a, b) => a - b);
  const p = (share) => (times[Math.floor(times.length * share)] ?? 0).toFixed(0);
  const failed = [...problems.values()].reduce((a, b) => a + b, 0);
  console.log(
    `${label.padEnd(12)} ${String(clients).padStart(5)} at once  ${(times.length / spent).toFixed(0).padStart(6)}/s` +
      `  p50 ${p(0.5).padStart(5)} ms  p95 ${p(0.95).padStart(5)} ms  p99 ${p(0.99).padStart(5)} ms  failed ${failed}`,
  );
  for (const [text, count] of [...problems].slice(0, 3)) console.log(`   ${count} × ${text}`);
}
