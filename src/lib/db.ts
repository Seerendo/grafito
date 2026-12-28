import { NewerData, pendingMigrations, refuseNewerData } from "../../scripts/migration-plan.mjs";

/** Which database backend is active. */
export type DbSource = "neon" | "pglite";

// `.env` is not injected into `process.env` by Vite (only `VITE_*` reaches the
// client). Load it for the server before choosing Postgres vs PGLite. Existing
// variables win, so Docker's environment is left alone. Missing file is fine.
if (typeof process !== "undefined" && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch {
    /* no .env in this environment */
  }
}

// An empty/whitespace DATABASE_URL (an easy misconfig in deploy UIs) must mean
// "unset" — otherwise production would silently run on the PGLite fallback.
const rawDatabaseUrl = typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
const databaseUrl = rawDatabaseUrl && rawDatabaseUrl.trim() ? rawDatabaseUrl : undefined;

/**
 * Active backend: real **Neon** when `DATABASE_URL` is set (deployed / configured
 * Docker), otherwise a local embedded **PGLite** (Postgres compiled to WASM) so
 * the app has a working database even with nothing configured — local dev
 * included. Swap in Neon later by just setting `DATABASE_URL`; no code changes.
 */
export const dbSource: DbSource = databaseUrl ? "neon" : "pglite";

/**
 * Minimal shared SQL surface, satisfied by both Neon and PGLite. Both the
 * tagged-template and `.query()` forms resolve to an array of row objects:
 *
 *   const sql = await getSql();
 *   const rows = await sql`select * from todos where id = ${id}`; // parameterized
 *   const rows2 = await sql.query("select * from todos where id = $1", [id]);
 */
export interface Sql {
  <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /**
   * Run several statements as one, all or none, on a connection of their own. Inside use only the
   * `Sql` received: waiting there for another connection can leave the pool without any.
   */
  transaction<T>(run: (sql: Sql) => Promise<T>): Promise<T>;
}

/**
 * Init state lives on globalThis as promises: dev HMR creates new instances of
 * this module, and two instances racing module-level state would open a second
 * pool or run two concurrent PGLite migration passes (whose duplicate
 * `_migrations` insert rejects — and would get memoized, poisoning every later
 * `getSql()`). A failed init clears its slot so the next call retries.
 */
const globalRef = globalThis as typeof globalThis & {
  __pgSqlPromise__?: Promise<Sql>;
  __pgliteInstance__?: Promise<import("@electric-sql/pglite").PGlite>;
  __pgliteMigrateChain__?: Promise<void>;
};

/**
 * Result-type parity: Postgres sends every value as text plus a type OID — the
 * JS value is the DRIVER's parsing choice, and pg and PGLite disagree (pg:
 * int8 -> string, date -> local-midnight Date; PGLite: int8 -> BigInt, which
 * JSON.stringify rejects, date -> UTC Date). Normalize both so preview and
 * production return identical, JSON-safe shapes:
 *   int8/bigint (incl. count(*)) -> number (past 2^53 loses precision — cast
 *                                   `::text` if you ever need huge integers)
 *   date                         -> 'YYYY-MM-DD' string
 *   interval                     -> Postgres interval text
 * numeric already comes back as a string on both (arbitrary precision).
 */
const OID_INT8 = 20;
const OID_DATE = 1082;
const OID_INTERVAL = 1186;
const identity = (v: string) => v;

type Run = <T>(text: string, params: unknown[], prepared?: boolean) => Promise<T[]>;

type Transact = <T>(run: (sql: Sql) => Promise<T>) => Promise<T>;

/** Wrap a query runner in the `Sql` surface. Without `transact`, it is already in a transaction. */
function toSql(run: Run, transact?: Transact): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    // Rebuild with $1, $2, … placeholders so values stay parameterized.
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    // Fixed SQL template text can use prepared statements; see createNeonSql.
    return run<T>(text, values, true);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    run<T>(text, params);
  sql.transaction = transact ?? ((inner) => inner(sql));
  return sql;
}

function migrationSources(): Record<string, string> {
  return import.meta.glob("/migrations/*.sql", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
}

function createNeonSql(): Promise<Sql> {
  globalRef.__pgSqlPromise__ ??= (async () => {
    // Regular Postgres driver: node-postgres (`pg`) — works directly with Neon's
    // pooled endpoint. One pool per process; warm serverless instances reuse it.
    const { Pool, types } = await import("pg");
    types.setTypeParser(OID_INT8, Number);
    types.setTypeParser(OID_DATE, identity);
    types.setTypeParser(OID_INTERVAL, identity);
    // Per-process connections default to fifteen plus five for Better Auth. All replicas must fit within Postgres max_connections.
    const poolSize = Number(process.env.GRAFITO_DB_POOL);
    const pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 8000,
      max: Number.isInteger(poolSize) && poolSize > 0 ? poolSize : 15,
    });
    // Its compiler starts by what the planner thinks a query costs, and takes longer (100 ms and
    // more) than any of these run. A pooler that does not keep it only loses this.
    pool.on("connect", (client) => {
      client.query("set jit = off").catch(() => undefined);
    });
    await applyPostgresMigrations(pool).catch(async (error: unknown) => {
      await pool.end().catch(() => undefined);
      throw error;
    });
    // Named prepared statements reuse plans per connection for fixed SQL templates. GRAFITO_DB_PREPARE=0 disables them for older transaction-mode poolers.
    const prepare = process.env.GRAFITO_DB_PREPARE !== "0";
    const { createHash } = await import("node:crypto");
    const names = new Map<string, string>();
    const nameOf = (text: string) => {
      let name = names.get(text);
      if (!name) {
        name = `g${createHash("sha1").update(text).digest("hex").slice(0, 20)}`;
        names.set(text, name);
      }
      return name;
    };
    const runner =
      (on: Pick<typeof pool, "query">): Run =>
      async <T>(text: string, params: unknown[], prepared = false) => {
        const res =
          prepared && prepare
            ? await on.query({ name: nameOf(text), text, values: params })
            : await on.query(text, params);
        return res.rows as T[];
      };
    return toSql(runner(pool), async (inner) => {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("begin");
        const result = await inner(toSql(runner(client as unknown as typeof pool)));
        await client.query("commit");
        return result;
      } catch (error) {
        // A connection that cannot even roll back is not given to anybody else.
        await client.query("rollback").catch((failed: Error) => (broken = failed));
        throw error;
      } finally {
        client.release(broken);
      }
    });
  })().catch((err) => {
    globalRef.__pgSqlPromise__ = undefined;
    throw err;
  });
  return globalRef.__pgSqlPromise__;
}

/** Same files as PGLite and `scripts/migrate.mjs`, applied before the first query. */
async function applyPostgresMigrations(pool: import("pg").Pool): Promise<void> {
  const client = await pool.connect();
  // Serialize migration startup across replicas with a connection-scoped lock released on completion or disconnect.
  await client.query("select pg_advisory_lock(hashtext('grafito:migrations'))");
  try {
    await client.query(
      "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const doneRows = await client.query<{ name: string }>("select name from _migrations");
    const done = doneRows.rows.map((row) => row.name);
    const migrations = migrationSources();
    refuseNewerData(Object.keys(migrations), done);
    for (const { name, path } of pendingMigrations(Object.keys(migrations), done)) {
      try {
        await client.query("BEGIN");
        await client.query(migrations[path] ?? "");
        await client.query("insert into _migrations (name) values ($1)", [name]);
        await client.query("COMMIT");
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          /* the connection may already be dead */
        }
        console.error(`[db] no se pudo aplicar ${name}:`, err);
        throw err;
      }
    }
  } finally {
    await client
      .query("select pg_advisory_unlock(hashtext('grafito:migrations'))")
      .catch(() => undefined);
    client.release();
  }
}

async function createPgliteSql(): Promise<Sql> {
  // Embedded Postgres, imported on demand so it never loads on the Neon path.
  // One instance per process, shared across HMR. In development the files live
  // in `.data/pglite`, so the administrator created on first launch is still
  // there after a restart. Production without DATABASE_URL stays in memory:
  // serverless disks are not a database.
  globalRef.__pgliteInstance__ ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    // Trigram search indexes from migrations/0019_vault_indexes.sql.
    const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
    const dataDir = process.env.NODE_ENV === "production" ? undefined : ".data/pglite";
    if (dataDir) {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(dataDir, { recursive: true });
    }
    const pg = new PGlite({
      dataDir,
      extensions: { pg_trgm },
      parsers: {
        [OID_INT8]: Number,
        [OID_DATE]: identity,
        [OID_INTERVAL]: identity,
      },
    });
    await pg.waitReady;
    await pg.exec(
      "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    return pg;
  })().catch((err) => {
    globalRef.__pgliteInstance__ = undefined;
    throw err;
  });
  const pg = await globalRef.__pgliteInstance__;

  // Apply migrations/ (the single schema source) so preview matches production.
  // SQL is inlined by the bundler via import.meta.glob (no runtime fs); applied
  // files are tracked in _migrations. The glob does not descend, so the opt-in
  // auth schema under migrations/auth/ stays out. Runs once per module instance
  // — so an HMR reload after adding a migration file applies it live — with
  // passes serialized on a global chain so concurrent callers never
  // double-apply.
  const migrate = async (): Promise<void> => {
    const migrations = migrationSources();
    const doneRows = await pg.query<{ name: string }>("select name from _migrations");
    const done = doneRows.rows.map((r) => r.name);
    refuseNewerData(Object.keys(migrations), done);
    for (const { name, path } of pendingMigrations(Object.keys(migrations), done)) {
      // Apply + record atomically (parity with scripts/migrate.mjs) so a failed
      // statement can't leave a file half-applied but untracked.
      await pg.transaction(async (tx) => {
        await tx.exec(migrations[path]);
        await tx.query("insert into _migrations (name) values ($1)", [name]);
      });
    }
  };
  const pass = (globalRef.__pgliteMigrateChain__ ?? Promise.resolve())
    .catch(() => undefined) // an earlier failed pass must not wedge the chain
    .then(migrate);
  globalRef.__pgliteMigrateChain__ = pass;
  await pass;

  const runner =
    (on: Pick<typeof pg, "query">): Run =>
    async <T>(text: string, params: unknown[]) =>
      (await on.query<T>(text, params)).rows;
  return toSql(runner(pg), (inner) => pg.transaction((tx) => inner(toSql(runner(tx)))));
}

let sqlPromise: Promise<Sql> | null = null;

async function createSql(): Promise<Sql> {
  if (typeof window !== "undefined") {
    throw new Error(
      "@/lib/db is server-only — call getSql() from a createServerFn handler " +
        "or a server route loader, never from client code.",
    );
  }
  return dbSource === "neon" ? createNeonSql() : createPgliteSql();
}

/**
 * Get the shared, **server-only** SQL client. Neon when `DATABASE_URL` is set,
 * otherwise the local PGLite fallback. Memoized — safe to call per request.
 *
 * Schema comes from `migrations/*.sql`, auto-applied before the first query on
 * both backends — define tables there, never inline in server functions.
 */
export function getSql(): Promise<Sql> {
  sqlPromise ??= createSql().catch((err) => {
    sqlPromise = null; // don't memoize failures — let the next call retry
    throw err;
  });
  return sqlPromise;
}

/**
 * The shared PGLite instance (preview only), with `migrations/*.sql` applied.
 * Lets Better Auth persist to the SAME embedded DB as app data in preview (via a
 * Kysely dialect). Throws when `DATABASE_URL` is set (that path uses Neon).
 */
export async function getPglite(): Promise<import("@electric-sql/pglite").PGlite> {
  if (dbSource !== "pglite") {
    throw new Error("getPglite() is only available on the PGLite fallback (no DATABASE_URL)");
  }
  await getSql();
  const pg = await globalRef.__pgliteInstance__;
  if (!pg) throw new Error("PGLite instance failed to initialize");
  return pg;
}

/**
 * Finish DB bootstrap before the server handles traffic.
 *
 * Opens PGLite or Postgres and applies `migrations/*.sql` before the first
 * query. Idempotent. Vite `configureServer` awaits this at dev startup.
 */
export function ensureDbReady(): Promise<void> {
  return getSql().then(() => undefined);
}

// Server-only eager start: open the database as soon as this module loads in
// Node, including Postgres when DATABASE_URL is set (migrations included).
// Client bundles never hit this path (`getSql` throws in the browser).
const globalBoot = globalThis as typeof globalThis & {
  __pgBootstrapPromise__?: Promise<void>;
};
if (typeof window === "undefined") {
  globalBoot.__pgBootstrapPromise__ ??= ensureDbReady().catch((err) => {
    globalBoot.__pgBootstrapPromise__ = undefined;
    console.error(
      "[db] no se pudo preparar la base:",
      err instanceof NewerData ? err.message : err,
    );
    throw err;
  });
}
