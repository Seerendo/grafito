import type { Sql } from "@/lib/db";
import { onExit } from "./shutdown.ts";

/**
 * claimJob reserves a named periodic task in app_setting until now+ttlMs. Only the successful
 * claimant runs that pass. Works with Postgres and PGLite.
 */
export async function claimJob(
  sql: Sql,
  name: string,
  ttlMs: number,
  now = Date.now(),
): Promise<boolean> {
  const rows = await sql<{ key: string }>`
    insert into app_setting (key, value) values (${`job:${name}`}, ${String(now + ttlMs)})
    on conflict (key) do update set value = excluded.value
      where app_setting.value::bigint <= ${now}
    returning key
  `;
  return rows.length > 0;
}

const held = new Set<() => Promise<unknown>>();

/** Give back what this process was still doing, so the next one does not wait for it to expire. */
export async function releaseHeldJobs(): Promise<void> {
  await Promise.allSettled([...held].map((release) => release()));
}
onExit(releaseHeldJobs);

/**
 * Run a pass that only one process may be doing, and let go of it at its end or when the process
 * stops. If it takes longer than `ttlMs` another may have started: theirs is not touched.
 */
export async function withJob(
  sql: Sql,
  name: string,
  ttlMs: number,
  run: () => Promise<void>,
): Promise<boolean> {
  const now = Date.now();
  if (!(await claimJob(sql, name, ttlMs, now))) return false;
  const release = () =>
    sql`update app_setting set value = '0'
      where key = ${`job:${name}`} and value = ${String(now + ttlMs)}`;
  held.add(release);
  try {
    await run();
  } finally {
    held.delete(release);
    await release();
  }
  return true;
}
