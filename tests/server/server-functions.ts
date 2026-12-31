import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import ts from "typescript";
import type { Sql } from "../../src/lib/db.ts";

/**
 * Runs the application's server functions as they are, on a database in memory with the real
 * migrations. Only what surrounds them is replaced: the RPC wrapper and its session (each call
 * says who makes it), the connection, sign-up and the directory. Import this file before loading
 * a `*.functions.ts` with `loadFunctions`.
 */

const root = new URL("../../", import.meta.url);

/** A day is its text, as in lib/db.ts. */
const OID_DATE = 1082;
const db = new PGlite({
  extensions: { pg_trgm },
  parsers: { [OID_DATE]: (value: string) => value },
});
for (const name of readdirSync(new URL("migrations/", root)).sort())
  if (name.endsWith(".sql"))
    await db.exec(readFileSync(new URL(`migrations/${name}`, root), "utf8"));

type Runs = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> };
type Work = (inner: Sql) => Promise<unknown>;

function client(on: Runs, transaction: (run: Work) => Promise<unknown>): Sql {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) =>
    query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    );
  return Object.assign(tag, { query, transaction }) as unknown as Sql;
}

/** As the application's own: a transaction that fails leaves nothing written. */
export const sql: Sql = client(db, (run) =>
  db.transaction((tx) => {
    const inner: Sql = client(tx, (more) => more(inner));
    return run(inner);
  }),
);

export const closeDatabase = () => db.close();
/** A migration once more, over what a test left written. */
export const migrateAgain = (text: string) => db.exec(text);

type DirectoryPerson = { uid: string; name: string; email: string; dn: string };
/** Who the directory (LDAP) knows, by login. */
export const directoryPeople = new Map<string, DirectoryPerson>();

async function signUp(body: { name: string; email: string }): Promise<void> {
  const id = randomUUID();
  await sql`insert into "user" (id, name, email, "emailVerified") values (${id}, ${body.name}, ${body.email}, false)`;
  await sql`
    insert into account (id, "accountId", "providerId", "userId", password, "updatedAt")
    values (${id}, ${id}, 'credential', ${id}, 'x', now())
  `;
}

(globalThis as Record<string, unknown>).__serverFunctions = {
  sql,
  signUp,
  findPerson: (uid: string) => directoryPeople.get(uid) ?? null,
};

const REPLACED: Record<string, string> = {
  "@tanstack/react-start": `
    export const createServerFn = () => {
      let parse = (input) => input;
      const builder = {
        middleware: () => builder,
        validator: (check) => ((parse = check), builder),
        handler: (run) => async ({ as, data, unread } = {}) =>
          run({ context: { userId: as }, data: unread ? data : parse(data) }),
      };
      return builder;
    };`,
  "@tanstack/react-start/server": `export const getRequest = () => new Request("http://x.test/");`,
  "@/lib/auth/middleware": `export const authMiddleware = {};`,
  "@/lib/db": `export const getSql = async () => globalThis.__serverFunctions.sql;`,
  "@/lib/auth/server": `
    export const getAuth = async () => ({
      api: { signUpEmail: ({ body }) => globalThis.__serverFunctions.signUp(body) },
    });
    export const invalidateAuth = () => {};`,
  "@/lib/auth/ldap.server": `
    export const findPerson = async (config, uid) => globalThis.__serverFunctions.findPerson(uid);
    export const testConnection = async () => ({ ok: false });
    export const searchPeople = async () => ({ people: [], more: false });
    export const ldapEmail = (person) => person.email;`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in REPLACED) return { url: `replaced:${specifier}`, shortCircuit: true };
    const local = specifier.startsWith("@/")
      ? new URL(`src/${specifier.slice(2)}`, root)
      : /^\.\.?\//.test(specifier) && context.parentURL?.startsWith(new URL("src/", root).href)
        ? new URL(specifier, context.parentURL)
        : null;
    // The bundler finds a file without its extension; Node does not.
    const found = local && ["", ".ts", ".tsx", "/index.ts"].map((end) => new URL(local.href + end));
    const file = found?.find((url) => /\.\w+$/.test(url.pathname) && existsSync(url));
    if (!file) return next(specifier, context);
    const name = `@/${file.href.slice(new URL("src/", root).href.length).replace(/\.tsx?$/, "")}`;
    // The same module may be asked for by its relative path.
    if (name in REPLACED) return { url: `replaced:${name}`, shortCircuit: true };
    return next(file.href, context);
  },
  load(url, context, next) {
    if (url.startsWith("replaced:"))
      return {
        format: "module",
        source: REPLACED[url.slice("replaced:".length)] ?? "",
        shortCircuit: true,
      };
    // The bundler takes a JSON file without saying what it is; Node asks for it.
    if (url === new URL("package.json", root).href)
      return {
        format: "module",
        source: `export const { version } = ${readFileSync(new URL(url), "utf8")}`,
        shortCircuit: true,
      };
    // Some files use syntax that Node cannot simply strip (parameter properties).
    if (url.startsWith(new URL("src/", root).href) && /\.tsx?$/.test(url)) {
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return next(url, context);
  },
});

type Answer = { ok: boolean; error?: string } & Record<string, any>;
/** `unread`: the data goes as it is, without its validator. */
type ServerFunction = (call: { as: string; data?: unknown; unread?: boolean }) => Promise<Answer>;

/** The functions of a file of `src/server`, each called with who calls it and its data. */
export async function loadFunctions(file: string): Promise<Record<string, ServerFunction>> {
  return import(new URL(`src/server/${file}`, root).href) as Promise<
    Record<string, ServerFunction>
  >;
}

/** An account with a live session, as the administration would have made it. */
export async function person(
  id: string,
  roleId: string | null,
  options: { source?: string } = {},
): Promise<void> {
  await sql`
    insert into "user" (id, name, email, "emailVerified", "twoFactorEnabled")
    values (${id}, ${id}, ${`${id}@x.test`}, true, true)
  `;
  await sql`
    insert into account (id, "accountId", "providerId", "userId", password, "updatedAt")
    values (${id}, ${id}, 'credential', ${id}, 'original', now())
  `;
  await sql`
    insert into "session" (id, "expiresAt", token, "updatedAt", "userId")
    values (${id}, now() + interval '1 hour', ${id}, now(), ${id})
  `;
  if (roleId)
    await sql`
      insert into app_user_role (user_id, role_id, login_name, source)
      values (${id}, ${roleId}, ${id}, ${options.source ?? "local"})
    `;
}
