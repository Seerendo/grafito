/**
 * What the Hub asks of its nodes, on the bench (bench.mjs) with full.yml over it: two replicas of
 * the Hub behind its gateway, with Redis between them. It ends with the test of storage of
 * docs/FEDERATION-DESIGN.md, 19.2: 5,000 documents with 5 GB are put in A and nothing of them may
 * be found on the Hub. Not part of `npm test`; it needs some 8 GB of free disk for Docker.
 *
 *   docker compose -f tests/federation/compose.yml build hub-app a-backup
 *   E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs E2E_BROWSERS=chrome \
 *   node --test tests/federation/operations.e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test as run } from "node:test";
import { gzipSync, inflateRawSync } from "node:zlib";

process.env.FEDERATION_FILES = "full.yml";
const bench = await import("./bench.mjs");
const { account, compose, enter, ids, joined, link, pages, project } = bench;
const { query, row, saveDelegation, until } = bench;

/** Each test goes on from the one before: after a failure the rest say nothing. */
let broken = false;
const test = (name, body) =>
  run(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    await body(context);
    broken = false;
  });

const shot = async (site, name, part) => {
  if (!process.env.FEDERATION_SHOTS) return;
  await part?.scrollIntoViewIfNeeded();
  await pages[site].screenshot({ path: join(process.env.FEDERATION_SHOTS, `${name}.png`) });
};
const AREAS = ["users", "roles", "organizations", "workspaces"];
const remote = (page) => page.locator('[data-ui="remote"]');
const tab = async (page, name) => {
  await remote(page).getByRole("button", { name, exact: true }).first().click();
  await remote(page).getByText("No se guarda aquí").waitFor();
};
const manage = (label) =>
  row(label).getByRole("button", { name: "Administrar", exact: true }).click();
/** Fills the form of an order and sends it. */
async function send(page, values = {}) {
  const form = page.locator('[data-ui="order"]');
  for (const [name, value] of Object.entries(values)) {
    const field = form.locator(`[name="${name}"]`);
    if ((await field.evaluate((element) => element.tagName)) === "SELECT")
      await field.selectOption(value);
    else await field.fill(value);
  }
  await form.getByRole("button", { name: "Pedir" }).click();
  await form.waitFor({ state: "detached" });
}
const latest = async (operation) =>
  (
    await query(
      "hub",
      `select id, node_id, state, message, input from federation_operation
       where operation = $1 order by created_at desc limit 1`,
      [operation],
    )
  )[0];
const reaches = (operation, state) =>
  until(async () => {
    const found = await latest(operation);
    return found?.state === state && found;
  }, `${operation} ${state}`);
const org = async (site, name) =>
  (await query(site, `select id, parent_id from app_org where name = $1`, [name]))[0];

test("both nodes join and delegate; what may ask for approval asks by itself", async () => {
  for (const site of ["a", "b"]) {
    await joined(site, `Sede ${site.toUpperCase()}`);
    const page = pages[site];
    for (const area of AREAS)
      for (const right of ["read", "manage"])
        await page.locator(`[name="federation.${area}.${right}"]`).check();
    await page.locator('[name="federation.audit.read"]').check();
    // Of the organizations, without asking here each time.
    await page
      .locator("li", { has: page.locator('[name="federation.organizations.manage"]') })
      .getByLabel("Pedir mi aprobación")
      .uncheck();
    await saveDelegation(page);
    await until(
      async () =>
        (await query("hub", `select delegation from federation_node where id = $1`, [ids[site]]))[0]
          .delegation.length === 9,
      `the delegation of ${site} on the Hub`,
    );
  }
  const given = await query("a", `select capability, approval from federation_delegation`);
  const asks = Object.fromEntries(given.map((item) => [item.capability, item.approval]));
  assert.equal(asks["federation.users.manage"], true);
  assert.equal(asks["federation.organizations.manage"], false);
});

test("a query is answered by the node, whichever replica has its request", async () => {
  await account("a", "Persona Visible", "miembro");
  await pages.hub.reload();
  await manage("Sede A");
  await tab(pages.hub, "Usuarios");
  for (let turn = 0; turn < 6; turn++) {
    await remote(pages.hub).getByRole("button", { name: "Actualizar" }).click();
    await remote(pages.hub).locator('[data-row="Persona Visible"]').waitFor();
  }
  // Its administrator is seen, and has no buttons.
  const admin = remote(pages.hub).locator('[data-row="admin"]');
  await admin.getByText("solo se cambia en su instancia").waitFor();
  assert.equal(await admin.getByRole("button").count(), 0);
  await shot("hub", "remote-users");
  for (const name of ["Roles", "Organizaciones", "Espacios de trabajo", "Auditoría"])
    await tab(pages.hub, name);
});

test("an order without approval is done once, on A and not on B", async () => {
  await tab(pages.hub, "Organizaciones");
  await remote(pages.hub).getByRole("button", { name: "Crear organización" }).click();
  await send(pages.hub, { name: "Taller" });
  const done = await reaches("organizations.create", "succeeded");
  assert.equal(done.node_id, ids.a);
  assert.equal(done.input, null, "what was asked is not kept once done");
  assert.ok(await org("a", "Taller"));
  assert.equal(await org("b", "Taller"), undefined);
  await remote(pages.hub).getByRole("button", { name: "Actualizar" }).click();
  await remote(pages.hub).locator('[data-row="Taller"]').waitFor();
});

test("one with approval waits for A, which sees exactly what changes", async () => {
  await tab(pages.hub, "Usuarios");
  await remote(pages.hub)
    .locator('[data-row="Persona Visible"]')
    .getByRole("button", { name: "Cambiar" })
    .click();
  await send(pages.hub, { name: "Persona Cambiada" });
  await reaches("users.update", "awaiting_approval");
  const waiting = pages.a.locator('[data-ui="to-approve"] [data-operation="users.update"]');
  await waiting.getByText("Persona Cambiada").waitFor();
  await waiting.getByText("Lo pide admin").waitFor();
  await shot("a", "inbox", waiting);
  const name = async () =>
    (await query("a", `select name from "user" where email = 'persona.visible@grafito.app'`))[0]
      ?.name;
  assert.equal(await name(), "Persona Visible");
  await waiting.getByRole("button", { name: "Aprobar" }).click();
  await reaches("users.update", "succeeded");
  assert.equal(await name(), "Persona Cambiada");

  // Refused, nothing changes and the Hub knows.
  await remote(pages.hub).getByRole("button", { name: "Actualizar" }).click();
  await remote(pages.hub)
    .locator('[data-row="Persona Cambiada"]')
    .getByRole("button", { name: "Eliminar" })
    .click();
  await send(pages.hub);
  await reaches("users.delete", "awaiting_approval");
  await pages.a
    .locator('[data-ui="to-approve"] [data-operation="users.delete"]')
    .getByRole("button", { name: "Rechazar" })
    .click();
  await reaches("users.delete", "rejected");
  assert.equal(await name(), "Persona Cambiada");
  await pages.hub
    .locator('[data-ui="operations"] [data-operation="users.delete"]')
    .getByText("El administrador de la instancia no lo aprobó.")
    .waitFor();
  await shot("hub", "operations", pages.hub.locator('[data-ui="operations"]'));
});

test("an operator sees and asks only what was assigned, on that node", async () => {
  await query("hub", `insert into app_role (id, name, fixed) values ('ops', 'Operación', false)`);
  await query(
    "hub",
    `insert into app_role_permission (role_id, permission_key)
     values ('ops', 'admin.access'), ('ops', 'federation.operate')`,
  );
  const { email } = await account("hub", "Olga", "ops");
  await pages.hub.locator('[name="operator-search"]').fill("Olga");
  await pages.hub.getByRole("button", { name: "Olga" }).click();
  await pages.hub.locator('[name="operator-node"]').selectOption({ label: "Sede A" });
  await pages.hub.locator('[name="operator:federation.organizations.read"]').check();
  await shot("hub", "operators");
  await pages.hub
    .locator("section", { has: pages.hub.getByRole("heading", { name: "Operadores" }) })
    .last()
    .getByRole("button", { name: "Guardar" })
    .click();
  await pages.hub.locator('[data-ui="operators"]').getByText("Olga").waitFor();

  const olga = await enter("hub", email);
  await olga.locator('[data-node="Sede A"]').waitFor();
  assert.equal(await olga.locator('[data-node="Sede B"]').count(), 0);
  assert.equal(await olga.getByRole("button", { name: "Revocar" }).count(), 0);
  assert.equal(await olga.locator('[name="invite-label"]').count(), 0);
  await olga.locator('[data-node="Sede A"]').getByRole("button", { name: "Administrar" }).click();
  await remote(olga).locator('[data-row="Taller"]').waitFor();
  assert.equal(await remote(olga).getByRole("button", { name: "Usuarios" }).count(), 0);
  assert.equal(await remote(olga).getByRole("button", { name: "Crear organización" }).count(), 0);
  await olga.context().close();
});

test("what is no longer delegated is refused by the node, also if the Hub still asks", async () => {
  // The Hub is made to believe that it still has it.
  await pages.b.locator('[name="federation.organizations.manage"]').uncheck();
  await saveDelegation(pages.b);
  const known = async () =>
    (await query("hub", `select delegation from federation_node where id = $1`, [ids.b]))[0]
      .delegation;
  await until(async () => (await known()).length === 8, "the withdrawal on the Hub");
  const forged = [...(await known()), { capability: "federation.organizations.manage" }];
  await manage("Sede B");
  await query("hub", `update federation_node set delegation = $2 where id = $1`, [
    ids.b,
    JSON.stringify(forged),
  ]);
  await tab(pages.hub, "Organizaciones");
  await remote(pages.hub).getByRole("button", { name: "Crear organización" }).click();
  await send(pages.hub, { name: "Colada" });
  await reaches("organizations.create", "rejected");
  assert.equal(await org("b", "Colada"), undefined);
});

// Storage (19.2) --------------------------------------------------------------------------------

const DOCS = Number(process.env.FEDERATION_DOCS ?? 5000);
const MARK = `zq${randomBytes(12).toString("hex")}`;

/** The ways in which the mark may be in some bytes: plain, hexadecimal and base64. */
const FORMS = [
  MARK,
  Buffer.from(MARK).toString("hex"),
  // Where it falls in base64 changes its letters: the three cases, without what its edges share.
  ...[0, 1, 2].map((shift) =>
    Buffer.from("\0".repeat(shift) + MARK)
      .toString("base64")
      .slice(shift ? 4 : 0, -4),
  ),
];
/** What starts there compressed, whatever comes after it, and also if it was cut. */
function gunzip(bytes) {
  let start = 10;
  // With the name of a file: up to its zero.
  if (bytes[3] & 8) start = bytes.indexOf(0, start) + 1;
  return inflateRawSync(bytes.subarray(start), { finishFlush: 2 });
}
/** What was found of the mark in some bytes, also inside whatever is compressed in them. */
function marks(bytes, deep = true) {
  const found = FORMS.filter((form) => bytes.includes(form));
  if (!deep) return found;
  for (let at = -1; (at = bytes.indexOf("1f8b08", at + 1, "hex")) >= 0;)
    try {
      found.push(...marks(gunzip(bytes.subarray(at)), false));
    } catch {
      // Three bytes that were not the start of anything.
    }
  // The same start, written in base64 or in the hexadecimal of a dump.
  for (const [start, encoding, letters] of [
    ["H4sI", "base64", /[A-Za-z0-9+/=]+/y],
    ["1f8b08", "hex", /[0-9a-f]+/y],
  ])
    for (let at = -1; (at = bytes.indexOf(start, at + 1)) >= 0;) {
      letters.lastIndex = 0;
      const text = letters.exec(bytes.subarray(at, at + 1_000_000).toString("latin1"))?.[0] ?? "";
      try {
        const inside = gunzip(Buffer.from(text, encoding));
        found.push(...marks(inside, false));
      } catch {
        // The same.
      }
    }
  return found;
}

const raw = (...args) =>
  execFileSync("docker", args, {
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 1024 * 1024 * 1024,
  });
const HUB = ["hub-app", "hub-app2", "hub-gateway", "hub-tls", "hub-redis", "hub-db"];
const inside = (service, command) => raw("exec", `${project}-${service}-1`, "sh", "-c", command);
/** Everything the Hub keeps or leaves behind, by its name. */
function everything() {
  const places = {
    database: inside("hub-db", "pg_dump -U grafito grafito"),
    backup: inside("hub-db", "pg_dump -U grafito -Fc -Z0 grafito"),
    "database files": inside(
      "hub-db",
      "psql -qU grafito -c checkpoint; tar c -C /var/lib/postgresql data",
    ),
    redis: inside("hub-redis", "redis-cli save >/dev/null; cat /data/dump.rdb"),
    logs: Buffer.from(
      HUB.map((service) =>
        execFileSync("sh", ["-c", `docker logs ${project}-${service}-1 2>&1`], {
          maxBuffer: 256 * 1024 * 1024,
        }).toString("latin1"),
      ).join("\n"),
      "latin1",
    ),
  };
  for (const service of ["hub-app", "hub-app2"])
    places[`${service} files`] = inside(service, "tar c /tmp /app/.data 2>/dev/null || true");
  for (const service of ["hub-gateway", "hub-tls"])
    places[`${service} files`] = inside(service, "tar c /tmp /var/cache/nginx 2>/dev/null || true");
  return places;
}
const sizes = async () => {
  const [{ n }] = await query("hub", `select pg_database_size('grafito')::float8 n`);
  const places = everything();
  delete places["database files"];
  delete places.database;
  return Object.values(places).reduce((sum, bytes) => sum + bytes.length, n);
};
const beats = async (count) => {
  const seen = new Set();
  await until(
    async () => {
      const [node] = await query("hub", `select seen_at from federation_node where id = $1`, [
        ids.a,
      ]);
      seen.add(+node.seen_at);
      return seen.size >= count;
    },
    `${count} calls of A`,
    120_000,
  );
};
/** The same questions and orders, whichever the node. */
async function round(label, site) {
  const page = pages.hub;
  if (!(await row(label).locator('[data-ui="remote"]').count())) await manage(label);
  for (let turn = 0; turn < 3; turn++)
    for (const name of ["Usuarios", "Roles", "Organizaciones", "Espacios de trabajo", "Auditoría"])
      await tab(page, name);
  await tab(page, "Organizaciones");
  for (let turn = 0; turn < 3; turn++) {
    const name = `Ronda ${turn}`;
    await remote(page).getByRole("button", { name: "Crear organización" }).click();
    await send(page, { name });
    await until(() => org(site, name), `${name} on ${site}`);
  }
  await reaches("organizations.create", "succeeded");
}

/** Documents with files, versions, mail, chat and a person, all with the mark. */
async function fill() {
  const [admin] = await query("a", `select user_id from app_admin limit 1`);
  const who = admin.user_id;
  const now = Date.now();
  await query("a", `alter table file_blob alter column data set storage external`);
  await query("a", `create table bench_base as select $1::bytea as data`, [randomBytes(1_048_576)]);
  const step = 250;
  const groups = Array.from({ length: Math.ceil(DOCS / step) }, (_, index) => index * step);
  const load = async () => {
    for (let from; (from = groups.shift()) !== undefined;) {
      const values = [MARK, from + 1, Math.min(from + step, DOCS)];
      await query(
        "a",
        `insert into file_blob (key, data)
         select $1 || '/' || i, convert_to($1 || i, 'UTF8') || b.data || convert_to($1 || i, 'UTF8')
         from generate_series($2::int, $3::int) i, bench_base b`,
        values,
      );
      await query(
        "a",
        `insert into vault_doc (user_id, id, title, kind, content, file_name, file_mime, file_key,
           file_size, created_at, updated_at, rev)
         select $4, $1 || i, 'Nombre ' || $1 || i, 'file', 'Texto ' || $1 || i, $1 || i || '.bin',
           'application/octet-stream', $1 || '/' || i, 1048576, $5, $5, i
         from generate_series($2::int, $3::int) i`,
        [...values, who, now],
      );
      await query(
        "a",
        `insert into vault_doc_version (id, user_id, doc_id, title, content, created_at)
         select 'v' || $1 || i, $4, $1 || i, 'Antes ' || $1 || i, 'Texto ' || $1 || i, $5
         from generate_series($2::int, $3::int) i`,
        [...values, who, now],
      );
      await query(
        "a",
        `insert into content_index (user_id, doc_id, rev, chars, indexed_at)
         select $4, $1 || i, i, 40, $5 from generate_series($2::int, $3::int) i
         on conflict do nothing`,
        [...values, who, now],
      );
    }
  };
  await Promise.all([load(), load()]);
  await query(
    "a",
    `insert into mail_account (id, user_id, provider, email, sync_enabled, created_at, updated_at)
     values ('bench', $1, 'imap', $2, false, $3, $3)`,
    [who, `${MARK}@a.test`, now],
  );
  await query(
    "a",
    `insert into mail_message (id, user_id, account_id, provider_message_id, subject, body_text,
       received_at, created_at, updated_at)
     select 'm' || i, $1, 'bench', 'm' || i, 'Asunto ' || $2 || i, 'Cuerpo ' || $2 || i, $3, $3, $3
     from generate_series(1, 500) i`,
    [who, MARK, now],
  );
  await query(
    "a",
    `insert into chat_conversation (id, kind, last_at, created_at) values ('bench', 'group', $1, $1)`,
    [now],
  );
  await query(
    "a",
    `insert into chat_message (conversation_id, seq, id, author_id, body, created_at)
     select 'bench', i, 'c' || i, $1, 'Mensaje ' || $2 || i, $3 from generate_series(1, 500) i`,
    [who, MARK, now],
  );
  // The Hub does see this one, on the screen: a query is shown and not kept.
  await account("a", `Persona ${MARK}`, "miembro");
}

test("nothing of the documents of A is on the Hub, nor what was only asked", async (context) => {
  // The search finds what it has to find.
  const sample = Buffer.from(`...${MARK}7...`);
  for (const bytes of [
    sample,
    Buffer.from(sample.toString("hex")),
    ...["", "a", "ab"].map((edge) =>
      Buffer.from(Buffer.concat([Buffer.from(edge), sample]).toString("base64")),
    ),
    Buffer.concat([Buffer.from("before"), gzipSync(sample), Buffer.from("after")]),
    Buffer.from(gzipSync(sample).toString("base64")),
    Buffer.from(gzipSync(sample).toString("hex")),
  ])
    assert.ok(marks(bytes).length, "the search is blind");

  // Its copies would have to fit in memory.
  compose("stop", "a-backup");
  // B delegates again what the previous test took from it.
  await pages.b.locator('[name="federation.organizations.manage"]').check();
  await pages.b
    .locator("li", { has: pages.b.locator('[name="federation.organizations.manage"]') })
    .getByLabel("Pedir mi aprobación")
    .uncheck();
  await saveDelegation(pages.b);
  await beats(10);
  const start = await sizes();
  await fill();
  const [{ n: held }] = await query("a", `select pg_database_size('grafito')::float8 n`);
  assert.ok(held > DOCS * 1_000_000, `A holds ${held}`);

  const before = await sizes();
  await round("Sede A", "a");
  const between = await sizes();
  await round("Sede B", "b");
  const end = await sizes();
  await row("Sede A").getByRole("button", { name: "Administrar" }).click();
  await tab(pages.hub, "Usuarios");
  await remote(pages.hub).getByText(`Persona ${MARK}`).first().waitFor();
  await beats(3);

  const places = everything();
  for (const [name, bytes] of Object.entries(places)) {
    assert.ok(bytes.length > 0, `${name} was not read`);
    assert.deepEqual(marks(bytes), [], `the mark is in: ${name}`);
  }
  const [ofA, ofB] = [between - before, end - between];
  const mb = (bytes) => `${(bytes / 1_000_000).toFixed(2)} MB`;
  context.diagnostic(
    `A holds ${mb(held)}; the Hub grew ${mb(end - start)}; ${mb(ofA)} with A and ${mb(ofB)} with B`,
  );
  assert.ok(end - start < 20_000_000, `the Hub grew ${end - start}`);
  assert.ok(Math.abs(ofA - ofB) < 1_000_000, `A ${ofA}, B ${ofB}`);
});

test("revoked with an order waiting, neither it nor another is done", async () => {
  await tab(pages.hub, "Roles");
  await remote(pages.hub).getByRole("button", { name: "Crear rol" }).click();
  await send(pages.hub, { name: "Tardío" });
  await reaches("roles.create", "awaiting_approval");
  await pages.a.locator('[data-ui="to-approve"] [data-operation="roles.create"]').waitFor();
  await row("Sede A").getByRole("button", { name: "Revocar" }).click();
  await pages.hub.getByRole("dialog").getByRole("button", { name: "Revocar" }).click();
  await link("a", "revoked");
  await until(
    async () =>
      !(await query("a", `select 1 from federation_inbox where state = 'awaiting_approval'`))
        .length,
    "nothing waits on A",
  );
  assert.equal((await query("a", `select 1 from app_role where name = 'Tardío'`)).length, 0);
  assert.notEqual((await latest("roles.create")).state, "awaiting_approval");
  assert.equal(await row("Sede A").getByRole("button", { name: "Administrar" }).count(), 0);
});

test("on a narrow screen what is asked and what is approved fit", async () => {
  for (const site of ["hub", "b"]) {
    const page = pages[site];
    await page.setViewportSize({ width: 390, height: 800 });
    if (site === "hub" && !(await remote(page).count())) await manage("Sede B");
    const board = page.locator('[data-ui^="federation-"]').first();
    const { inside: wide, outside } = await board.evaluate((element) => ({
      inside: element.scrollWidth,
      outside: element.clientWidth,
    }));
    assert.ok(wide <= outside + 1, `${site}: ${wide} in ${outside}`);
    await shot(site, `narrow-${site}`);
  }
});
