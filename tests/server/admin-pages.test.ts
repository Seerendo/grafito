import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { Sql } from "../../src/lib/db.ts";
import {
  PAGE,
  peopleBelow,
  peopleMembersFirst,
  peopleNames,
  peoplePage,
} from "../../src/server/people.ts";
import {
  peopleTotals,
  portfolioSpaces,
  uploadedBy,
  workspacesUsed,
} from "../../src/server/space-pages.ts";

/** The administration's lists: searched, by pages, and with the same sums as one by one. */

const db = new PGlite({ extensions: { pg_trgm } });
const query = async (text: string, values: unknown[] = []) => (await db.query(text, values)).rows;
const sql = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) =>
    query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    ),
  { query },
) as unknown as Sql;
after(() => db.close());

await db.exec(`
  create table "user" (id text primary key, name text not null);
  create table app_admin (user_id text primary key, login_name text);
  create table app_user_role (user_id text primary key, role_id text, login_name text, source text not null default 'local');
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text, user_id text, primary key (org_id, user_id));
  create table workspace (org_id text primary key, owner_id text, root_portfolio_id text, share_id text, bytes bigint);
  create table space_user (user_id text primary key, bytes bigint not null);
  create table space_portfolio (owner_id text, portfolio_id text, bytes bigint not null);
  create table vault_portfolio (user_id text, id text, name text, parent_id text,
    deleted boolean not null default false, primary key (user_id, id));
  create table vault_doc (user_id text, id text, kind text, portfolio_id text, uploaded_by text,
    file_size bigint, primary key (user_id, id));

  insert into "user" select 'p' || lpad(i::text, 3, '0'), 'Persona ' || lpad(i::text, 3, '0')
    from generate_series(1, 250) i;
  insert into app_user_role select id, 'miembro', 'login' || substr(id, 2) from "user";
  insert into "user" values ('root', 'Administrador'), ('ws', 'Persona de un espacio');
  insert into app_admin values ('root', 'jefa');
  insert into app_org values ('org', 'Empresa', null), ('sub', 'Obras', 'org'), ('otra', 'Otra', null);
  insert into app_org_member values ('org', 'p200'), ('org', 'p240'), ('sub', 'p150'), ('otra', 'p001');
  insert into workspace values ('org', 'ws', 'raiz', 'share', 1000);

  insert into vault_portfolio values
    ('p001', 'a', 'Casa', null, false), ('p001', 'b', 'Planos', 'a', false),
    ('p001', 'c', 'Viejo', 'a', true), ('p001', 'd', 'Suelto', 'c', false),
    ('p002', 'a', '100% obra', null, false), ('ws', 'raiz', 'Empresa', null, false),
    ('ws', 'x', 'Dentro', 'raiz', false), ('ws', 'y', 'Borrado', 'raiz', true);
  insert into vault_portfolio select 'p003', 'n' || i, 'Carpeta ' || lpad(i::text, 3, '0'), null
    from generate_series(1, 150) i;
  insert into vault_portfolio select id, 'u', 'Una', null from "user" where id between 'p004' and 'p020';
  insert into vault_doc values
    ('p001', '1', 'file', 'a', 'p001', 10), ('p001', '2', 'file', 'b', 'p002', 5),
    ('p001', '3', 'file', 'b', null, 7), ('p001', '4', 'markdown', 'b', null, null),
    ('p001', '5', 'file', null, null, 100),
    ('ws', '6', 'file', 'raiz', 'p001', 1), ('ws', '7', 'file', 'x', 'p002', 2),
    ('ws', '8', 'file', 'y', 'p002', 4);
  insert into space_user values ('p001', 500);
  insert into space_portfolio values ('p001', 'a', 77);
`);
await db.exec(
  await readFile(new URL("../../migrations/0133_people_key.sql", import.meta.url), "utf8"),
);

const ask = (text = "", page = 0) => ({ query: text, page });

test("people come by pages, all of them once, and never a workspace's account", async () => {
  const pages = [await peoplePage(sql, ask()), await peoplePage(sql, ask("", 1))];
  const last = await peoplePage(sql, ask("", 2));
  assert.deepEqual(
    [...pages, last].map((page) => [page.ids.length, page.more]),
    [
      [PAGE, true],
      [PAGE, true],
      [51, false],
    ],
  );
  const ids = [...pages, last].flatMap((page) => page.ids);
  assert.equal(new Set(ids).size, 251);
  assert.ok(!ids.includes("ws"));
  assert.equal(ids[0], "root", "by name");
});

test("people are found by a piece of their name or their login, wherever they fall", async () => {
  assert.deepEqual((await peoplePage(sql, ask("PERSONA 249"))).ids, ["p249"]);
  assert.deepEqual((await peoplePage(sql, ask("login249"))).ids, ["p249"]);
  assert.deepEqual((await peoplePage(sql, ask("jefa"))).ids, ["root"]);
  assert.deepEqual((await peoplePage(sql, ask("%"))).ids, []);
  assert.deepEqual((await peoplePage(sql, ask("espacio"))).ids, []);
  const second = await peoplePage(sql, ask("persona", 2));
  assert.deepEqual([second.ids.length, second.more], [50, false]);
});

test("an organization's members come first, and pages neither repeat nor skip", async () => {
  const pages = [];
  for (const page of [0, 1, 2]) pages.push(await peopleMembersFirst(sql, "org", ask("", page)));
  const ids = pages.flatMap((page) => page.ids);
  assert.deepEqual(ids.slice(0, 3), ["p200", "p240", "root"]);
  assert.equal(new Set(ids).size, 251);
  assert.equal(ids.length, 251);
  assert.deepEqual(
    pages.map((page) => page.more),
    [true, true, false],
  );
  assert.deepEqual((await peopleMembersFirst(sql, "org", ask("24"))).ids.slice(0, 2), [
    "p240",
    "p024",
  ]);
});

test("a workspace is administered by those of its organization and those below", async () => {
  assert.deepEqual(await peopleBelow(sql, "org", "", []), ["p150", "p200", "p240"]);
  assert.deepEqual(await peopleBelow(sql, "org", "", ["p200"]), ["p150", "p240"]);
  assert.deepEqual(await peopleBelow(sql, "org", "login24", []), ["p240"]);
  assert.deepEqual(await peopleBelow(sql, "org", "persona 001", []), []);
});

test("names come in the order asked for", async () => {
  assert.deepEqual(await peopleNames(sql, ["p002", "root", "nadie"]), [
    { id: "p002", name: "Persona 002", loginName: "login002" },
    { id: "root", name: "Administrador", loginName: "jefa" },
  ]);
  assert.deepEqual(await peopleNames(sql, []), []);
});

test("each person's personal space leaves out what they put in workspaces", async () => {
  const own = await uploadedBy(sql, ["p001", "p002", "p003"]);
  assert.deepEqual([...own].sort(), [
    ["p001", 117],
    ["p002", 5],
  ]);
});

test("the sums of everybody, with and without a default space", async () => {
  assert.deepEqual(await peopleTotals(sql, null), {
    assigned: 500,
    used: 122,
    usedOfAssigned: 117,
  });
  assert.deepEqual(await peopleTotals(sql, 10), {
    assigned: 500 + 250 * 10,
    used: 122,
    usedOfAssigned: 122,
  });
});

test("a workspace's use is that of its live folders", async () => {
  assert.deepEqual([...(await workspacesUsed(sql, null))], [["ws", 3]]);
  assert.deepEqual([...(await workspacesUsed(sql, ["ws"]))], [["ws", 3]]);
  assert.deepEqual([...(await workspacesUsed(sql, []))], []);
});

test("portfolios come by owner and path, each with what is inside it", async () => {
  const first = await portfolioSpaces(sql, ask());
  assert.equal(first.portfolios.length, PAGE);
  assert.equal(first.more, true);
  assert.deepEqual(first.portfolios.slice(0, 4), [
    { ownerId: "p001", ownerName: "Persona 001", id: "a", path: "Casa", used: 22, limit: 77 },
    {
      ownerId: "p001",
      ownerName: "Persona 001",
      id: "b",
      path: "Casa / Planos",
      used: 12,
      limit: null,
    },
    { ownerId: "p001", ownerName: "Persona 001", id: "d", path: "Suelto", used: 0, limit: null },
    { ownerId: "p002", ownerName: "Persona 002", id: "a", path: "100% obra", used: 0, limit: null },
  ]);
  const second = await portfolioSpaces(sql, ask("", 1));
  assert.equal(second.more, false);
  const all = [...first.portfolios, ...second.portfolios].map((row) => `${row.ownerId}/${row.id}`);
  assert.equal(all.length, 171);
  assert.equal(new Set(all).size, 171);
  assert.deepEqual(
    all,
    [...all].sort((a, b) =>
      a.slice(0, 4) < b.slice(0, 4) ? -1 : a.slice(0, 4) > b.slice(0, 4) ? 1 : 0,
    ),
  );
  assert.deepEqual(await portfolioSpaces(sql, ask("", 9)), { portfolios: [], more: false });
});

test("portfolios are searched in «owner path»", async () => {
  const paths = async (text: string) =>
    (await portfolioSpaces(sql, ask(text))).portfolios.map((row) => row.path);
  assert.deepEqual(await paths("planos"), ["Casa / Planos"]);
  assert.deepEqual(await paths("casa"), ["Casa", "Casa / Planos"]);
  assert.deepEqual(await paths("casa / pl"), ["Casa / Planos"]);
  assert.deepEqual(await paths("001 casa"), ["Casa", "Casa / Planos"]);
  assert.deepEqual(await paths("persona 002"), ["100% obra"]);
  assert.deepEqual(await paths("0% o"), ["100% obra"]);
  assert.deepEqual(await paths("/"), ["Casa / Planos"]);
  assert.deepEqual(await paths("dentro"), []);
});
