import type { Sql } from "@/lib/db";
import { type Facts, underFloor } from "@/domain/federation/policies";
import { NO_RETENTION, retentionCutoff } from "@/domain/retention";
import { localRetentionDays, setRetentionDays } from "./audit";
import { policyChanged, readLocalPolicy, writePolicy } from "./classification";
import { pingEndpoint, readLocalClamav, scanning, writeClamavSettings } from "./clamav";
import { clamavEndpoint } from "@/domain/clamav";
import type { PolicyEffects } from "./federation/received";
import { fileKeyState } from "./file-encryption";
import { forgetTtl, readLocalTtl, shortenLeases, writeTtl } from "./lease";
import { STRONG_PASSWORD } from "./platform";
import { readRetention } from "./retention";
import { APP_VERSION } from "./version";

/**
 * What the policies of a Hub (federation/received.ts) mean in this Grafito: which setting is behind
 * each rule, what it is worth now and what follows a change of it.
 */

const orNull = <T>(work: Promise<T>) => work.catch(() => null);
const DAY = 86_400_000;
const HOUR = 3_600_000;

async function hoursSinceBackup(sql: Sql): Promise<number | null> {
  const [row] = await sql<{ value: string }>`
    select value from app_setting where key = 'backup_database'
  `;
  const at = Number(row && (JSON.parse(row.value) as { okAt?: unknown }).okAt);
  return at > 0 ? Math.max(0, Math.round(((Date.now() - at) / HOUR) * 10) / 10) : null;
}

async function daysUntilDeleted(sql: Sql): Promise<Facts["documents"]> {
  const policy = (await readRetention(sql)) ?? NO_RETENTION;
  const now = Date.now();
  const cutoff = retentionCutoff(policy, now);
  return { days: cutoff === null ? null : Math.floor((now - cutoff) / DAY) };
}

async function withoutSecondFactor(sql: Sql): Promise<number> {
  const [row] = await sql<{ n: number }>`
    select count(*)::int as n from "user" where "twoFactorEnabled" is not true
  `;
  return Number(row?.n);
}

export const policyEffects: PolicyEffects = {
  async facts(sql, rules, floor) {
    /** Only what is asked for is looked at. */
    const when = <T>(rule: Parameters<typeof rules.has>[0], work: (sql: Sql) => Promise<T>) =>
      rules.has(rule) ? orNull(work(sql)) : Promise.resolve(null);
    const [session, audit, classes, clamav, documents, encryption, backup, second] =
      await Promise.all([
        readLocalTtl(sql),
        localRetentionDays(sql),
        readLocalPolicy(sql),
        readLocalClamav(sql),
        when("documents.keep", daysUntilDeleted),
        when("files.encrypted", fileKeyState),
        when("backups.every", hoursSinceBackup),
        when("secondfactor.all", withoutSecondFactor),
      ]);
    // On and not answering refuses files, but does not let any in unchecked.
    const own: Facts = {
      session,
      audit,
      classes,
      antivirus: clamavEndpoint(clamav) !== null,
      documents,
      encryption,
      backup,
      version: APP_VERSION,
      passwordMin: STRONG_PASSWORD,
      withoutSecondFactor: second,
    };
    return {
      own,
      now: {
        ...own,
        session: Math.min(session, floor.session ?? session),
        audit: Math.max(audit, floor.audit ?? audit),
        classes: underFloor(classes, floor),
        antivirus: own.antivirus || floor.antivirus === true,
      },
    };
  },
  async antivirusAnswers(sql) {
    const settings = scanning(await readLocalClamav(sql));
    return (await pingEndpoint(clamavEndpoint(settings))) === "up";
  },
  async changed(sql, before, after) {
    forgetTtl();
    if (after.session && after.session !== before.session) await shortenLeases(sql, after.session);
    if (JSON.stringify(before.forbid) !== JSON.stringify(after.forbid))
      await policyChanged(sql, underFloor(await readLocalPolicy(sql), before));
  },
  async keep(sql, floor) {
    if (floor.session) await writeTtl(sql, Math.min(await readLocalTtl(sql), floor.session));
    if (floor.audit)
      await setRetentionDays(sql, Math.max(await localRetentionDays(sql), floor.audit));
    if (floor.forbid) await writePolicy(sql, underFloor(await readLocalPolicy(sql), floor));
    if (floor.antivirus) await writeClamavSettings(sql, scanning(await readLocalClamav(sql)));
  },
};
