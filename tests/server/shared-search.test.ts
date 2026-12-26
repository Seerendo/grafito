import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { LEVELS } from "../../src/domain/classification.ts";
import { guestRole } from "../../src/domain/federation/guests.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * Searching in what others share (server/index/shared-search.ts): nothing that may be read is
 * lost behind what may not, and nothing else is found. The search engine is stood in for: it
 * gives the best `limit` documents of a vault, as Grafeno does, and knows nothing of rights.
 */

process.env.FEDERATION_MODE = "node";
process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Engine = { asked: { owner: string; limit: number }[]; down: Set<string>; slow: Set<string> };
const engine: Engine = { asked: [], down: new Set(), slow: new Set() };
(globalThis as Record<string, unknown>).__engine = {
  find: async ({ name: owner }: { name: string }, limit: number) => {
    engine.asked.push({ owner, limit });
    if (engine.down.has(owner)) return null;
    if (engine.slow.has(owner)) await new Promise((resolve) => setTimeout(resolve, 1500).unref());
    const rows = await sql<{ id: string }>`
      select id from vault_doc where user_id = ${owner} and not deleted order by created_at
      limit ${limit}
    `;
    return rows.map(({ id }) => ({ id, fragments: [] }));
  },
};
registerHooks({
  resolve: (name, context, next) =>
    /index\/grafeno-text(\.ts)?$|^\.\/grafeno-text/.test(name)
      ? { url: "engine:", shortCircuit: true }
      : next(name, context),
  load: (url, context, next) =>
    url === "engine:"
      ? {
          format: "module",
          shortCircuit: true,
          source: `
            export const docSpace = (name) => ({ name });
            export const findTexts = (space, query, limit) => globalThis.__engine.find(space, limit);
            export const grafenoSearchUp = async () => true;
          `,
        }
      : next(url, context),
});
after(closeDatabase);

const { searchShared } = (await loadFunctions(
  "index/shared-search.ts",
)) as unknown as typeof import("../../src/server/index/shared-search.ts");
const { peopleEffects, searchForGuest } = (await loadFunctions(
  "visits.ts",
)) as unknown as typeof import("../../src/server/visits.ts");
const { forgetRoleGrants } = (await loadFunctions(
  "profile.ts",
)) as unknown as typeof import("../../src/server/profile.ts");
const { guestRoleOf } = (await loadFunctions(
  "federation/peers.ts",
)) as unknown as typeof import("../../src/server/federation/peers.ts");
const { addPermissions } = (await loadFunctions(
  "federation/access.ts",
)) as unknown as typeof import("../../src/server/federation/access.ts");

const origin = crypto.randomUUID();
let made = 0;
async function doc(owner: string, id: string, folder: string | null) {
  await sql`
    insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at, updated_at,
      rev)
    values (${owner}, ${id}, ${`Título ${id}`}, 'markdown', 'aquí está el plano', ${folder}, ${++made}, 1, 1)
  `;
}
async function folder(owner: string, id: string, parent: string | null = null) {
  await sql`
    insert into vault_portfolio (user_id, id, name, parent_id, rev)
    values (${owner}, ${id}, ${id}, ${parent}, 1)
  `;
}
async function share(owner: string, target: string, users: string[], kind = "portfolio") {
  const id = `s-${target}`;
  await sql`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    values (${id}, ${owner}, ${kind}, ${target}, ${target}, 'shared', 'read')
  `;
  for (const user of users)
    await sql`insert into share_grant (share_id, user_id, granted_at) values (${id}, ${user}, 1)`;
}

before(async () => {
  await addPermissions(sql, "node");
  await guestRoleOf(sql, { instance_id: origin, name: "Sede A" });
  for (const id of ["owner", "far", "mate"]) await person(id, "miembro");
  await person("guest", guestRole(origin), { source: "federation" });
  for (const owner of ["owner", "far"])
    await sql`insert into vault_state (user_id, revision) values (${owner}, 1)
      on conflict (user_id) do update set revision = vault_state.revision + 1`;
  // Before the ones that are shared, more than the engine gives at first.
  for (let index = 0; index < 60; index += 1) await doc("owner", `private-${index}`, null);
  await folder("owner", "work");
  for (const level of LEVELS) {
    await folder("owner", `f-${level}`, "work");
    await sql`insert into folder_class (owner_id, portfolio_id, level)
      values ('owner', ${`f-${level}`}, ${level})`;
    await doc("owner", `d-${level}`, `f-${level}`);
  }
  await share("owner", "work", ["mate", "guest"]);
  await doc("far", "alone", null);
  await share("far", "alone", ["mate", "guest"], "document");
});
beforeEach(() => {
  engine.asked = [];
  engine.down.clear();
  engine.slow.clear();
});
const ids = (found: { hits: { id: string }[] }) => found.hits.map((hit) => hit.id).sort();

test("lo compartido se encuentra aunque haya muchos otros antes", async () => {
  const found = await searchShared(sql, "mate", "plano");
  assert.deepEqual(ids(found), ["alone", ...LEVELS.map((level) => `d-${level}`)].sort());
  assert.deepEqual([found.partial, found.down], [false, false]);
  assert.ok(found.hits.every((hit) => hit.shareId.startsWith("s-") && hit.passages.length));
  // Everything was asked for only where the first ones were not all.
  assert.deepEqual(
    engine.asked.filter((one) => one.limit > 40).map((one) => one.owner),
    ["owner"],
  );
});

test("a otra instancia solo sale lo que deja cada nivel", async () => {
  const found = await searchForGuest(sql, "guest", "plano");
  assert.ok(typeof found === "object");
  assert.deepEqual(found.hits.map((hit) => hit.id).sort(), ["alone", "d-internal", "d-public"]);
  const reads = (share: string, doc: string) => peopleEffects.reads(sql, "guest", { share, doc });
  assert.equal(await reads("s-work", "d-public"), "s-work");
  assert.equal(await reads("s-work", "d-restricted"), null);
  assert.equal(await reads("s-work", "private-1"), null);
  assert.equal(await reads("s-other", "d-public"), null);
});

test("lo retirado o cerrado después ya no se encuentra", async () => {
  await sql`delete from share_grant where user_id = 'guest' and share_id = 's-alone'`;
  await sql`update folder_class set level = 'restricted' where portfolio_id = 'f-public'`;
  await sql`update vault_state set revision = revision + 1`;
  const found = await searchForGuest(sql, "guest", "plano");
  assert.ok(typeof found === "object");
  assert.deepEqual(
    found.hits.map((hit) => hit.id),
    ["d-internal"],
  );
});

test("si una bóveda no responde o tarda, se dice, y las demás llegan", async () => {
  engine.down.add("far");
  const without = await searchShared(sql, "mate", "plano");
  assert.deepEqual([without.partial, without.down, without.hits.length], [true, false, 4]);
  engine.down.clear();
  engine.slow.add("owner");
  const quick = await searchShared(sql, "mate", "plano", { waitMs: 300 });
  assert.deepEqual([quick.partial, ids(quick)], [true, ["alone"]]);
  engine.slow.clear();
  engine.down.add("far").add("owner");
  assert.equal(await searchForGuest(sql, "guest", "plano"), "unavailable");
});

test("sin permiso de lectura no se busca", async () => {
  await sql`delete from app_role_permission
    where role_id = ${guestRole(origin)} and permission_key = 'notes.read'`;
  forgetRoleGrants();
  assert.equal(await searchForGuest(sql, "guest", "plano"), "refused");
});
