import type { Sql } from "@/lib/db";
import { delegatedOnly, type Report } from "@/domain/federation/report";
import { probeClamd } from "./clamav";
import { readExtensions } from "./extensions";
import { fileKeyState } from "./file-encryption";
import { objectStorageEnv, relationalEngine } from "./platform";
import { redisConfigured, redisSpace } from "./redis";
import { minioSpace, probeBucket } from "./storage";

/**
 * What this server measures of itself. Who may see it is decided by whoever asks: the
 * administration (admin.functions.ts, session.functions.ts) and the reports to a Hub
 * (federation/loop.ts), which so give the same figures.
 */

export async function measureSystem() {
  const os = await import("node:os");
  const sample = () =>
    os.cpus().map((cpu) => {
      const times = Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
      return { idle: cpu.times.idle, total: times };
    });
  const before = sample();
  await new Promise((resolve) => setTimeout(resolve, 180));
  const after = sample();
  let idle = 0;
  let total = 0;
  for (let index = 0; index < after.length; index += 1) {
    idle += (after[index]?.idle ?? 0) - (before[index]?.idle ?? 0);
    total += (after[index]?.total ?? 0) - (before[index]?.total ?? 0);
  }
  const host = os.totalmem();
  // The memory the container may use, when it is less than the server's.
  const limit = process.constrainedMemory();
  const limited = limit > 0 && limit < host;
  return {
    hostname: os.hostname(),
    cpu: total > 0 ? Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100))) : 0,
    cores: os.cpus().length,
    load: os.loadavg().map((value) => Math.round(value * 100) / 100),
    memTotal: limited ? limit : host,
    memFree: limited ? Math.min(limit, process.availableMemory()) : os.freemem(),
    uptime: Math.round(os.uptime()),
    rss: process.memoryUsage().rss,
  };
}

export type Store = {
  id: string;
  label: string;
  total: number | null;
  available: number | null;
  used: number | null;
};

export async function measureStores(sql: Sql): Promise<Store[]> {
  const stores: Store[] = [];
  try {
    const used = await databaseBytes(sql);
    const disk = relationalEngine() === "pglite" ? await localVolume() : null;
    stores.push({
      id: "postgres",
      label: relationalEngine() === "postgres" ? "Postgres" : "Postgres embebido",
      total: disk?.total ?? null,
      available: disk?.available ?? null,
      used,
    });
  } catch {
    /* the relational source is down */
  }
  const [redis, files] = await Promise.all([redisSpace(), minioSpace()]);
  if (redis) stores.push({ id: "redis", label: "Redis", ...redis });
  if (files) stores.push({ id: "minio", label: "MinIO", ...files });
  return stores;
}

async function databaseBytes(sql: Sql): Promise<number | null> {
  const [row] = await sql<{ bytes: number }>`
    select pg_database_size(current_database())::bigint as bytes
  `;
  const bytes = Number(row?.bytes);
  return Number.isFinite(bytes) ? bytes : null;
}

async function localVolume(): Promise<{ total: number; available: number } | null> {
  try {
    const { statfsSync } = await import("node:fs");
    const stat = statfsSync(".data/pglite");
    const block = Number(stat.bsize);
    const total = Number(stat.blocks) * block;
    const available = Number(stat.bavail) * block;
    if (!Number.isFinite(total) || total <= 0) return null;
    return { total, available };
  } catch {
    return null;
  }
}

// The report to a Hub ---------------------------------------------------------------------------

/** Whatever takes longer, or fails, is not known: the heartbeat does not wait for it. */
const PATIENCE_MS = 6_000;
const orNull = <T>(work: Promise<T>): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PATIENCE_MS);
    }),
  ])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
};

const round = (value: number) => Math.max(0, Math.round(value));

/** Only what is delegated is measured at all. */
export async function measureReport(
  sql: Sql,
  delegated: readonly { capability: string }[],
): Promise<Report> {
  const given = new Set(delegated.map((item) => item.capability));
  const when = <T>(capability: string, work: () => Promise<T>) =>
    given.has(capability) ? work() : Promise.resolve(undefined);
  const [monitoring, storage, services, backups, security] = await Promise.all([
    when("federation.monitoring.read", async () => {
      const system = await orNull(measureSystem());
      return {
        cpu: system?.cpu ?? null,
        cores: system?.cores ?? null,
        memory: system && {
          total: round(system.memTotal),
          used: round(system.memTotal - system.memFree),
        },
        uptime: system?.uptime ?? null,
      };
    }),
    when("federation.storage.read", async () => {
      const [files, database] = await Promise.all([
        orNull(minioSpace()),
        orNull(databaseBytes(sql)),
      ]);
      return { files: files && { total: round(files.total), used: round(files.used) }, database };
    }),
    when("federation.services.read", async () => (await orNull(measureServices(sql))) ?? undefined),
    when("federation.backups.read", async () => readBackups(sql)),
    when("federation.security.read", async () => {
      const [people, encryption, antivirus] = await Promise.all([
        orNull(
          sql<{ people: number; second: number }>`
            select count(*)::int as people,
              (count(*) filter (where "twoFactorEnabled"))::int as second
            from "user"
          `,
        ),
        orNull(fileKeyState(sql)),
        orNull(probeClamd(sql)),
      ]);
      return {
        people: people?.[0] ? Number(people[0].people) : null,
        secondFactor: people?.[0] ? Number(people[0].second) : null,
        fileEncryption: encryption,
        antivirus: antivirus === "up" ? ("on" as const) : antivirus,
      };
    }),
  ]);
  return delegatedOnly({ monitoring, storage, services, backups, security }, delegated);
}

/** Those this installation has: one that was never set up is off, not down. */
async function measureServices(sql: Sql): Promise<NonNullable<Report["services"]>> {
  const [extensions, bucket, redis] = await Promise.all([
    readExtensions(sql),
    objectStorageEnv() ? probeBucket() : null,
    redisConfigured() ? redisSpace() : undefined,
  ]);
  return [
    ...extensions
      .filter((item) => item.check.service)
      .map((item) => ({
        id: item.id,
        state:
          !item.enabled || item.check.absent
            ? ("off" as const)
            : item.check.ok
              ? ("on" as const)
              : ("down" as const),
      })),
    ...(bucket ? [{ id: "minio", state: bucket.ok ? ("on" as const) : ("down" as const) }] : []),
    ...(redis === undefined
      ? []
      : [{ id: "redis", state: redis ? ("on" as const) : ("down" as const) }]),
  ];
}

/** What an update needs to be there before (federation/updates.ts). */
export async function measureBefore(sql: Sql) {
  const [copies, space] = await Promise.all([readBackups(sql), orNull(minioSpace())]);
  return { ...copies, space: space && space.total > 0 ? space : null };
}

/** What the backup containers wrote of their last copy (docker/backup/grafito-backup). */
async function readBackups(sql: Sql): Promise<NonNullable<Report["backups"]>> {
  const rows = await orNull(
    sql<{ key: string; value: string }>`
      select key, value from app_setting
      where key in ('backup_database', 'backup_files', 'backup_check')
    `,
  );
  const read = (key: string) => {
    try {
      const found = rows?.find((row) => row.key === key);
      return found ? JSON.parse(found.value) : null;
    } catch {
      return null;
    }
  };
  return {
    database: read("backup_database"),
    files: read("backup_files"),
    check: read("backup_check"),
  };
}
