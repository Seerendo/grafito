/**
 * Load on Projects & Tracker (docs/PROJECTS-ENGINE.md, 8): many projects with their packages,
 * hours, links and history, and many people asking at once. Not part of `npm test`.
 *
 * As load.mjs, it only runs on a database whose name ends in «_load», with an app of its own.
 *
 *   node tests/e2e/projects-load.mjs seed   LOAD_PEOPLE=1000 LOAD_PROJECTS=100 LOAD_PACKAGES=100000
 *   node tests/e2e/projects-load.mjs run    LOAD_URL=http://127.0.0.1:18081 LOAD_CLIENTS=10,100
 *                                           LOAD_SECONDS=10 LOAD_ONLY=mine,mix
 *
 * One project in ten is ten times as large as the others. Each has twenty people, and one person
 * in a hundred is in all of them.
 */
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { client, fill, measure, pool } from "./load-tools.mjs";

const PEOPLE = Number(process.env.LOAD_PEOPLE ?? 1000);
const PROJECTS = Number(process.env.LOAD_PROJECTS ?? 100);
const PACKAGES = Number(process.env.LOAD_PACKAGES ?? 100_000);
const LARGE = 10;
/** The packages of a common project; one in ten has `LARGE` times as many. */
const EACH = Math.ceil(PACKAGES / (PROJECTS * (0.9 + 0.1 * LARGE)));
const sizeOf = (project) => (project % 10 === 1 ? EACH * LARGE : EACH);
const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;
const dayKey = (shift) => new Date(today + shift * DAY).toISOString().slice(0, 10);
const person = (index) => `pload-${String(index).padStart(6, "0")}`;
const tokenOf = (index) =>
  `gft_${createHash("sha256").update(`project token ${index}`).digest("base64url")}`;
const { mcp, rest, close } = client(tokenOf);

/** The people of a project, as SQL: the one at place `n` of twenty. */
const memberOf = (project, n) =>
  `'pload-' || lpad((((${project}) * 7 + (${n}) * 13) % ${PEOPLE} + 1)::text, 6, '0')`;

async function seed() {
  await fill(
    "people",
    PEOPLE,
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     select 'pload-' || lpad(i::text, 6, '0'), 'Persona ' || i, 'pload' || i || '@grafito.app',
       false, now(), now()
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await pool.query(
    `insert into app_role (id, name) values ('pload', 'Carga de proyectos') on conflict do nothing`,
  );
  await pool.query(
    `insert into app_role_permission (role_id, permission_key)
     select 'pload', permission_key from app_role_permission where role_id = 'miembro'
     union select 'pload', 'projects.use' on conflict do nothing`,
  );
  await pool.query(
    `insert into app_user_role (user_id, role_id, login_name)
     select id, 'pload', id from "user" where id like 'pload-%' on conflict do nothing`,
  );
  await pool.query("update app_plugin set enabled = true where id = 'proyectos'");
  await pool.query(
    "insert into app_org (id, name) values ('pload', 'Carga') on conflict do nothing",
  );
  await pool.query(
    `insert into app_org_member (org_id, user_id)
     select 'pload', id from "user" where id like 'pload-%' on conflict do nothing`,
  );
  await pool.query(
    `insert into work_calendar (id, scope, week, time_zone, updated_at)
     select 'pload', 'instance', $1::jsonb, 'UTC', 0
     where not exists (select 1 from work_calendar where scope = 'instance')`,
    [JSON.stringify([...Array(5).fill([[480, 960]]), [], []])],
  );
  await pool.query(
    `insert into project (id, org_id, name, state_id, start_date, last_number, planned_at,
       planned_from, created_at, updated_at)
     select 'pload-p' || i, 'pload', 'Proyecto ' || i, 'project-active', $3::date,
       case when i % 10 = 1 then $2::int * ${LARGE} else $2::int end, 1, $3::date, 0, 0
     from generate_series(1, $1::int) i on conflict do nothing`,
    [PROJECTS, EACH, dayKey(-90)],
  );
  await pool.query(
    `insert into project_code (code, project_id, created_at)
     select 'PL' || i, 'pload-p' || i, 0 from generate_series(1, $1::int) i on conflict do nothing`,
    [PROJECTS],
  );
  await pool.query(
    `insert into project_type (project_id, type_id, flow_id, flow_number)
     select 'pload-p' || i, t.id, t.flow_id, 1 from generate_series(1, $1::int) i
     cross join work_type t where t.id in ('task', 'incident', 'milestone') on conflict do nothing`,
    [PROJECTS],
  );
  await pool.query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     select 'pload-m' || i || '-' || n, 'pload-p' || i,
       case when n = 0 then 'direccion' else 'integrante' end, ${memberOf("i", "n")}, 0
     from generate_series(1, $1::int) i cross join generate_series(0, 19) n
     on conflict do nothing`,
    [PROJECTS],
  );
  await pool.query(
    `insert into project_member (id, project_id, role_id, user_id, added_at)
     select 'pload-a' || i || '-' || n, 'pload-p' || i, 'direccion',
       'pload-' || lpad((n * 100)::text, 6, '0'), 0
     from generate_series(1, $1::int) i cross join generate_series(1, $2::int) n
     where 'pload-' || lpad((n * 100)::text, 6, '0') not in
       (select user_id from project_member where project_id = 'pload-p' || i)
     on conflict do nothing`,
    [PROJECTS, Math.floor(PEOPLE / 100)],
  );
  // Of each ten, the first has the others inside; half are closed, and each takes a few days.
  const packages = (columns, table, from = "") =>
    `insert into ${table} ${columns.names}
     select ${columns.values}
     from generate_series($1::int, $2::int) i
     cross join lateral generate_series(1, case when i % 10 = 1 then ${EACH * LARGE} else ${EACH} end) n
     ${from} on conflict do nothing`;
  const start = `$3::date + ((n * 37 + i) % 400)::int`;
  const each = async (label, sql, values) => {
    const began = performance.now();
    for (let i = 1; i <= PROJECTS; i += 10)
      await pool.query(sql, [i, Math.min(PROJECTS, i + 9), ...values]);
    console.log(`${label}: ${((performance.now() - began) / 1000).toFixed(1)} s`);
  };
  await each(
    "packages",
    packages(
      {
        names: `(id, project_id, number, type_id, title, description, status_id, priority_id,
          assignee_id, responsible_id, author_id, start_date, end_date, deadline, duration_days,
          estimated_minutes, progress, parent_id, position, schedule_mode, version, created_at,
          updated_at, closed_at)`,
        values: `'pload-w' || i || '-' || n, 'pload-p' || i, n,
          case when n % 20 = 7 then 'milestone' when n % 5 = 3 then 'incident' else 'task' end,
          'Paquete ' || n || ' ' || (array['pintar','lijar','medir','montar','revisar'])[n % 5 + 1]
            || ' ' || md5(i || '-' || n),
          repeat('Lo que hay que hacer, contado despacio. ', 6),
          case when n % 2 = 0 then 'status-done' when n % 3 = 0 then 'status-doing' else 'status-new' end,
          (array['priority-low','priority-normal','priority-high','priority-urgent'])[n % 4 + 1],
          case when n % 7 = 0 then null else ${memberOf("i", "n % 20")} end,
          ${memberOf("i", "n % 5")}, ${memberOf("i", "n % 20")},
          ${start}, ${start} + n % 5, case when n % 3 = 0 then ${start} + 9 end,
          case when n % 20 = 7 then null else 1 + n % 5 end, 60 * (1 + n % 24),
          case when n % 2 = 0 then 100 else n % 100 end,
          case when n % 10 <> 1 then 'pload-w' || i || '-' || (n - 1) / 10 * 10 + 1 end,
          n, 'manual', 3, $4::bigint - n % 10000 * 100000, $4::bigint - n % 10000 * 90000,
          case when n % 2 = 0 then $4::bigint - n % 10000 * 90000 end`,
      },
      "work_package",
    ),
    [dayKey(-200), today],
  );
  await each(
    "links",
    packages(
      {
        names: "(id, from_id, to_id, type, lag, lag_unit, created_at)",
        values: `'pload-d' || i || '-' || n, 'pload-w' || i || '-' || (n - 1), 'pload-w' || i || '-' || n,
          'FS', 0, 'working', 0`,
      },
      "work_dependency",
      "where n % 10 not in (1, 2) and $3::text is not null",
    ),
    [""],
  );
  await each(
    "hours",
    packages(
      {
        names: `(id, project_id, package_id, user_id, user_name, spent_on, minutes, created_at,
          updated_at)`,
        values: `'pload-t' || i || '-' || n || '-' || k, 'pload-p' || i, 'pload-w' || i || '-' || n,
          ${memberOf("i", "n % 20")}, 'Persona', $3::date - ((n * 3 + k) % 200)::int, 30 + n % 200, 0, 0`,
      },
      "work_time_entry",
      "cross join generate_series(1, 2) k",
    ),
    [dayKey(0)],
  );
  await each(
    "history",
    packages(
      {
        names: `(project_id, package_id, at, actor_id, actor_name, kind, changes, version)`,
        values: `'pload-p' || i, 'pload-w' || i || '-' || n, $3::bigint - n * 1000 + k,
          ${memberOf("i", "n % 20")}, 'Persona', case when k = 1 then 'created' else 'updated' end,
          '[{"field":"progress","from":0,"to":50}]', k`,
      },
      "work_change",
      "cross join generate_series(1, 3) k",
    ),
    [today],
  );
  await signedIn();
  await pool.query("vacuum (parallel 0, analyze)");
  const [size] = (
    await pool.query("select pg_size_pretty(pg_database_size(current_database())) as size")
  ).rows;
  console.log(`database: ${size.size}`);
}

async function signedIn() {
  await pool.query(
    `insert into api_token (id, user_id, name, prefix, token_hash)
     select v->>0, v->>1, 'carga', 'gft_carga', v->>2 from json_array_elements($1::json) v
     on conflict do nothing`,
    [
      JSON.stringify(
        Array.from({ length: PEOPLE }, (_, index) => [
          `pload-tok-${index + 1}`,
          person(index + 1),
          createHash("sha256")
            .update(tokenOf(index + 1))
            .digest("hex"),
        ]),
      ),
    ],
  );
}

const any = (top) => Math.floor(Math.random() * top);
/** A project and somebody in it: `lead` asks for who runs it, and `size` for a common or a large one. */
function place({ lead = false, large } = {}) {
  let project = any(PROJECTS) + 1;
  if (large !== undefined)
    while ((project % 10 === 1) !== large) project = (project % PROJECTS) + 1;
  const n = lead ? 0 : any(20);
  return { project, who: ((project * 7 + n * 13) % PEOPLE) + 1 };
}
const list = (who, ask) => rest(who, "GET", `/api/v1/work-packages?today=${dayKey(0)}&${ask}`);
/** One who is in every project. */
const everywhere = () => (any(Math.floor(PEOPLE / 100)) + 1) * 100;

const KINDS = {
  mine: () => list(any(PEOPLE) + 1, "assignee=me"),
  late: () => list(any(PEOPLE) + 1, "assignee=me&late=true&sort=due"),
  "of a project": () => {
    const { project, who } = place();
    return list(who, `project=PL${project}&sort=-updatedAt&limit=100`);
  },
  "large project": () => {
    const { project, who } = place({ large: true });
    return list(who, `project=PL${project}&sort=due&limit=200`);
  },
  "every project": () => list(everywhere(), "sort=due&late=true&limit=100"),
  search: () => list(everywhere(), `q=${["pintar", "lijar", "a1b"][any(3)]}`),
  "one package": () => {
    const { project, who } = place();
    return rest(
      who,
      "GET",
      `/api/v1/work-packages/PL${project}-${String(any(sizeOf(project)) + 1).padStart(4, "0")}`,
    );
  },
  "a change": async () => {
    const { project, who } = place();
    const number = any(sizeOf(project)) + 1;
    const [row] = (
      await pool.query("select version from work_package where project_id = $1 and number = $2", [
        `pload-p${project}`,
        number,
      ])
    ).rows;
    return rest(
      who,
      "PATCH",
      `/api/v1/work-packages/PL${project}-${String(number).padStart(4, "0")}`,
      { title: `Paquete ${number} ${Math.random().toString(36).slice(2)}`, version: row.version },
    );
  },
  "a new one": () => {
    const { project, who } = place();
    return rest(who, "POST", "/api/v1/work-packages", {
      projectId: `PL${project}`,
      typeId: "task",
      title: `Nuevo ${Math.random().toString(36).slice(2)}`,
    });
  },
  "my load": () => mcp(any(PEOPLE) + 1, "read_workload", { from: dayKey(0) }),
  "load of all": () => {
    const { project, who } = place({ lead: true, large: false });
    return mcp(who, "read_workload", { project: `PL${project}`, from: dayKey(0) });
  },
  "a plan": () => {
    const { project, who } = place({ large: false });
    return mcp(who, "read_project_schedule", { project: `PL${project}` });
  },
  "a large plan": () => {
    const { project, who } = place({ large: true });
    return mcp(who, "read_project_schedule", { project: `PL${project}` });
  },
};
/** Of a hundred requests of people at work, how many of each kind. */
const MIX = {
  mine: 22,
  late: 8,
  "of a project": 20,
  "large project": 5,
  "every project": 2,
  search: 5,
  "one package": 20,
  "a change": 8,
  "a new one": 3,
  "my load": 3,
  "load of all": 1,
  "a plan": 3,
};
const bag = Object.entries(MIX).flatMap(([kind, share]) => Array(share).fill(kind));
const mix = () => KINDS[bag[any(100)]]();

async function run() {
  await signedIn();
  const steps = (process.env.LOAD_CLIENTS ?? "10,100").split(",").map(Number);
  const seconds = Number(process.env.LOAD_SECONDS ?? 8);
  const only = process.env.LOAD_ONLY?.split(",");
  await measure("(warming up)", 8, 3, mix);
  for (const [kind, work] of Object.entries(KINDS))
    if (!only || only.includes(kind)) await measure(kind, steps[0], seconds, work);
  if (!only || only.includes("mix"))
    for (const clients of steps) await measure("mix", clients, seconds, mix);
}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "run") await run();
else console.log("seed | run");
await pool.end();
close();
