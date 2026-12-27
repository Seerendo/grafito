import type { Sql } from "@/lib/db";
import { compareVersions, newestRelease, type Release } from "../../domain/federation/updates.ts";
import { claimJob } from "../jobs.ts";
import { notice } from "../notices.ts";
import { systemAdminIds } from "../profile.ts";

/**
 * Which version of Grafito is the newest one published, for a Hub whose administrator turned it on.
 * One question a day to one fixed address, with nothing of the installation in it; of the answer
 * only the number and the date are taken (docs/FEDERATION-UPDATES-DESIGN.md).
 */

const RELEASES = "https://api.github.com/repos/Seerendo/grafito/releases/latest";
const KEY = "federation_releases";
const DAY_MS = 24 * 3_600_000;
const TIMEOUT_MS = 10_000;
/** With the notes of the release and its files, an answer has a few tens of thousands. */
const MOST_BYTES = 1_000_000;

export type Releases = {
  /** When it was last asked, and whether that time there was an answer to take. */
  lookedAt: number | null;
  answered: boolean;
  newest: Release | null;
};
type Ask = (url: string, init: RequestInit) => Promise<Response>;

/** Null while it is off: then nothing is kept either. */
export async function readReleases(sql: Sql): Promise<Releases | null> {
  const [row] = await sql<{ value: string }>`select value from app_setting where key = ${KEY}`;
  return row ? (JSON.parse(row.value) as Releases) : null;
}

export async function turnReleases(sql: Sql, on: boolean): Promise<void> {
  if (!on) {
    await sql`delete from app_setting where key = ${KEY}`;
    return;
  }
  const empty: Releases = { lookedAt: null, answered: false, newest: null };
  await sql`
    insert into app_setting (key, value) values (${KEY}, ${JSON.stringify(empty)})
    on conflict (key) do nothing
  `;
}

async function answerOf(ask: Ask): Promise<Release | null> {
  try {
    const response = await ask(RELEASES, {
      headers: { accept: "application/vnd.github+json", "user-agent": "Grafito" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const parts: Uint8Array[] = [];
    let bytes = 0;
    // Leaving the loop cancels what is left of the answer.
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += part.length;
      if (bytes > MOST_BYTES) return null;
      parts.push(part);
    }
    return newestRelease(JSON.parse(Buffer.concat(parts).toString("utf8")));
  } catch {
    return null;
  }
}

/** Those who manage the federation. */
async function peopleWhoManage(sql: Sql): Promise<string[]> {
  const rows = await sql<{ user_id: string }>`
    select m.user_id from app_user_role m join app_role_permission p on p.role_id = m.role_id
    where p.permission_key = 'federation.manage'
  `;
  return [...new Set([...(await systemAdminIds(sql)), ...rows.map((row) => row.user_id)])];
}

/**
 * Asks when a day went by, in one replica; `now`, when somebody has just turned it on. What was
 * known stays when there is no answer. The bell rings once for each version above the Hub's own.
 */
export async function lookForReleases(
  sql: Sql,
  running: string,
  { now = false, ask = fetch as Ask }: { now?: boolean; ask?: Ask } = {},
): Promise<void> {
  const before = await readReleases(sql);
  if (!before) return;
  if (now) await sql`delete from app_setting where key = ${`job:${KEY}`}`;
  if (!(await claimJob(sql, KEY, DAY_MS))) return;
  const found = await answerOf(ask);
  const after: Releases = {
    lookedAt: Date.now(),
    answered: found !== null,
    newest: found ?? before.newest,
  };
  // Turned off meanwhile: it stays off.
  const kept = await sql`
    update app_setting set value = ${JSON.stringify(after)} where key = ${KEY} returning key
  `;
  if (!kept.length || !found || compareVersions(found.version, running) <= 0) return;
  if (before.newest && compareVersions(found.version, before.newest.version) <= 0) return;
  await notice(sql, {
    kind: "update-new",
    actorId: "",
    actor: "",
    title: found.version,
    people: await peopleWhoManage(sql),
    target: { view: { kind: "admin" } },
  });
}
