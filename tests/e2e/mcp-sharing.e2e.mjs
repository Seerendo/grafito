/**
 * Permissions and visibility over MCP, against the local test stack (project grafito-e2e): an
 * agent gives and takes away a person's edit permission on a folder, makes it public with a link
 * for everything inside, makes one note in it private, and an organization's administrator gives
 * out what was shared with the organization, never more than it got. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/mcp-sharing.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { base, member, query } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);

async function tokenFor(who) {
  who.token = `gft_${randomBytes(32).toString("base64url")}`;
  await query(
    `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
    [
      randomUUID(),
      who.userId,
      who.token.slice(0, 10),
      createHash("sha256").update(who.token).digest("hex"),
    ],
  );
  return who;
}

async function tool(who, name, args) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${who.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const { result, error } = await response.json();
  assert.ok(result, `${name}: ${JSON.stringify(error)}`);
  return { error: Boolean(result.isError), data: JSON.parse(result.content[0].text) };
}

describe("permisos por MCP", () => {
  let owner;
  let bea;
  let admin;
  let dani;
  const org = `e2emcpshare-${stamp}`;
  const orgName = `Equipo ${stamp}`;
  const wsOwner = `ws-${randomUUID()}`;
  const folder = `obra-${stamp}`;
  const sub = `sub-${stamp}`;
  const top = `nota-obra-${stamp}`;
  const deep = `nota-sub-${stamp}`;
  const folderName = `Obra ${stamp}`;

  before(async () => {
    owner = await tokenFor(await member("e2emcpshare-owner"));
    bea = await tokenFor(await member("e2emcpshare-bea"));
    admin = await tokenFor(await member("e2emcpshare-admin"));
    dani = await member("e2emcpshare-dani");
    const [{ revision }] = await query(
      `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
      [owner.userId],
    );
    await query(
      `insert into vault_portfolio (user_id, id, name, parent_id, rev) values
         ($1, $2, $3, null, $5), ($1, $4, 'Sub', $2, $5)`,
      [owner.userId, folder, folderName, sub, Number(revision)],
    );
    for (const [id, title, at] of [
      [top, `Acta ${stamp}`, folder],
      [deep, `Plano ${stamp}`, sub],
    ])
      await query(
        `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at,
           updated_at, created_by, updated_by, rev)
         values ($1, $2, $3, 'markdown', 'texto', $4, $5, $5, 'e2e', 'e2e', $6)`,
        [owner.userId, id, title, at, Date.now(), Number(revision)],
      );
    // An organization whose workspace `admin` runs, with Dani in it.
    const share = randomUUID();
    await query(`insert into app_org (id, name) values ($1, $2)`, [org, orgName]);
    for (const who of [admin, dani])
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
        org,
        who.userId,
      ]);
    await query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, false, now(), now())`,
      [wsOwner, orgName, `${wsOwner}@workspace.invalid`],
    );
    await query(`insert into vault_state (user_id, revision) values ($1, 1)`, [wsOwner]);
    await query(
      `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, null, 1)`,
      [wsOwner, `${org}-raiz`, orgName],
    );
    await query(
      `insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
       values ($1, $2, 'portfolio', $3, $4, 'shared', 'read')`,
      [share, wsOwner, `${org}-raiz`, orgName],
    );
    await query(`insert into share_org_grant (share_id, org_id, granted_at) values ($1, $2, $3)`, [
      share,
      org,
      Date.now(),
    ]);
    await query(
      `insert into share_grant (share_id, user_id, access, granted_at) values ($1, $2, 'admin', $3)`,
      [share, admin.userId, Date.now()],
    );
    await query(
      `insert into workspace (org_id, owner_id, root_portfolio_id, share_id, bytes, created_at)
       values ($1, $2, $3, $4, null, $5)`,
      [org, wsOwner, `${org}-raiz`, share, Date.now()],
    );
  });
  after(async () => {
    await query(`delete from app_org where id = $1`, [org]).catch(() => undefined);
    await query(`delete from "user" where id = $1`, [wsOwner]).catch(() => undefined);
  });

  const beaLogin = async () =>
    (await query(`select login_name from app_user_role where user_id = $1`, [bea.userId]))[0]
      .login_name;
  const grantOf = async (userId) =>
    (
      await query(
        `select g.access from share_grant g join share_item s on s.id = g.share_id
         where s.owner_id = $1 and s.target_id = $2 and g.user_id = $3`,
        [owner.userId, folder, userId],
      )
    )[0]?.access ?? null;

  test("da edición, la baja a lectura y la quita", async () => {
    const to = await beaLogin();
    const given = await tool(owner, "set_permission", {
      item: folderName,
      to,
      access: "edición",
    });
    assert.equal(given.error, false, JSON.stringify(given.data));
    assert.equal(await grantOf(bea.userId), "edit");
    const seen = await tool(owner, "list_shares", { item: folderName });
    assert.deepEqual(
      seen.data.people.map((person) => [person.login, person.access]),
      [[to, "edición"]],
    );
    // «Quítale el permiso de edición»: se queda leyendo.
    await tool(owner, "set_permission", { item: folderName, to, access: "read" });
    assert.equal(await grantOf(bea.userId), "read");
    // Quien solo lo tiene compartido no cambia quién lo ve.
    const refused = await tool(bea, "set_visibility", { item: folderName, visibility: "public" });
    assert.equal(refused.error, true);
    await tool(owner, "set_permission", { item: folderName, to, access: "none" });
    assert.equal(await grantOf(bea.userId), null);
  });

  test("vínculos puestos a la vez en una nota compartida: quedan todos", async () => {
    const to = await beaLogin();
    await tool(owner, "set_permission", { item: folderName, to, access: "edit" });
    const targets = [];
    for (let index = 0; index < 6; index += 1) {
      const { data } = await tool(bea, "create_note", {
        title: `Destino ${index} ${stamp}`,
        content: "x",
        portfolio_id: folder,
      });
      assert.ok(data.id, JSON.stringify(data));
      targets.push(data.id);
    }
    const answers = await Promise.all(
      targets.map((id) => tool(bea, "link_documents", { from: top, to: id })),
    );
    for (const answer of answers) assert.equal(answer.error, false, JSON.stringify(answer.data));
    const [{ links_json: links }] = await query(
      `select links_json from vault_doc where user_id = $1 and id = $2`,
      [owner.userId, top],
    );
    assert.deepEqual(
      JSON.parse(links)
        .map((link) => link.targetId)
        .sort(),
      targets.sort(),
    );
    // The next test counts what the folder has.
    await query(`delete from vault_doc where user_id = $1 and id = any(string_to_array($2, ','))`, [
      owner.userId,
      targets.join(","),
    ]);
    await tool(owner, "set_permission", { item: folderName, to, access: "none" });
  });

  test("lo comparte con una organización y su admin reparte sin pasarse", async () => {
    const shared = await tool(owner, "set_permission", {
      item: folderName,
      to: orgName,
      to_type: "organización",
      access: "read",
    });
    assert.equal(shared.error, false, JSON.stringify(shared.data));
    const danisLogin = (
      await query(`select login_name from app_user_role where user_id = $1`, [dani.userId])
    )[0].login_name;
    const tooMuch = await tool(admin, "set_org_member_permission", {
      share: folderName,
      person: danisLogin,
      access: "edit",
    });
    assert.equal(tooMuch.error, true);
    const none = await tool(admin, "set_org_member_permission", {
      share: folderName,
      person: "toda la organización",
      access: "none",
    });
    assert.equal(none.error, false, JSON.stringify(none.data));
    const read = await tool(admin, "set_org_member_permission", {
      share: folderName,
      person: danisLogin,
      access: "lectura",
    });
    assert.equal(read.data.now_has, "lectura");
    // Bea, de fuera, no administra nada.
    const outsider = await tool(bea, "set_org_member_permission", { share: folderName });
    assert.equal(outsider.error, true);
  });

  test("la hace pública con todo dentro y deja privada una nota", async () => {
    const made = await tool(owner, "set_visibility", {
      item: folderName,
      kind: "carpeta",
      visibility: "pública",
      replicate: "sí",
    });
    assert.equal(made.error, false, JSON.stringify(made.data));
    assert.match(made.data.public_link, /\/p\//);
    assert.equal(made.data.replicated.published_with_own_link, 3);
    const links = await query(
      `select target_id, public_token from share_item where owner_id = $1 and visibility = 'public'`,
      [owner.userId],
    );
    assert.deepEqual(links.map((row) => row.target_id).sort(), [deep, folder, sub, top].sort());
    const token = links.find((row) => row.target_id === folder).public_token;
    const tree = async () => (await fetch(`${base}/api/public/${token}/tree?fresh=1`)).text();
    assert.ok((await tree()).includes(deep));
    const hidden = await tool(owner, "set_visibility", {
      item: `Plano ${stamp}`,
      visibility: "privada",
    });
    assert.equal(hidden.error, false, JSON.stringify(hidden.data));
    assert.equal(hidden.data.taken_out_of_public_folders, 2);
    const body = await tree();
    assert.ok(!body.includes(deep), "la nota privada ya no se ve en el enlace de la carpeta");
    assert.ok(body.includes(top));
  });
});
