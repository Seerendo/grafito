import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { documentLevel, visibleWorkspace } from "../../src/domain/workspace-view.ts";
import type { Sql } from "../../src/lib/db.ts";
import {
  clearDocumentAccess,
  copyWorkspaceAccess,
  grantWorkspaceFolders,
  liveSubtree,
  replaceDocumentAccess,
  setDocumentAccess,
  setDocumentDefault,
  setWorkspaceDefault,
  workspaceDocumentLevel,
  workspaceDocumentReaders,
  workspaceGrants,
} from "../../src/server/workspace-access.ts";

/**
 * Hundreds of permissions and moves chosen at random (the same ones each run; FUZZ_SEED and
 * FUZZ_STEPS change them), with what must always hold checked after each one.
 */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;
after(() => db.close());

const FOLDERS = ["root", "a", "b", "c", "d", "e"];
const DOCS = Array.from({ length: 10 }, (_, index) => `d${index}`);
/** Of the organization, of one inside it, and of none. */
const PEOPLE = ["ana", "luis", "eva", "fuera"];
const MEMBERS = ["ana", "luis", "eva"];
const RANK = { none: 0, read: 1, edit: 2 } as const;
type Level = keyof typeof RANK;

await db.exec(`
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null);
  create table workspace (org_id text not null, owner_id text not null, root_portfolio_id text,
    share_id text, bytes bigint);
  create table vault_portfolio (user_id text not null, id text not null, name text not null,
    parent_id text, rev bigint not null default 1, deleted boolean not null default false,
    primary key (user_id, id));
  create table vault_doc (user_id text not null, id text not null, portfolio_id text,
    deleted boolean not null default false, primary key (user_id, id));
`);
const here = new URL("../../migrations/", import.meta.url);
for (const name of [
  "0032_workspace_access.sql",
  "0065_workspace_inherited_access.sql",
  "0067_workspace_moved_access.sql",
  "0069_workspace_document_access.sql",
  "0070_workspace_document_rule.sql",
])
  await db.exec(
    (await readFile(new URL(name, here), "utf8")).replace(/update share_item[\s\S]*$/, ""),
  );
await db.exec(`
  insert into app_org values ('org', 'Org', null), ('sub', 'Sub', 'org');
  insert into app_org_member values ('org', 'ana'), ('org', 'luis'), ('sub', 'eva');
  insert into workspace values ('org', 'ws', 'root', 'share', null);
  insert into vault_portfolio (user_id, id, name, parent_id) values
    ('ws', 'root', 'R', null), ('ws', 'a', 'A', 'root'), ('ws', 'b', 'B', 'a'),
    ('ws', 'c', 'C', 'b'), ('ws', 'd', 'D', 'root'), ('ws', 'e', 'E', 'd');
`);
for (const [index, id] of DOCS.entries())
  await sql`insert into vault_doc (user_id, id, portfolio_id)
    values ('ws', ${id}, ${FOLDERS[index % FOLDERS.length]})`;

/** A small generator of its own: the same seed, the same run. */
let state = Number(process.env.FUZZ_SEED ?? 2026);
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;

async function look() {
  const docs = await sql<{ id: string; portfolio_id: string; deleted: boolean }>`
    select id, portfolio_id, deleted from vault_doc where user_id = 'ws' order by id`;
  const folders = await sql<{ id: string; parentId: string | null }>`
    select id, parent_id as "parentId" from vault_portfolio where user_id = 'ws'`;
  const levels = new Map<string, Level>();
  for (const person of PEOPLE) {
    const grants = await workspaceGrants(sql, "ws", person);
    for (const doc of docs)
      levels.set(
        `${doc.id}:${person}`,
        documentLevel(grants, { id: doc.id, portfolioId: doc.portfolio_id }) ?? "none",
      );
    const live = docs
      .filter((doc) => !doc.deleted)
      .map((doc) => ({ id: doc.id, portfolioId: doc.portfolio_id }));
    const shown = visibleWorkspace("root", folders, live, grants);
    assert.deepEqual(
      shown.documents.map((doc) => doc.id),
      live.filter((doc) => levels.get(`${doc.id}:${person}`) !== "none").map((doc) => doc.id),
      `${person} is shown exactly what they can read`,
    );
    const seen = new Set(shown.portfolios.map((folder) => folder.id));
    for (const doc of shown.documents)
      assert.ok(
        doc.portfolioId === "root" || seen.has(doc.portfolioId!),
        `${doc.id} hangs from a folder ${person} sees`,
      );
  }
  return { docs, levels };
}

test("permisos y movimientos al azar: una sola regla, y nadie gana acceso al mover", async () => {
  const steps = Number(process.env.FUZZ_STEPS ?? 300);
  let before = await look();
  for (let step = 0; step < steps; step++) {
    const folder = pick(FOLDERS);
    const person = pick(MEMBERS);
    const doc = pick(DOCS);
    const inherit = random() < 0.5;
    const ids = inherit ? await liveSubtree(sql, "ws", folder) : [folder];
    const level = pick(["none", "read", "edit", null] as const);
    const what = pick([
      "person",
      "org",
      "apply",
      "doc",
      "docAll",
      "clear",
      "move",
      "move",
      "bin",
      "over",
    ]);
    const at = `step ${step}: ${what} ${JSON.stringify({ folder, person, doc, inherit, level })}`;
    /** Nothing changed but what `may` says. */
    const only = (now: typeof before, may: (doc: string, who: string) => boolean) => {
      for (const [key, value] of now.levels) {
        const [id = "", who = ""] = key.split(":");
        if (!may(id, who)) assert.equal(value, before.levels.get(key), `${at}: ${key} untouched`);
      }
    };
    let now = before;
    if (what === "person") {
      await grantWorkspaceFolders(sql, "ws", ids, person, level, inherit);
      now = await look();
      if (inherit && level)
        for (const item of now.docs)
          if (!item.deleted && ids.includes(item.portfolio_id))
            assert.equal(now.levels.get(`${item.id}:${person}`), level, `${at}: ${item.id}`);
      only(now, (_, who) => who === person);
    } else if (what === "org") {
      await setWorkspaceDefault(sql, "ws", ids, level === "none" ? null : level, inherit);
      now = await look();
      const inside = new Set(
        now.docs.filter((item) => ids.includes(item.portfolio_id)).map((item) => item.id),
      );
      only(now, (id) => inside.has(id));
    } else if (what === "apply") {
      const all = await liveSubtree(sql, "ws", folder);
      await copyWorkspaceAccess(sql, "ws", all);
      now = await look();
      for (const one of PEOPLE) {
        const top = (await workspaceGrants(sql, "ws", one)).folders[folder] ?? "none";
        for (const item of now.docs)
          if (!item.deleted && all.includes(item.portfolio_id))
            assert.equal(now.levels.get(`${item.id}:${one}`), top, `${at}: ${item.id} ${one}`);
      }
    } else if (what === "doc") {
      await setDocumentAccess(sql, "ws", [doc], person, level);
      now = await look();
      if (level) assert.equal(now.levels.get(`${doc}:${person}`), level, at);
      only(now, (id, who) => id === doc && who === person);
    } else if (what === "docAll") {
      await setDocumentDefault(sql, "ws", [doc], level);
      now = await look();
      only(now, (id) => id === doc);
    } else if (what === "clear") {
      await clearDocumentAccess(sql, "ws", [doc]);
      now = await look();
      only(now, (id) => id === doc);
    } else if (what === "move") {
      await sql`update vault_doc set portfolio_id = ${folder} where user_id = 'ws' and id = ${doc}`;
      now = await look();
      for (const one of PEOPLE) {
        const had = before.levels.get(`${doc}:${one}`)!;
        const has = now.levels.get(`${doc}:${one}`)!;
        assert.ok(RANK[has] <= RANK[had], `${at}: ${one} had ${had} and has ${has}`);
      }
      only(now, (id) => id === doc);
    } else if (what === "over") {
      // doc takes the place of old; whatever the folder says, it opens to no one old did not.
      const old = pick(DOCS.filter((one) => one !== doc));
      const place = (id: string) => before.docs.find((item) => item.id === id)!.portfolio_id;
      await replaceDocumentAccess(sql, "ws", old, doc, place(old) === place(doc));
      now = await look();
      const own = await sql`
        select 1 from workspace_doc_access where owner_id = 'ws' and doc_id = ${old}
        union all select 1 from workspace_doc_default where owner_id = 'ws' and doc_id = ${old}`;
      if (own.length > 0)
        for (const one of PEOPLE)
          assert.ok(
            RANK[now.levels.get(`${doc}:${one}`)!] <= RANK[before.levels.get(`${old}:${one}`)!],
            `${at}: ${one}, over ${old}`,
          );
      only(now, (id) => id === doc && own.length > 0);
    } else {
      await sql`update vault_doc set deleted = not deleted where user_id = 'ws' and id = ${doc}`;
      now = await look();
      only(now, () => false);
    }
    // Nobody from outside gets anything through what is given to everyone.
    for (const id of DOCS) assert.equal(now.levels.get(`${id}:fuera`), "none", `${at}: outsider`);
    // The same answer asked one document at a time, and the same list of readers.
    if (!now.docs.find((item) => item.id === doc)!.deleted) {
      const readers = new Set(await workspaceDocumentReaders(sql, "ws", doc));
      for (const one of PEOPLE) {
        const given = now.levels.get(`${doc}:${one}`)!;
        assert.equal((await workspaceDocumentLevel(sql, "ws", doc, one)) ?? "none", given, at);
        assert.equal(readers.has(one), given !== "none", `${at}: reader ${one}`);
      }
    }
    before = now;
  }
});
