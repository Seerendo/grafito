import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import type { Sql } from "../../src/lib/db.ts";

/**
 * Several people at once in the projects, on a real PostgreSQL: the one in memory of the other
 * tests has a single connection, and nobody ever waits for anybody. It makes a database of its own
 * in the server of GRAFITO_TEST_DATABASE_URL and drops it; without that address it is skipped.
 */
const server = process.env.GRAFITO_TEST_DATABASE_URL;

type Functions = Awaited<ReturnType<(typeof import("./server-functions.ts"))["loadFunctions"]>>;

describe("several people at once", { skip: !server && "without GRAFITO_TEST_DATABASE_URL" }, () => {
  const name = `grafito_together_${process.pid}_${Date.now().toString(36)}`;
  let pool: pg.Pool;
  let fn: Functions;
  let close: () => Promise<void>;

  const onServer = async (text: string) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    await client.query(text).finally(() => client.end());
  };
  const rows = async <T>(text: string, values: unknown[] = []) =>
    (await pool.query(text, values)).rows as T[];

  before(async () => {
    await onServer(`create database ${name}`);
    const address = new URL(server!);
    address.pathname = `/${name}`;
    pool = new pg.Pool({ connectionString: address.href, max: 30 });
    pg.types.setTypeParser(20, Number);
    pg.types.setTypeParser(1082, (value) => value);
    for (const file of readdirSync("migrations").sort())
      if (file.endsWith(".sql")) await pool.query(readFileSync(`migrations/${file}`, "utf8"));
    const client = (
      on: Pick<pg.Pool, "query">,
      transaction: (run: (inner: Sql) => Promise<unknown>) => Promise<unknown>,
    ): Sql => {
      const query = async (text: string, values: unknown[] = []) =>
        (await on.query(text, values)).rows;
      const tag = (strings: TemplateStringsArray, ...values: unknown[]) =>
        query(
          strings.reduce((text, part, index) => `${text}$${index}${part}`),
          values,
        );
      return Object.assign(tag, { query, transaction }) as unknown as Sql;
    };
    const sql = client(pool, async (run) => {
      const one = await pool.connect();
      try {
        await one.query("begin");
        const inner: Sql = client(one as never, (more) => more(inner));
        const done = await run(inner);
        await one.query("commit");
        return done;
      } catch (error) {
        await one.query("rollback");
        throw error;
      } finally {
        one.release();
      }
    });
    const bench = await import("./server-functions.ts");
    close = bench.closeDatabase;
    // From here on what is loaded asks this one.
    (globalThis as unknown as { __serverFunctions: { sql: Sql } }).__serverFunctions.sql = sql;
    fn = await bench.loadFunctions("projects.functions.ts");
    await pool.query("update app_plugin set enabled = true where id = 'proyectos'");
    await pool.query("insert into app_role (id, name) values ('jefe', 'Jefe')");
    await pool.query(`insert into app_role_permission (role_id, permission_key)
      values ('jefe', 'projects.use'), ('jefe', 'projects.create')`);
    await pool.query("insert into app_org (id, name) values ('o1', 'Central')");
    for (const [id, role] of [
      ["root", "admin"],
      ["ana", "jefe"],
      ["bea", "jefe"],
    ] as const) {
      await pool.query(
        `insert into "user" (id, name, email, "emailVerified", "twoFactorEnabled")
         values ($1, $1, $1 || '@x.test', true, true)`,
        [id],
      );
      await pool.query(
        `insert into "session" (id, "expiresAt", token, "updatedAt", "userId")
         values ($1, now() + interval '1 hour', $1, now(), $1)`,
        [id],
      );
      await pool.query(
        "insert into app_user_role (user_id, role_id, login_name) values ($1, $2, $1)",
        [id, role],
      );
      await pool.query("insert into app_org_member (org_id, user_id) values ('o1', $1)", [id]);
    }
  });
  after(async () => {
    await pool?.end();
    await close?.();
    await onServer(`drop database if exists ${name}`);
  });

  let codes = 0;
  const create = (as: string, more: Record<string, unknown> = {}) =>
    fn.projectCreate!({
      as,
      data: {
        name: "P",
        code: `C${(codes += 1)}`,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
        ...more,
      },
    });
  /** One that Ana and Bea run. */
  async function shared(): Promise<string> {
    const made = await create("ana");
    assert.equal(made.ok, true, made.error ?? "");
    const added = await fn.projectMemberAdd!({
      as: "ana",
      data: { id: made.id, kind: "user", subjectId: "bea", roleId: "direccion" },
    });
    assert.equal(added.ok, true, added.error ?? "");
    return made.id;
  }
  const memberId = async (id: string, who: string) =>
    (
      await rows<{ id: string }>(
        "select id from project_member where project_id = $1 and user_id = $2",
        [id, who],
      )
    )[0]!.id;
  const leave = async (as: string, id: string) =>
    fn.projectMemberSet!({ as, data: { id, memberId: await memberId(id, as), roleId: null } });
  const managed = async (id: string) =>
    (await rows<{ managed: boolean }>("select project_managed($1) as managed", [id]))[0]!.managed;
  const waits = async () => {
    for (let n = 0; n < 200; n += 1) {
      const [found] = await rows<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'",
        [name],
      );
      if (found!.n) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    assert.fail("nobody waited");
  };

  test("twenty want the same code: one gets it, and nothing is left of the rest", async () => {
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => create("ana", { code: "UNICO" })),
    );
    assert.equal(answers.filter((answer) => answer.ok).length, 1);
    assert.ok(answers.every((answer) => answer.ok || answer.code === "conflict"));
    assert.equal((await rows("select id from project where name = 'P'")).length, 1);
  });

  test("whoever is taken out while they wait does not come back in", async () => {
    const id = await shared();
    const other = await pool.connect();
    await other.query("begin");
    await other.query("select id from project where id = $1 for update", [id]);
    const tries = [
      fn.projectMemberAdd!({
        as: "bea",
        data: { id, kind: "org", subjectId: "o1", roleId: "direccion" },
      }),
      fn.projectUpdate!({ as: "bea", data: { id, version: 1, patch: { visibility: "org" } } }),
      fn.projectArchive!({ as: "bea", data: { id, archived: true } }),
    ];
    await waits();
    await other.query("delete from project_member where project_id = $1 and user_id = 'bea'", [id]);
    await other.query("commit");
    other.release();
    for (const answer of await Promise.all(tries)) assert.equal(answer.code, "missing");
  });

  test("the two who run it leave at once: one stays", async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await shared();
      const left = await Promise.all([leave("ana", id), leave("bea", id)]);
      assert.equal(left.filter((answer) => answer.ok).length, 1);
      assert.equal(await managed(id), true);
    }
  });

  test("a role loses its level while the other one who runs it leaves", async () => {
    for (let round = 0; round < 10; round += 1) {
      const role = await fn.projectRoleSave!({
        as: "root",
        data: { name: `Jefatura ${round}`, level: 3 },
      });
      const id = await shared();
      await pool.query(
        "update project_member set role_id = $1 where project_id = $2 and user_id = 'bea'",
        [role.id, id],
      );
      await Promise.all([
        fn.projectRoleSave!({
          as: "root",
          data: { id: role.id, name: `Jefatura ${round}`, level: 1 },
        }),
        leave("ana", id),
      ]);
      assert.equal(await managed(id), true, `round ${round}`);
    }
  });

  test("each inside the other at once: no circle, and nobody waits for ever", async () => {
    for (let round = 0; round < 10; round += 1) {
      const [one, two] = [await shared(), await shared()];
      const move = (id: string, parentId: string) =>
        fn.projectUpdate!({ as: "ana", data: { id, version: 1, patch: { parentId } } });
      const moved = await Promise.all([move(one, two), move(two, one)]);
      assert.equal(moved.filter((answer) => answer.ok).length, 1);
    }
  });

  test("nothing is made inside a project that is being archived", async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await shared();
      const [made, archived] = await Promise.all([
        create("ana", { parentId: id }),
        fn.projectArchive!({ as: "bea", data: { id, archived: true } }),
      ]);
      assert.equal(archived.ok, true);
      const [parent] = await rows<{ archived_at: number }>(
        "select archived_at from project where id = $1",
        [id],
      );
      if (!made.ok) continue;
      const [child] = await rows<{ created_at: number }>(
        "select created_at from project where id = $1",
        [made.id],
      );
      // Made before, which is as archiving one that already had it.
      assert.ok(child!.created_at <= parent!.archived_at);
    }
  });
});
