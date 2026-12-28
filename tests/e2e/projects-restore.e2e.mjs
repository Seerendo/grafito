/**
 * A real backup of the projects, restored whole into another database and compared row by row.
 * Against the local test stack (project grafito-e2e). Not part of `npm test`. What to compare is
 * whatever the stack has, so run it after the other suites of projects, or after leaving some.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/projects-restore.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { member, query } from "./vault-harness.mjs";

const BACKUP = process.env.E2E_BACKUP ?? "grafito-e2e-backup-1";
const NAME = "grafito_restored";
const from = new URL(
  process.env.DATABASE_URL ?? "postgres://grafito:grafito@127.0.0.1:15432/grafito",
);
const to = new URL(from);
to.pathname = `/${NAME}`;
const copies = (...args) =>
  execFileSync("docker", ["exec", "-e", `PGDATABASE=${NAME}`, BACKUP, "grafito-backup", ...args], {
    encoding: "utf8",
  });

const org = randomUUID();
const project = randomUUID();
let restored;
let ana;

/** Every table of the projects, with how many rows it has and a digest of all of them. */
async function digest(ask) {
  const tables = await ask(
    `select table_name as name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE'
       and table_name ~ '^(project|work|desk)(_|$)' order by 1`,
  );
  const found = {};
  for (const { name } of tables) {
    const [row] = await ask(
      `select count(*)::int as rows, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as sum
       from "${name}" t`,
    );
    found[name] = `${row.rows} ${row.sum}`;
  }
  return found;
}

before(async () => {
  ana = await member("restore");
  await query("insert into app_org (id, name) values ($1, 'Restaurada')", [org]);
  await query(
    `insert into project (id, org_id, name, state_id, last_number, created_at, updated_at)
     values ($1, $2, 'Restaurado', 'project-active', 3, 0, 0)`,
    [project, org],
  );
  await query("insert into project_code (code, project_id, created_at) values ($1, $2, 0)", [
    `R${Date.now().toString(36).slice(-6).toUpperCase()}`,
    project,
  ]);
  await query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select $1, id, flow_id, 1 from work_type where id = 'task'`,
    [project],
  );
  await query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     values ($1, $1, 'integrante', $2, 0)`,
    [project, ana.userId],
  );
  await query(
    `insert into work_package (id, project_id, number, type_id, title, status_id, assignee_id,
       parent_id, start_date, end_date, created_at, updated_at)
     select $1 || '-' || n, $1, n, 'task', 'Tarea ' || n, 'status-new', $2,
       case when n > 1 then $1 || '-1' end, date '2027-01-04' + n, date '2027-01-05' + n, 0, 0
     from generate_series(1, 3) n`,
    [project, ana.userId],
  );
  await query(
    `insert into work_dependency (id, from_id, to_id, type, lag, lag_unit, created_at)
     values ($1, $1 || '-2', $1 || '-3', 'FS', 2, 'working', 0)`,
    [project],
  );
  await query(
    `insert into work_time_entry (id, project_id, package_id, user_id, spent_on, minutes, created_at,
       updated_at) values ($1, $1, $1 || '-2', $2, '2027-01-06', 90, 0, 0)`,
    [project, ana.userId],
  );
  await query(
    `insert into work_change (project_id, package_id, at, actor_id, actor_name, kind, version)
     values ($1, $1 || '-2', 0, $2, 'Ana', 'created', 1)`,
    [project, ana.userId],
  );
});
after(async () => {
  await restored?.end();
  await query(`drop database if exists ${NAME} with (force)`);
  await query("delete from work_time_entry where project_id = $1", [project]);
  await query("delete from work_package where project_id = $1", [project]);
  await query("delete from project where id = $1", [project]);
  await query("delete from app_org where id = $1", [org]);
  await query('delete from "user" where id = $1', [ana.userId]);
});

test("a copy restored in an empty database has every row of the projects", async () => {
  await query(`drop database if exists ${NAME} with (force)`);
  await query(`create database ${NAME}`);
  // Nothing writes between the copy and the comparison but the app's own rounds: up to three tries.
  for (let tries = 1; ; tries++) {
    const was = await digest(query);
    execFileSync("docker", ["exec", BACKUP, "grafito-backup", "now"]);
    const same = JSON.stringify(await digest(query)) === JSON.stringify(was);
    if (!same && tries < 3) continue;
    copies("restore-db");
    restored = new pg.Pool({ connectionString: to.href, max: 2 });
    const now = await digest(async (text, values) => (await restored.query(text, values)).rows);
    assert.ok(Object.keys(now).length > 40, "the tables are there");
    assert.deepEqual(now, was);
    return;
  }
});

test("who reaches what is the same, and the rules of the database came too", async () => {
  const both = async (text) => {
    const [here, there] = [await query(text), (await restored.query(text)).rows];
    assert.ok(here.length > 0);
    assert.deepEqual(there, here);
  };
  await both(`select u.id, a.project_id, a.level from "user" u
    cross join lateral project_access(u.id, false) a order by 1, 2`);
  await both(`select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relname ~ '^(project|work|desk)(_|$)' order by 1, 2`);
  await both(`select c.relname, k.conname, pg_get_constraintdef(k.oid) as is from pg_constraint k
    join pg_class c on c.oid = k.conrelid where c.relname ~ '^(project|work|desk)(_|$)'
    order by 1, 2`);
  await both(`select indexname, indexdef from pg_indexes
    where tablename ~ '^(project|work|desk)(_|$)' order by 1`);
});

test("the restored one goes on: its history cannot be changed and new things take new numbers", async () => {
  await assert.rejects(
    restored.query("update work_change set actor_name = 'Otra' where project_id = $1", [project]),
  );
  // The identity of the history goes on from where it was.
  const { rows } = await restored.query(
    `insert into work_change (project_id, at, actor_name, kind) values ($1, 1, 'Ana', 'updated')
     returning id > (select max(id) from work_change) as later`,
    [project],
  );
  assert.equal(rows[0].later, true);
});
