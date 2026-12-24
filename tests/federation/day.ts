/**
 * A day of reports from 100 nodes, one a minute (144,000), kept as the Hub keeps them. Not part of
 * `npm test`: it needs an empty Postgres and leaves its tables in it.
 *
 *   DATABASE_URL=postgres://… node --experimental-strip-types tests/federation/day.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import type { Sql } from "../../src/lib/db.ts";
import type { Report } from "../../src/domain/federation/report.ts";
import { saveReport, watchNodes } from "../../src/server/federation/status.ts";

const NODES = 100;
const MINUTES = 1440;
const AT_ONCE = 8;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: AT_ONCE });
const wrap = (on: { query: pg.Pool["query"] }): Sql => {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  return Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      ),
    {
      query,
      transaction: async (run: (sql: Sql) => Promise<unknown>) => {
        const client = await pool.connect();
        try {
          await client.query("begin");
          const result = await run(wrap(client as unknown as pg.Pool));
          await client.query("commit");
          return result;
        } catch (error) {
          await client.query("rollback");
          throw error;
        } finally {
          client.release();
        }
      },
    },
  ) as unknown as Sql;
};
const sql = wrap(pool);

for (const name of (await readdir("migrations")).filter((item) => item.endsWith(".sql")).sort())
  await pool.query(await readFile(`migrations/${name}`, "utf8"));

const ids = Array.from({ length: NODES }, () => randomUUID() as string);
for (const [index, id] of ids.entries())
  await sql`insert into federation_node (id, name, trust, seen_at)
    values (${id}, ${`Sede ${index}`}, 'active', now())`;

const report = (minute: number): Report => ({
  monitoring: {
    cpu: minute % 100,
    cores: 8,
    memory: { total: 16e9, used: 8e9 + minute * 1e6 },
    uptime: minute * 60,
  },
  storage: { files: { total: 2e12, used: 1e12 + minute * 1e6 }, database: 5e9 + minute },
  services: ["grafo", "latex", "correo", "minio", "redis"].map((id) => ({ id, state: "on" })),
  backups: { database: null, files: null, check: null },
  security: { people: 400, secondFactor: 100, fileEncryption: "on", antivirus: "on" },
});

// Midnight UTC of yesterday, so that it is one whole day.
const start = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 86_400_000;
const began = performance.now();
await Promise.all(
  Array.from({ length: AT_ONCE }, async (_, worker) => {
    for (let minute = 0; minute < MINUTES; minute += 1)
      for (let index = worker; index < NODES; index += AT_ONCE)
        await saveReport(sql, ids[index]!, report(minute), new Date(start + minute * 60_000));
  }),
);
const seconds = (performance.now() - began) / 1000;

const count = async (text: string) => Number((await pool.query(text)).rows[0].n);
assert.equal(await count("select count(*) n from federation_status"), NODES);
assert.equal(
  await count("select count(*) n from federation_metric where period = 'hour'"),
  NODES * 24,
);
assert.equal(await count("select count(*) n from federation_metric where period = 'day'"), NODES);
assert.equal(
  await count("select min(reports) n from federation_metric where period = 'day'"),
  MINUTES,
);

const looking = performance.now();
await watchNodes(sql, { upSince: 0 });
const look = performance.now() - looking;

const sizes = await pool.query(`
  select relname, pg_total_relation_size(oid)::bigint bytes from pg_class
  where relname in ('federation_status', 'federation_metric') order by relname`);
console.log(
  `${NODES * MINUTES} reports in ${seconds.toFixed(1)} s, ` +
    `${Math.round((NODES * MINUTES) / seconds)} a second; a look at every node, ${look.toFixed(0)} ms`,
);
for (const row of sizes.rows) console.log(row.relname, Math.round(Number(row.bytes) / 1024), "KB");
await pool.end();
