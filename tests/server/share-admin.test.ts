import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import {
  administeredOrgs,
  exclusionsOf,
  orgShareMembers,
  orgShares,
  publicFoldersAbove,
  publishBranch,
  setOrgShareDefault,
  setOrgShareMember,
  setPublicExclusion,
} from "../../src/server/share-admin.ts";

/** Sharing run by organizations' administrators (migration 0074). */

const db = new PGlite();
const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
  (
    await db.query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    )
  ).rows) as unknown as Sql;
after(() => db.close());

await db.exec(`
  create table "user" (id text primary key, name text);
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null);
  create table workspace (org_id text not null, owner_id text not null, root_portfolio_id text,
    share_id text, bytes bigint);
  create table share_item (id text primary key, owner_id text not null, kind text not null,
    target_id text not null, title text not null default '', visibility text not null,
    access text not null default 'read', public_token text unique, link_granted_at bigint,
    link_expires_at bigint, link_revoked_at bigint, updated_at timestamptz default now(),
    unique (owner_id, kind, target_id));
  create table share_grant (share_id text not null, user_id text not null, access text,
    granted_at bigint not null default 0, expires_at bigint, primary key (share_id, user_id));
  create table data_form (owner_id text, doc_id text);
  create table share_org_grant (share_id text not null, org_id text not null, access text,
    granted_at bigint not null default 0, expires_at bigint, primary key (share_id, org_id));
  create table vault_portfolio (user_id text not null, id text not null, name text not null,
    parent_id text, deleted boolean not null default false, primary key (user_id, id));
  create table vault_doc (user_id text not null, id text not null, title text not null,
    portfolio_id text, deleted boolean not null default false, primary key (user_id, id));
`);
for (const migration of ["0074_org_share_delegation", "0029_access_trace", "0082_app_links"])
  await db.exec(
    await readFile(new URL(`../../migrations/${migration}.sql`, import.meta.url), "utf8"),
  );
await db.exec(`
  insert into "user" values ('dueña', 'Dueña'), ('admin', 'Admin'), ('ana', 'Ana'),
    ('eva', 'Eva'), ('fuera', 'Fuera'), ('ws', 'Org');
  insert into app_org values ('org', 'Org', null), ('sub', 'Sub', 'org'), ('otra', 'Otra', null);
  insert into app_org_member values ('org', 'admin'), ('org', 'ana'), ('sub', 'eva'),
    ('otra', 'fuera');
  insert into workspace values ('org', 'ws', 'ws-root', 'ws-share', null);
  insert into share_item (id, owner_id, kind, target_id, title, visibility, access) values
    ('ws-share', 'ws', 'portfolio', 'ws-root', 'Org', 'shared', 'read');
  insert into share_grant (share_id, user_id, access) values ('ws-share', 'admin', 'admin');
  insert into share_org_grant (share_id, org_id) values ('ws-share', 'org');
`);

/** What a person has of a share through the organization grant, as share.ts asks it. */
async function level(shareId: string, userId: string): Promise<number> {
  const [row] = await sql<{ level: unknown }>`
    select max(share_org_level(s.id, g.org_id, ${userId}, coalesce(g.access, s.access), g.member_access)) as level
    from share_item s join share_org_grant g on g.share_id = s.id where s.id = ${shareId}
  `;
  return Number(row?.level ?? 0);
}

beforeEach(async () => {
  await db.exec(`
    delete from share_org_member; delete from share_public_exclusion;
    delete from share_item where id <> 'ws-share';
    delete from share_org_grant where share_id <> 'ws-share';
    delete from vault_doc; delete from vault_portfolio;
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access) values
      ('lectura', 'dueña', 'portfolio', 'p', 'Informes', 'shared', 'read'),
      ('edicion', 'dueña', 'document', 'd', 'Plan', 'shared', 'edit');
    insert into share_org_grant (share_id, org_id, access) values
      ('lectura', 'org', null), ('edicion', 'org', null);
    insert into vault_portfolio (user_id, id, name, parent_id) values
      ('dueña', 'pub', 'Publicada', null), ('dueña', 'a', 'A', 'pub'), ('dueña', 'b', 'B', 'a'),
      ('dueña', 'x', 'X', 'pub');
    insert into vault_doc (user_id, id, title, portfolio_id) values
      ('dueña', 'd-pub', 'En la raíz', 'pub'), ('dueña', 'd-a', 'En A', 'a'),
      ('dueña', 'd-b', 'En B', 'b'), ('dueña', 'd-x', 'En X', 'x');
  `);
});

test("administra la organización quien lleva su espacio de trabajo", async () => {
  assert.deepEqual(await administeredOrgs(sql, "admin", false), ["org"]);
  assert.deepEqual(await administeredOrgs(sql, "ana", false), []);
  assert.deepEqual((await administeredOrgs(sql, "ana", true)).sort(), ["org", "otra", "sub"]);
});

test("ve lo compartido con su organización, sin el propio espacio de trabajo", async () => {
  const shares = await orgShares(sql, ["org"]);
  assert.deepEqual(
    shares.map((share) => [share.shareId, share.access]),
    // Por organización y título: «Informes» antes que «Plan».
    [
      ["lectura", "read"],
      ["edicion", "edit"],
    ],
  );
});

test("sin reparto, todos los de la organización (y de las de dentro) tienen lo recibido", async () => {
  assert.equal(await level("edicion", "ana"), 2);
  assert.equal(await level("edicion", "eva"), 2);
});

test("reparte por persona sin pasar de lo recibido", async () => {
  // Lectura: no se puede dar edición.
  const refused = await setOrgShareMember(sql, {
    shareId: "lectura",
    orgId: "org",
    userId: "ana",
    access: "edit",
  });
  assert.equal(refused.ok, false);
  assert.ok(
    await setOrgShareMember(sql, {
      shareId: "edicion",
      orgId: "org",
      userId: "ana",
      access: "read",
    }),
  );
  assert.equal(await level("edicion", "ana"), 1);
  assert.equal(await level("edicion", "eva"), 2);
  // Quien no es de la organización no recibe nada de ella.
  const outsider = await setOrgShareMember(sql, {
    shareId: "edicion",
    orgId: "org",
    userId: "fuera",
    access: "read",
  });
  assert.equal(outsider.ok, false);
});

test("solo los elegidos: la organización a 'sin acceso' y una persona con edición", async () => {
  assert.deepEqual(
    await setOrgShareDefault(sql, { shareId: "edicion", orgId: "org", access: "none" }),
    { ok: true },
  );
  await setOrgShareMember(sql, { shareId: "edicion", orgId: "org", userId: "eva", access: "edit" });
  assert.equal(await level("edicion", "ana"), 0);
  assert.equal(await level("edicion", "eva"), 2);
  const [grant] = await orgShares(sql, ["org"], { shareId: "edicion", orgId: "org" });
  assert.ok(grant);
  assert.deepEqual(
    (await orgShareMembers(sql, grant, ["ana", "eva"])).map((one) => [one.userId, one.level]),
    [
      ["ana", "none"],
      ["eva", "edit"],
    ],
  );
  // Si la dueña baja lo dado a la organización, nadie conserva más.
  await db.exec(`update share_item set access = 'read' where id = 'edicion'`);
  assert.equal(await level("edicion", "eva"), 1);
});

test("publicar una carpeta replicando: cada elemento con su propio enlace", async () => {
  await db.exec(`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, public_token) values
      ('pub-share', 'dueña', 'portfolio', 'pub', 'Publicada', 'public', 'token-de-la-carpeta'),
      ('ya', 'dueña', 'document', 'd-x', 'En X', 'shared', null);
  `);
  const done = await publishBranch(sql, "dueña", "pub", async () => true);
  assert.deepEqual(done, { published: 6, kept: 1, closed: 0 });
  const links = await sql<{ target_id: string; public_token: string | null }>`
    select target_id, public_token from share_item
    where owner_id = 'dueña' and visibility = 'public' order by target_id
  `;
  assert.deepEqual(
    links.map((row) => row.target_id),
    ["a", "b", "d-a", "d-b", "d-pub", "pub", "x"],
  );
  assert.equal(new Set(links.map((row) => row.public_token)).size, links.length);
  // Lo que ya estaba compartido con personas sigue así.
  const [kept] = await sql<{
    visibility: string;
  }>`select visibility from share_item where id = 'ya'`;
  assert.equal(kept?.visibility, "shared");
});

test("lo clasificado no se publica al replicar", async () => {
  const done = await publishBranch(
    sql,
    "dueña",
    "pub",
    async (target) => target.targetId !== "b" && target.targetId !== "d-b",
  );
  assert.equal(done.closed, 2);
});

test("quitar un elemento del enlace público de la carpeta, y volver a incluirlo", async () => {
  await db.exec(`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, public_token) values
      ('pub-share', 'dueña', 'portfolio', 'pub', 'Publicada', 'public', 'token-de-la-carpeta');
  `);
  await publishBranch(sql, "dueña", "pub", async () => true);
  const above = await publicFoldersAbove(sql, "dueña", { kind: "document", targetId: "d-b" });
  // La carpeta publicada y las replicadas encima, de la más cercana a la más lejana.
  assert.deepEqual(
    above.map((place) => [place.targetId, place.excluded]),
    [
      ["b", false],
      ["a", false],
      ["pub", false],
    ],
  );
  await db.exec(`
    insert into app_link (owner_id, doc_id, public_token, design, opened_at, published_at) values
      ('dueña', 'd-b', 'token-d-b', '{}', 1, 1), ('dueña', 'd-x', 'token-d-x', '{}', 1, 1);
  `);
  const out = await setPublicExclusion(sql, "dueña", { kind: "portfolio", targetId: "a" }, true);
  assert.equal(out.folders, 1);
  // Su enlace propio y los de lo que tiene dentro se quitan también.
  assert.deepEqual(out.unpublish.map((item) => item.targetId).sort(), ["a", "b", "d-a", "d-b"]);
  assert.deepEqual(await exclusionsOf(sql, "pub-share"), [{ kind: "portfolio", targetId: "a" }]);
  // Y el de las aplicaciones publicadas dentro, pero no el de las de fuera.
  assert.deepEqual(await sql`select doc_id from app_link`, [{ doc_id: "d-x" }]);
  const [ended] = await sql<{ scope: string; end_kind: string; ended_by: string }>`
    select scope, end_kind, ended_by from access_grant_log where scope_id = 'd-b'
  `;
  assert.deepEqual(ended, { scope: "app", end_kind: "revoked", ended_by: "Dueña" });
  const back = await setPublicExclusion(sql, "dueña", { kind: "portfolio", targetId: "a" }, false);
  assert.deepEqual(back.unpublish, []);
  assert.deepEqual(await exclusionsOf(sql, "pub-share"), []);
});

test("replicar de nuevo vuelve a mostrar lo que el enlace de la carpeta dejaba fuera", async () => {
  await db.exec(`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, public_token) values
      ('pub-share', 'dueña', 'portfolio', 'pub', 'Publicada', 'public', 'token-de-la-carpeta');
    insert into share_public_exclusion values ('pub-share', 'document', 'd-x');
  `);
  await publishBranch(sql, "dueña", "pub", async () => true);
  assert.deepEqual(await exclusionsOf(sql, "pub-share"), []);
});
