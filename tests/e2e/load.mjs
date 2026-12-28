/**
 * Load on a big installation: a database with a million people, their notes, calendars and
 * scheduled mail, and many of them at once over HTTP. Not part of `npm test`.
 *
 * It only runs on a database whose name ends in «_load», never on the test stack's own: copy it
 * (`create database grafito_load template grafito`), start an app on it, and drop it at the end.
 * That app goes with GRAFENO_URL and REDIS_URL empty: an engine shared with another installation
 * would lose the search of its vaults, whose owners are not in this database.
 *
 *   node tests/e2e/load.mjs seed          LOAD_USERS=1000000 LOAD_EVENTS=10 LOAD_DOCS=2
 *                                         LOAD_PEOPLE_PER_ORG=50
 *   node tests/e2e/load.mjs run           LOAD_URL=http://127.0.0.1:18081,http://…:18082
 *                                         LOAD_CLIENTS=16,64,256 LOAD_SECONDS=10 LOAD_ONLY=mix
 *
 * `run` prints, for each number of simultaneous requests, how many per second were answered and
 * how long they took, first for each kind of request alone and then for the mix of a working day.
 */
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { client, fill, measure, pool } from "./load-tools.mjs";

const USERS = Number(process.env.LOAD_USERS ?? 1_000_000);
const EVENTS = Number(process.env.LOAD_EVENTS ?? 10);
const DOCS = Number(process.env.LOAD_DOCS ?? 2);
const PEOPLE_PER_ORG = Number(process.env.LOAD_PEOPLE_PER_ORG ?? 50);
const ORGS = Math.ceil(USERS / PEOPLE_PER_ORG);
/** Those who can sign in, spread over the whole installation. */
const SIGNED = Math.min(5000, USERS);
const STEP = Math.floor(USERS / SIGNED);
const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;

const pad = (name) => `'load-' || lpad((${name})::text, 8, '0')`;

async function seed() {
  await fill(
    "people",
    USERS,
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     select ${pad("i")}, 'Persona ' || md5(i::text), 'load' || i || '@grafito.app', false, now(), now()
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "roles",
    USERS,
    `insert into app_user_role (user_id, role_id, login_name)
     select ${pad("i")}, 'miembro', 'load' || i from generate_series($1::int, $2::int) i
     on conflict do nothing`,
  );
  await fill(
    "vaults",
    USERS,
    `insert into vault_state (user_id, revision) select ${pad("i")}, 1
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "notes",
    USERS * DOCS,
    `insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev)
     select ${pad(`(i - 1) % ${USERS} + 1`)}, 'load-doc-' || i, 'Nota ' || i, 'markdown',
       repeat(md5(i::text) || ' palabras de una nota corriente. ', 8), ${today}, ${today} - i % 1000, 1
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  // Two folders each, one in the other, and a file inside for half of them.
  await fill(
    "folders",
    USERS * 2,
    `insert into vault_portfolio (user_id, id, name, parent_id, rev)
     select ${pad("(i + 1) / 2")}, 'load-f-' || i,
       case when i % 2 = 1 then 'Proyectos' else 'Obra ' || md5(i::text) end,
       case when i % 2 = 0 then 'load-f-' || (i - 1) end, 1
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "files",
    Math.floor(USERS / 2),
    `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, uploaded_by, file_name,
       file_size, created_at, updated_at, rev)
     select ${pad("i * 2")}, 'load-file-' || i, 'Archivo ' || i, 'file', '', 'load-f-' || (i * 4),
       ${pad("i * 2")}, 'archivo.pdf', 1000 + i, ${today}, ${today}, 1
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  // One organization in ten hangs from another; the first has 50,000 people.
  await fill(
    "organizations",
    ORGS,
    `insert into app_org (id, name, parent_id)
     select 'load-org-' || i, 'Organización ' || md5(i::text),
       case when i % 10 = 0 then 'load-org-' || (i - 1) end
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  // One in ten has a workspace, the biggest among them.
  const spaces = Math.floor(ORGS / 10);
  const org = "((i - 1) * 10 + 1)";
  for (const [label, sql] of [
    [
      "workspace accounts",
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       select 'ws-load-' || i, 'Organización ' || md5(${org}::text), 'ws-load-' || i || '@workspace.invalid',
         false, now(), now()`,
    ],
    [
      "workspace folders",
      `insert into vault_portfolio (user_id, id, name, rev)
       select 'ws-load-' || i, 'load-wf-' || i, 'Organización ' || md5(${org}::text), 1`,
    ],
    [
      "workspace shares",
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       select 'load-ws-' || i, 'ws-load-' || i, 'portfolio', 'load-wf-' || i, 'Espacio', 'shared', 'read'`,
    ],
    [
      "workspaces",
      `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
       select 'load-org-' || ${org}, 'ws-load-' || i, 'load-wf-' || i, 'load-ws-' || i, 1000000000, ${today}`,
    ],
  ])
    await fill(
      label,
      spaces,
      `${sql} from generate_series($1::int, $2::int) i on conflict do nothing`,
    );
  await fill(
    "members",
    USERS,
    `insert into app_org_member (org_id, user_id)
     select 'load-org-' || ((i - 1) / ${PEOPLE_PER_ORG} + 1), ${pad("i")}
     from generate_series($1::int, $2::int) i
     union select 'load-org-1', ${pad("i")} from generate_series($1::int, $2::int) i where i % 20 = 1
     on conflict do nothing`,
  );
  await fill(
    "calendars",
    USERS,
    `insert into calendar (id, owner_id, name, created_at)
     select 'own-' || ${pad("i")}, ${pad("i")}, 'Personal', ${today}
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "organization calendars",
    ORGS,
    `insert into calendar (id, org_id, created_at) select 'load-cal-' || i, 'load-org-' || i, ${today}
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "shared calendars",
    Math.floor(USERS / 10),
    `insert into calendar_user_grant (calendar_id, user_id, access, granted_at)
     select 'own-' || ${pad("i")}, ${pad("i * 10")}, 'edit', ${today}
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  // A year of events: one in twenty repeats every week, one in ten alerts by mail.
  const event = (calendar, id, author) => `
    insert into calendar_event (id, calendar_id, title, description, start_at, end_at, start_date,
      end_date, time_zone, rule, last_at, spans, alert_minutes, alert_mail, next_alert_at, created_by,
      created_by_name, created_at, updated_at)
    select ${id}, ${calendar}, 'Evento ' || md5(i::text), 'Descripción del evento ' || i, at, at + 3600000,
      to_char(to_timestamp(at / 1000) at time zone 'UTC', 'YYYY-MM-DD'),
      to_char(to_timestamp(at / 1000) at time zone 'UTC', 'YYYY-MM-DD'),
      'UTC', case when i % 20 = 0 then 'FREQ=WEEKLY' end, case when i % 20 <> 0 then at + 3600000 end,
      i % 20 = 0, case when i % 10 = 1 then 15 end, i % 10 = 1,
      case when i % 10 = 1 and at > ${Date.now()} + 3600000 then at - 900000 end, ${author}, 'Alguien',
      ${today}, ${today}
    from (select i, ${today} + ((i::bigint * 7919) % 365 - 180) * ${DAY}::bigint + (8 + i % 10) * 3600000 as at
      from generate_series($1::int, $2::int) i) e
    on conflict do nothing`;
  await fill(
    "events",
    USERS * EVENTS,
    event(
      `'own-' || ${pad(`(i - 1) % ${USERS} + 1`)}`,
      "'load-ev-' || i",
      pad(`(i - 1) % ${USERS} + 1`),
    ),
  );
  await fill(
    "organizations' events",
    ORGS * 50,
    event(`'load-cal-' || ((i - 1) % ${ORGS} + 1)`, "'load-oev-' || i", "null"),
  );
  await fill(
    "events of the biggest organization",
    20_000,
    event("'load-cal-1'", "'load-big-' || i", "null"),
  );
  await fill(
    "mail accounts",
    Math.floor(USERS / 20),
    `insert into mail_account (id, user_id, provider, email, sync_enabled, created_at, updated_at)
     select 'load-mail-' || i, ${pad("i")}, 'imap', 'load' || i || '@correo.test', false, ${today}, ${today}
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await fill(
    "scheduled mail",
    Math.floor(USERS / 5),
    `insert into mail_scheduled (id, user_id, account_id, subject, payload, message_id, send_at,
       created_at, updated_at)
     select 'load-sch-' || i, ${pad(`(i - 1) % ${Math.floor(USERS / 20)} + 1`)},
       'load-mail-' || ((i - 1) % ${Math.floor(USERS / 20)} + 1), 'Correo ' || i, '{}', 'load' || i,
       ${today} + (10 + i % 300) * ${DAY}::bigint, ${today}, ${today}
     from generate_series($1::int, $2::int) i on conflict do nothing`,
  );
  await signedIn();
  const start = performance.now();
  await pool.query("vacuum (parallel 0, analyze)");
  console.log(`vacuum analyze: ${((performance.now() - start) / 1000).toFixed(1)} s`);
  const [size] = (
    await pool.query("select pg_size_pretty(pg_database_size(current_database())) as size")
  ).rows;
  console.log(`database: ${size.size}`);
}

/** The tokens of those who take part, made again on each run. */
async function signedIn() {
  const tokens = [];
  for (let index = 0; index < SIGNED; index++) {
    const who = userOf(index);
    tokens.push([
      `load-tok-${index}`,
      who,
      createHash("sha256").update(tokenOf(index)).digest("hex"),
    ]);
  }
  await pool.query("delete from api_token where id like 'load-tok-%'");
  await pool.query(
    `insert into api_token (id, user_id, name, prefix, token_hash)
     select v->>0, v->>1, 'carga', 'gft_carga', v->>2 from json_array_elements($1::json) v
     on conflict do nothing`,
    [JSON.stringify(tokens)],
  );
}

/** LOAD_CROWD=1: all of them are in the biggest organization, the worst case. */
const CROWD = process.env.LOAD_CROWD === "1";
const userOf = (index) =>
  `load-${String(index * STEP + (CROWD ? 0 : index % STEP) + 1).padStart(8, "0")}`;
const tokenOf = (index) =>
  `gft_${createHash("sha256").update(`token ${index}`).digest("base64url")}`;
// ── Requests ─────────────────────────────────────────────────────────────────────

const { mcp, rest, close } = client(tokenOf);
const someone = () => Math.floor(Math.random() * SIGNED);
const dayKey = (shift) => new Date(today + shift * DAY).toISOString().slice(0, 10);
const time_zone = "UTC";

const KINDS = {
  week: () => {
    const from = Math.floor(Math.random() * 300) - 150;
    return mcp(someone(), "list_events", { from: dayKey(from), to: dayKey(from + 7), time_zone });
  },
  month: () => {
    const from = Math.floor(Math.random() * 300) - 150;
    return mcp(someone(), "list_events", { from: dayKey(from), to: dayKey(from + 42), time_zone });
  },
  schedule: () =>
    mcp(someone(), "create_event", {
      title: "Evento de carga",
      start: `${dayKey(Math.floor(Math.random() * 300))}T10:00`,
      time_zone,
    }),
  "find event": () => mcp(someone(), "search_events", { query: "evento a1" }),
  "read notes": () => rest(someone(), "GET", "/api/v1/notes"),
  "write note": () =>
    rest(someone(), "POST", "/api/v1/notes", {
      title: `Carga ${Math.random().toString(36).slice(2)}`,
      content: "Una nota nueva de la prueba de carga.",
    }),
};
/** Of a hundred requests of people at work, how many of each kind. */
const MIX = {
  week: 35,
  month: 10,
  schedule: 8,
  "find event": 5,
  "read notes": 32,
  "write note": 10,
};
const bag = Object.entries(MIX).flatMap(([kind, share]) => Array(share).fill(kind));

async function run() {
  await signedIn();
  const steps = (process.env.LOAD_CLIENTS ?? "16,64,256").split(",").map(Number);
  const seconds = Number(process.env.LOAD_SECONDS ?? 8);
  const only = process.env.LOAD_ONLY?.split(",");
  await measure("(warming up)", 16, 3, () => KINDS[bag[Math.floor(Math.random() * 100)]]());
  for (const [kind, work] of Object.entries(KINDS))
    if (!only || only.includes(kind)) await measure(kind, steps[1] ?? steps[0], seconds, work);
  if (!only || only.includes("mix"))
    for (const clients of steps)
      await measure("mix", clients, seconds, () => KINDS[bag[Math.floor(Math.random() * 100)]]());
}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "run") await run();
else console.log("seed | run");
await pool.end();
close();
