import { randomUUID } from "node:crypto";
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
  let work: Functions;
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
    work = await bench.loadFunctions("packages.functions.ts");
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

  const add = async (projectId: string, more: Record<string, unknown> = {}) => {
    const made = await work.packageCreate!({
      as: "ana",
      data: { projectId, typeId: "task", title: "T", ...more },
    });
    assert.equal(made.ok, true, made.error ?? "");
    return made.id as string;
  };

  test("forty packages at once: their numbers are one to forty", async () => {
    const id = await shared();
    await Promise.all(Array.from({ length: 40 }, () => add(id)));
    const numbers = await rows<{ number: number }>(
      "select number from work_package where project_id = $1 order by number",
      [id],
    );
    assert.deepEqual(
      numbers.map((row) => Number(row.number)),
      Array.from({ length: 40 }, (_, n) => n + 1),
    );
  });

  test("the same package sent ten times at once with its id: it is made once", async () => {
    const project = (await create("ana")).id as string;
    const query = await rows<{ id: string }>("select gen_random_uuid()::text as id");
    const id = query[0]!.id;
    const { createPackage } = (await (
      await import("./server-functions.ts")
    ).loadFunctions("projects/packages.ts")) as never as {
      createPackage: (...args: unknown[]) => Promise<{ ref: string; again?: boolean }>;
    };
    const { sql } = (globalThis as unknown as { __serverFunctions: { sql: Sql } })
      .__serverFunctions;
    const actor = { id: "ana", name: "Ana" };
    const made = await Promise.all(
      Array.from({ length: 10 }, () =>
        createPackage(sql, actor, { id, projectId: project, typeId: "task", title: "Una" }),
      ),
    );
    assert.equal(new Set(made.map((one) => one.ref)).size, 1);
    assert.equal(made.filter((one) => !one.again).length, 1);
    const kept = await rows("select last_number::int as n from project where id = $1", [project]);
    assert.deepEqual(kept, [{ n: 1 }]);
  });

  test("a field each at once: all stand, and of one field only the first", async () => {
    const one = await add(await shared());
    const change = (patch: Record<string, unknown>) =>
      work.packageUpdate!({ as: "bea", data: { id: one, version: 1, patch } });
    const apart = await Promise.all([
      change({ title: "Otro" }),
      change({ description: "Texto" }),
      change({ labels: ["a"] }),
      change({ deadline: "2027-01-01" }),
    ]);
    assert.ok(apart.every((answer) => answer.ok));
    const same = await Promise.all(
      Array.from({ length: 8 }, (_, n) => change({ acceptance: `Criterio ${n}` })),
    );
    assert.equal(same.filter((answer) => answer.ok).length, 1);
    const [left] = await rows<{ version: number; told: number }>(
      `select version, (select count(*)::int from work_change where package_id = w.id) as told
       from work_package w where id = $1`,
      [one],
    );
    assert.deepEqual([left!.version, Number(left!.told)], [6, 6]);
  });

  test("two packages, each inside the other at once: no circle", async () => {
    const id = await shared();
    for (let round = 0; round < 10; round += 1) {
      const [one, two] = [await add(id), await add(id)];
      const put = (which: string, parentId: string) =>
        work.packageUpdate!({ as: "ana", data: { id: which, version: 1, patch: { parentId } } });
      const answers = await Promise.all([put(one, two), put(two, one)]);
      assert.equal(answers.filter((answer) => answer.ok).length, 1);
    }
  });

  test("carried from one project to another and back while many edit and tie them: none is cut", async () => {
    const places = [await shared(), await shared()];
    const ids = await Promise.all(Array.from({ length: 5 }, () => add(places[0]!)));
    for (let round = 0; round < 30; round += 1) {
      const answers = (await Promise.all([
        ...ids.map((id) =>
          work.packageMove!({ as: "ana", data: { id, projectId: places[(round + 1) % 2]! } }),
        ),
        ...ids.map((id) =>
          work.packageUpdate!({
            as: "bea",
            data: { id, version: 1, patch: { description: `${round}` } },
          }),
        ),
        ...ids.map((id, n) =>
          work.packageRelate!({
            as: "ana",
            data: { id, kind: "relates", back: false, otherId: ids[(n + 1) % ids.length]! },
          }),
        ),
      ])) as { ok: boolean; code?: string }[];
      for (const answer of answers) assert.notEqual(answer.code, "failed", `round ${round}`);
    }
  });

  test("moved while an edit waits for it, with another move behind: the edit keeps nothing of before", async () => {
    const [low, high] = [await shared(), await shared()].sort() as [string, string];
    const one = await add(high);
    const [first, second] = [await pool.connect(), await pool.connect()];
    const both = "select id from project where id in ($1, $2) order by id for update";
    const waiting = async (count: number) => {
      for (let tries = 0; tries < 200; tries += 1) {
        const [found] = await rows<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (found!.n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail("nobody waited");
    };
    try {
      await first.query("begin");
      await first.query(both, [low, high]);
      await first.query("update work_package set project_id = $1, number = 900 where id = $2", [
        low,
        one,
      ]);
      const edit = work.packageUpdate!({
        as: "ana",
        data: { id: one, version: 1, patch: { title: "X" } },
      });
      await waiting(1);
      await second.query("begin");
      const other = second.query(both, [low, high]);
      await waiting(2);
      await first.query("commit");
      await other;
      await second.query("commit");
      const answer = await edit;
      assert.equal(answer.ok, true, answer.error ?? "");
    } finally {
      first.release();
      second.release();
    }
  });

  test("one goes to the trash while what is inside it moves, goes too or is tied to others", async () => {
    const id = await shared();
    for (let round = 0; round < 15; round += 1) {
      const [top, free] = [await add(id), await add(id)];
      const inside = await Promise.all([add(id, { parentId: top }), add(id, { parentId: top })]);
      const answers = (await Promise.all([
        work.packageTrash!({ as: "ana", data: { id: top, inside: round % 2 ? "with" : "up" } }),
        work.packageTrash!({ as: "ana", data: { id: inside[0]!, inside: "with" } }),
        work.packageUpdate!({
          as: "ana",
          data: { id: inside[1]!, version: 1, patch: { parentId: free } },
        }),
        work.packageRelate!({
          as: "ana",
          data: { id: inside[0]!, kind: "blocks", back: false, otherId: free },
        }),
        work.packageRelate!({
          as: "ana",
          data: { id: free, kind: "blocks", back: false, otherId: inside[0]! },
        }),
        add(id),
      ])) as { ok: boolean; code?: string }[];
      // Some come late, and are told why; none is cut because two waited for each other.
      for (const answer of answers.slice(0, 5)) assert.notEqual(answer.code, "failed");
    }
  });

  test("moved while it is edited and while others go the other way: nothing is lost", async () => {
    const [here, there] = [await shared(), await shared()];
    for (let round = 0; round < 10; round += 1) {
      const [one, two] = [await add(here), await add(there)];
      const answers = await Promise.all([
        work.packageMove!({ as: "ana", data: { id: one, projectId: there } }),
        work.packageMove!({ as: "ana", data: { id: two, projectId: here } }),
        work.packageUpdate!({ as: "bea", data: { id: one, version: 1, patch: { title: "X" } } }),
        work.packageStep!({ as: "bea", data: { id: two, version: 1, transition: "start" } }),
        add(here),
      ]);
      for (const answer of answers.slice(0, 4) as { ok: boolean; error?: string }[])
        assert.equal(answer.ok, true, answer.error ?? "");
      const [now] = await rows<{ project_id: string; title: string }>(
        "select project_id, title from work_package where id = $1",
        [one],
      );
      assert.deepEqual([now!.project_id, now!.title], [there, "X"]);
    }
    const [stray] = await rows<{ n: number }>(`
      select count(*)::int as n from work_package w where w.version <> (select count(*)
        from work_change c where c.package_id = w.id and c.version is not null)`);
    assert.equal(Number(stray!.n), 0);
  });

  test("the two last votes at once: both count, and the step is made once", async () => {
    const id = await shared();
    await rows(`insert into work_flow (id, name) values ('votes', 'Votes')`);
    await rows(
      `insert into work_flow_version (flow_id, number, state, definition, created_at)
       values ('votes', 1, 'published', $1::jsonb, 1)`,
      [
        JSON.stringify({
          start: "status-new",
          statuses: ["status-new", "status-done"],
          transitions: [
            {
              id: "end",
              name: "Acabar",
              from: ["status-new"],
              to: "status-done",
              approval: { votes: 2, roles: ["direccion"], people: [] },
            },
          ],
        }),
      ],
    );
    await rows("update project_type set flow_id = 'votes' where project_id = $1", [id]);
    const added = await fn.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "root", roleId: "direccion" },
    });
    assert.equal(added.ok, true, added.error ?? "");
    for (let round = 0; round < 5; round += 1) {
      const made = await work.packageCreate!({
        as: "root",
        data: { projectId: id, typeId: "task", title: "x" },
      });
      const asked = await work.packageStep!({
        as: "root",
        data: { id: made.id, version: 1, transition: "end" },
      });
      assert.equal(asked.waiting, true, asked.error ?? "");
      const [waiting] = await rows<{ id: string }>(
        "select id from work_approval where package_id = $1",
        [made.id],
      );
      const vote = (as: string) =>
        work.packageVote!({ as, data: { id: made.id, approvalId: waiting!.id, approves: true } });
      const votes = await Promise.all([vote("ana"), vote("bea"), vote("ana")]);
      assert.equal(votes.filter((one) => one.ok).length, 2);
      assert.equal(votes.filter((one) => one.ended === "approved").length, 1);
      const moves = await rows(
        "select 1 from work_change where package_id = $1 and kind = 'moved-state'",
        [made.id],
      );
      assert.equal(moves.length, 1);
    }
  });

  test("a flow changes while many make packages and move them: none in a state it has not", async () => {
    const id = await shared();
    const made = await Promise.all(
      Array.from({ length: 12 }, () =>
        work.packageCreate!({ as: "ana", data: { projectId: id, typeId: "bug", title: "x" } }),
      ),
    );
    await rows(`insert into work_flow (id, name) values ('short', 'Short')`);
    await rows(
      `insert into work_flow_version (flow_id, number, state, definition, created_at)
       values ('short', 1, 'published', $1::jsonb, 1)`,
      [
        JSON.stringify({
          start: "status-review",
          statuses: ["status-review", "status-done"],
          transitions: [
            { id: "finish", name: "Acabar", from: ["status-review"], to: "status-done" },
          ],
        }),
      ],
    );
    await rows("update work_type set flow_id = 'short' where id = 'bug'");
    const setup = await (
      await import("./server-functions.ts")
    ).loadFunctions("work-setup.functions.ts");
    const map = { "status-new": "status-review", "status-doing": "status-review" };
    const answers = await Promise.all([
      ...made.map((one, index) =>
        work.packageStep!({
          as: index % 2 ? "ana" : "bea",
          data: { id: one.id, version: 1, transition: "start" },
        }),
      ),
      setup.flowMove!({
        as: "ana",
        data: { projectId: id, typeId: "bug", flowId: "short", number: 1, map },
      }),
      ...Array.from({ length: 8 }, () =>
        work.packageCreate!({ as: "bea", data: { projectId: id, typeId: "bug", title: "y" } }),
      ),
    ]);
    assert.ok(answers.every((one) => one.code !== "failed"));
    assert.equal(answers[12]!.ok, true, answers[12]!.error ?? "");
    const states = await rows<{ status_id: string; n: number }>(
      "select status_id, count(*) as n from work_package where project_id = $1 group by 1",
      [id],
    );
    assert.deepEqual(states, [{ status_id: "status-review", n: 20 }]);
  });

  describe("the plan", () => {
    let plans: Functions;
    const change = (projectId: string, data: Record<string, unknown>, as = "ana") =>
      plans.planChange!({ as, data: { projectId, ...data } }) as Promise<any>;
    const after1 = (from: string, to: string) => ({ from, to, type: "FS" });
    const pack = async (projectId: string, title: string, more = {}) =>
      (
        (await work.packageCreate!({
          as: "ana",
          data: {
            projectId,
            typeId: "task",
            title,
            scheduleMode: "auto",
            durationDays: 1,
            ...more,
          },
        })) as unknown as { id: string }
      ).id;
    /** Ask and accept, again while somebody else gets in between. */
    const accept = async (projectId: string, data: Record<string, unknown>, as = "ana") => {
      let answer = await change(projectId, data, as);
      for (let tries = 0; answer.ok && answer.state === "preview" && tries < 30; tries += 1)
        answer = await change(projectId, { ...data, accept: answer.preview.fingerprint }, as);
      return answer;
    };
    before(async () => {
      plans = await (await import("./server-functions.ts")).loadFunctions("planning.functions.ts");
      const day = [[480, 960]];
      await pool.query(
        `insert into work_calendar (id, scope, week, time_zone, updated_at)
         values ('c', 'instance', $1, 'UTC', 1)`,
        [JSON.stringify([day, day, day, day, day, [], []])],
      );
    });

    test("two close a circle at once, in one project and across two: only one gets in", async () => {
      for (let round = 0; round < 6; round += 1) {
        const one = (await create("ana")).id as string;
        const two = round % 2 ? one : ((await create("ana")).id as string);
        const [a, b] = [await pack(one, "A"), await pack(two, "B")];
        const answers = await Promise.all([
          accept(two, { link: [after1(a, b)] }),
          accept(one, { link: [after1(b, a)] }),
        ]);
        assert.equal(answers.filter((one) => one.ok).length, 1, JSON.stringify(answers));
        const kept = await rows(
          "select 1 from work_dependency where from_id in ($1, $2) and to_id in ($1, $2)",
          [a, b],
        );
        assert.equal(kept.length, 1);
      }
    });

    test("planned while others edit, make, move and close: nobody waits for ever, and it ends planned", async () => {
      const id = (await create("ana")).id as string;
      const other = (await create("ana")).id as string;
      const line: string[] = [];
      for (let at = 0; at < 12; at += 1) line.push(await pack(id, `P${at}`));
      const link = line.slice(1).map((to, at) => after1(line[at]!, to));
      assert.equal((await accept(id, { link })).state, "done");
      const versions = async (one: string) =>
        (
          await rows<{ version: number }>("select version from work_package where id = $1", [one])
        )[0]!.version;
      const edit = async (one: string, patch: Record<string, unknown>) =>
        work.packageUpdate!({ as: "ana", data: { id: one, version: await versions(one), patch } });
      const answers = (await Promise.all([
        ...line.map((one, at) => edit(one, { description: `Texto ${at}` })),
        ...[3, 5, 7].map(async (at) =>
          accept(id, {
            items: [
              { id: line[at], version: await versions(line[at]!), patch: { durationDays: 4 } },
            ],
          }),
        ),
        accept(id, { replan: true }),
        edit(line[11]!, { parentId: line[0] }),
        ...Array.from({ length: 5 }, (_, at) => pack(id, `Nuevo ${at}`)),
        work.packageMove!({ as: "ana", data: { id: line[10], projectId: other } }),
      ])) as any[];
      for (const answer of answers)
        if (typeof answer !== "string" && !answer.ok)
          assert.match(answer.error, /mientras lo editabas|círculo|prueba otra vez/);
      assert.equal((await accept(id, { replan: true })).state, "done");
      const { plan } = (await plans.planRead!({ as: "ana", data: { projectId: id } })) as any;
      assert.equal(plan.pending, 0);
      const wrong = await rows(
        `select 1 from work_dependency d join work_package a on a.id = d.from_id
         join work_package b on b.id = d.to_id where b.project_id = $1 and b.start_date <= a.end_date`,
        [id],
      );
      assert.equal(wrong.length, 0);
    });

    test("hours logged at once: one sent twice is written once, and a day has 24 h", async () => {
      const times = await (
        await import("./server-functions.ts")
      ).loadFunctions("time.functions.ts");
      const project = (await create("ana")).id as string;
      const two = [await pack(project, "Una"), await pack(project, "Otra")];
      const day = new Date().toISOString().slice(0, 10);
      const add = (id: string, at: number) =>
        times.timeAdd!({ as: "ana", data: { id, packageId: two[at % 2], day, minutes: 300 } });
      const once = randomUUID();
      const same = await Promise.all(Array.from({ length: 5 }, () => add(once, 0)));
      assert.ok(
        same.every((answer) => answer.ok),
        same.find((answer) => !answer.ok)?.error ?? "",
      );
      const more = await Promise.all(Array.from({ length: 8 }, (_, at) => add(randomUUID(), at)));
      // 1,440 minutes are four of 300 and what is left does not fit another: one was there already.
      assert.equal(more.filter((answer) => answer.ok).length, 3);
      const [sum] = await rows<{ n: number; minutes: number }>(
        `select count(*)::int as n, sum(minutes)::int as minutes from work_time_entry t
         join work_package w on w.id = t.package_id where w.project_id = $1`,
        [project],
      );
      assert.deepEqual(sum, { n: 4, minutes: 1200 });
    });

    test("sprints at once: one is under way, and none keeps what is open when it ends", async () => {
      const sprints = await (
        await import("./server-functions.ts")
      ).loadFunctions("sprints.functions.ts");
      const project = (await create("ana")).id as string;
      const day = (more: number) =>
        new Date(Date.now() + more * 86_400_000).toISOString().slice(0, 10);
      const sprint = async (name: string) => {
        const answer = await sprints.sprintSave!({
          as: "ana",
          data: {
            projectId: project,
            name,
            goal: "",
            startDate: day(0),
            endDate: day(9),
            capacityPoints: null,
          },
        });
        assert.ok(answer.ok, answer.error ?? "");
      };
      await sprint("Uno");
      await sprint("Dos");
      const both = await rows<{ id: string; version: number }>(
        "select id, version from project_sprint where project_id = $1 order by name",
        [project],
      );
      const started = await Promise.all(
        both.map(({ id, version }) =>
          sprints.sprintStart!({ as: "ana", data: { id, version: Number(version) } }),
        ),
      );
      assert.equal(started.filter((answer) => answer.ok).length, 1);
      const [active] = await rows<{ id: string; version: number }>(
        "select id, version from project_sprint where project_id = $1 and state = 'active'",
        [project],
      );
      const other = both.find((one) => one.id !== active!.id)!;
      const packages = await Promise.all(
        Array.from({ length: 6 }, (_, at) => pack(project, `Paquete ${at}`)),
      );
      await rows("update work_package set sprint_id = $1 where id = any($2)", [
        active!.id,
        packages.slice(0, 3),
      ]);
      // Three more go in while it ends: in time and taken along with the rest, or refused.
      const [ended, ...entered] = (await Promise.all([
        sprints.sprintEnd!({
          as: "ana",
          data: { id: active!.id, version: Number(active!.version), to: other.id },
        }),
        ...packages.slice(3).map((id) =>
          work.packageUpdate!({
            as: "ana",
            data: { id, version: 1, patch: { sprintId: active!.id } },
          }),
        ),
      ])) as any[];
      assert.ok(ended.ok, ended.error ?? "");
      for (const answer of entered)
        if (!answer.ok) assert.match(answer.error, /ya terminó|mientras lo editabas/);
      const kept = await rows("select 1 from work_package where sprint_id = $1", [active!.id]);
      assert.equal(kept.length, 0);
      const taken = await rows("select 1 from work_package where sprint_id = $1", [other.id]);
      assert.equal(taken.length, 3 + entered.filter((answer) => answer.ok).length);
    });

    test("rules while many edit, with three servers at the events: each one once, and none is lost", async () => {
      const load = (await import("./server-functions.ts")).loadFunctions;
      const rules = await load("rules.functions.ts");
      const engine = (await load("projects/rules.ts")) as never as {
        runEvents: (on: Sql) => Promise<number>;
      };
      const { sql } = (globalThis as unknown as { __serverFunctions: { sql: Sql } })
        .__serverFunctions;
      const project = (await create("ana")).id as string;
      const saved = await rules.ruleSave!({
        as: "ana",
        data: {
          projectId: project,
          name: "Marca",
          rule: {
            trigger: { on: "changed", fields: ["title"] },
            where: [],
            actions: [
              { do: "label", label: "visto" },
              { do: "create", typeId: "task", title: "Repasar", inside: true },
              { do: "comment", text: "Visto." },
            ],
          },
        },
      });
      assert.ok(saved.ok, saved.error ?? "");
      const on = await rules.ruleSwitch!({ as: "ana", data: { id: saved.id, on: true } });
      assert.ok(on.ok, on.error ?? "");
      const packages = await Promise.all(
        Array.from({ length: 12 }, (_, at) => pack(project, `Paquete ${at}`)),
      );
      const edits = Promise.all(
        packages.map((id) =>
          work.packageUpdate!({ as: "ana", data: { id, version: 1, patch: { title: "Otro" } } }),
        ),
      );
      const look = async () => {
        for (let times = 0; times < 6; times += 1) {
          await engine.runEvents(sql);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      };
      const [answers] = await Promise.all([edits, look(), look(), look()]);
      const edited = answers.filter((answer: any) => answer.ok).length;
      assert.ok(edited > 0);
      // What clashed with somebody waits a minute: here, no longer.
      for (let times = 0; times < 5; times += 1) {
        await rows("update work_event set run_after = 0 where project_id = $1", [project]);
        await engine.runEvents(sql);
      }
      const count = async (text: string) => (await rows(text, [project])).length;
      assert.equal(await count("select 1 from work_event where project_id = $1"), 0);
      assert.equal(
        await count(
          `select 1 from work_rule_run o join work_rule r on r.id = o.rule_id
           where r.project_id = $1 and o.state = 'done'`,
        ),
        edited,
      );
      assert.equal(
        await count(
          "select 1 from work_package where project_id = $1 and parent_id is not null and title = 'Repasar'",
        ),
        edited,
      );
      assert.equal(
        await count(
          `select 1 from work_comment m join work_package w on w.id = m.package_id
           where w.project_id = $1`,
        ),
        edited,
      );
    });
  });
});
