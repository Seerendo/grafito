import type { Sql } from "@/lib/db";
import { version } from "../../package.json";

/**
 * The version of this build (package.json), the same as its release tag. Only for callers who
 * signed in and for the log: /api/health answers anyone and says nothing about the installation.
 */
export const APP_VERSION: string = version;

/**
 * The last migration of this build, all of them applied before the first query. Between releases it
 * tells apart two builds that say the same version. Nothing depends on it: without it, it is not said.
 */
export async function dataVersion(sql: Sql): Promise<string | undefined> {
  const rows = await sql<{ name: string | null }>`
    select max(name) as name from _migrations
  `.catch(() => []);
  return rows[0]?.name ?? undefined;
}
