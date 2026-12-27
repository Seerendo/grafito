import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Sql } from "../../../src/lib/db.ts";
import { calendarFor, giveCalendar } from "../../../src/server/calendar.ts";
import * as hub from "../../../src/server/federation/hub.ts";
import { HubUnreachable, type Transport } from "../../../src/server/federation/hub-client.ts";
import { ensureIdentity } from "../../../src/server/federation/identity.ts";
import * as node from "../../../src/server/federation/node.ts";

/**
 * For the tests of the federation: a Hub and its nodes in one process, each with its own database and its own folder of
 * secrets. Whoever imports it gets a Hub made before its tests and removed after them.
 */

const root = mkdtempSync(join(tmpdir(), "grafito-trust-"));
export const actor = { id: "u1", name: "Ana" };
const open: PGlite[] = [];
let empty: Blob;

export const wrap = (db: PGlite, on: Pick<PGlite, "query"> = db, inside = false): Sql => {
  const query = async (text: string, values: unknown[] = []) => (await on.query(text, values)).rows;
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
      ),
    {
      query,
      transaction: (run: (sql: Sql) => Promise<unknown>): Promise<unknown> =>
        inside
          ? run(sql as unknown as Sql)
          : db.transaction((tx) => run(wrap(db, tx as unknown as PGlite, true))),
    },
  );
  return sql as unknown as Sql;
};

export type Site = { sql: Sql; dir: string; db: PGlite };

export async function site(name: string, from: Blob = empty): Promise<Site> {
  const db = new PGlite({ extensions: { pg_trgm }, loadDataDir: from });
  open.push(db);
  return { db, sql: wrap(db), dir: join(root, name) };
}

export let central: Site;
/** Everything that reaches the Hub. */
export const heard: string[] = [];
export const direct: Transport = async (_, path, message) => {
  heard.push(message);
  const reply = await hub.answerNode(central.sql, path.split("/").pop() as hub.Action, message, {
    dir: central.dir,
    holdMs: 0,
  });
  return { status: reply.status, body: JSON.stringify(reply.body) };
};
/** The same to another Hub, or to a copy of it. */
export const toHub =
  (sql: Sql, dir: string): Transport =>
  async (_, path, message) => {
    const action = path.split("/").pop() as hub.Action;
    const reply = await hub.answerNode(sql, action, message, { dir, holdMs: 0 });
    return { status: reply.status, body: JSON.stringify(reply.body) };
  };
export const down: Transport = async () => {
  throw new HubUnreachable("connection");
};

before(async () => {
  const db = new PGlite({ extensions: { pg_trgm } });
  for (const name of (await readdir("migrations")).filter((item) => item.endsWith(".sql")).sort())
    await db.exec(await readFile(`migrations/${name}`, "utf8"));
  empty = await db.dumpDataDir("none");
  await db.close();
  central = await site("hub");
  await ensureIdentity(central.sql, central.dir);
});
/** Those of a test end with it: each one takes some 100 MB, and a file opens dozens. */
afterEach(async () => {
  const ended = open.filter((db) => db !== central.db);
  open.splice(0, open.length, central.db);
  await Promise.all(ended.map((db) => db.close()));
});
after(async () => {
  await Promise.all(open.map((db) => db.close()));
  rmSync(root, { recursive: true, force: true });
});

export async function invite(hours = 24): Promise<string> {
  const made = await hub.createInvite(
    central.sql,
    actor,
    { label: "", url: "https://hub.test", hours },
    central.dir,
  );
  assert.ok(made.ok);
  return made.code;
}

export const enter = (at: Site, code: string, transport = direct) =>
  node.join(
    at.sql,
    actor,
    {
      code,
      name: "Sede",
      delegation: [
        { capability: "federation.users.read", approval: true },
        { capability: "federation.roles.manage", approval: false },
      ],
      allowPrivate: false,
      caPem: null,
    },
    { dir: at.dir, transport },
  );

/** What the bell was told, and what no level lets out (server/visits.ts has the real ones). */
export const rung: { kind: string; userId: string; actor: string; title: string }[] = [];
export const closedOut = new Set<string>();
export const readable = new Set<string>();
/** Who may not use the chat, and the conversations there are: `user/conversation`. */
export const mute = new Set<string>();
export const talking = new Set<string>();

/** What ends with a visit, without what is not in these databases (server/lease.ts). */
export const effects = {
  opened: async (_: Sql, items: readonly { targetId: string }[]) =>
    items.map((item) => !closedOut.has(item.targetId)),
  /** What the tests say that somebody reads: `user/share/doc`. */
  reads: async (_: Sql, userId: string, { share, doc }: { share: string; doc: string }) =>
    readable.has(`${userId}/${share}/${doc}`) ? share : null,
  tell: async (_: Sql, notice: (typeof rung)[number]) => {
    rung.push(notice);
  },
  talk: async (_: Sql, from: string, to: string) => {
    if (mute.has(from) || mute.has(to)) return null;
    const id = `talk-${from}-${to}`;
    talking.add(`${from}/${id}`).add(`${to}/${id}`);
    return id;
  },
  talks: async (_: Sql, userId: string, id: string) => talking.has(`${userId}/${id}`),
  /** The calendars are the real ones; only the permission to use them is of `mute`. */
  schedule: async (
    sql: Sql,
    from: string,
    to: string,
    { id, access }: { id: string; access: "read" | "edit" },
  ) =>
    mute.has(from) || mute.has(to)
      ? null
      : giveCalendar(sql, from, id, { id: to, access }).catch(() => null),
  schedules: async (sql: Sql, userId: string, id: string) =>
    calendarFor(sql, userId, id, "read").then(
      () => true,
      () => false,
    ),
  calls: async (_: Sql, userId: string) => !mute.has(userId),
  cut: async (sql: Sql, userId: string) => {
    await sql`delete from "session" where "userId" = ${userId}`;
    await sql`delete from app_lease where user_id = ${userId}`;
  },
};

/** One heartbeat, without waiting for its hour. */
export async function beat(
  at: Site,
  transport = direct,
  measure?: NonNullable<Parameters<typeof node.tend>[1]>["measure"],
  data?: string,
) {
  await at.sql`update federation_link set next_at = now(), lease_until = null`;
  await node.tend(at.sql, {
    dir: at.dir,
    transport,
    software: "1.2.3",
    data,
    measure,
    people: effects,
  });
  return (await node.showLink(at.sql))!;
}
export const idOf = async (at: Site) =>
  (await at.sql<{ instance_id: string }>`select instance_id from federation_self`)[0]!.instance_id;
export const seen = async (id: string) =>
  (await hub.listNodes(central.sql)).find((item) => item.id === id)!;
export const decide = (id: string, to: "active" | "suspended" | "revoked") =>
  hub.decide(central.sql, actor, id, to);

export async function linked(name: string) {
  const at = await site(name);
  assert.deepEqual(await enter(at, await invite()), { ok: true });
  const id = await idOf(at);
  assert.deepEqual(await decide(id, "active"), { ok: true });
  assert.equal((await beat(at)).state, "active");
  return { at, id };
}
