import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The colour of a folder: kept by the server, seen by whoever sees the folder. */

const vault = await loadFunctions("vault.functions.ts");
const space = await loadFunctions("space.functions.ts");
const { copyItems } = (await import(
  new URL("../../src/server/copy.ts", import.meta.url).href
)) as typeof import("../../src/server/copy.ts");
const { createWorkspace } = (await import(
  new URL("../../src/server/workspace.ts", import.meta.url).href
)) as typeof import("../../src/server/workspace.ts");
const { sharedTreeForUser } = (await import(
  new URL("../../src/server/share.ts", import.meta.url).href
)) as typeof import("../../src/server/share.ts");
after(closeDatabase);

const push = (as: string, portfolios: unknown[]) =>
  vault.pushVault!({
    as,
    data: { docs: [], deletedDocs: [], portfolios, deletedPortfolios: [] },
  });
const folders = async (as: string) => {
  const { portfolios } = await vault.pullVault!({ as, data: { since: 0 } });
  return new Map<string, { id: string; color: string }>(
    portfolios.map((folder: { id: string; name: string }) => [folder.name, folder]),
  );
};

before(async () => {
  for (const id of ["ana", "leo", "eva"]) await person(id, "miembro");
});

test("it is kept, a browser that does not send it does not erase it, and it can go back", async () => {
  const folder = { id: "obra", name: "Obra", parentId: null };
  assert.equal((await push("ana", [{ ...folder, color: "violet" }])).ok, true);
  assert.equal((await folders("ana")).get("Obra")?.color, "violet");
  await push("ana", [{ ...folder, name: "Obras" }]);
  assert.equal((await folders("ana")).get("Obras")?.color, "violet");
  await push("ana", [{ ...folder, name: "Obras", color: "" }]);
  assert.equal((await folders("ana")).get("Obras")?.color, "");
  await assert.rejects(push("ana", [{ ...folder, color: "url(x)" }]));
});

test("a copy has the colour of its original, inside too", async () => {
  await push("ana", [
    { id: "a", name: "Planos", parentId: null, color: "blue" },
    { id: "b", name: "Viejos", parentId: "a", color: "gray" },
    { id: "c", name: "Destino", parentId: null },
  ]);
  await copyItems(sql, {
    ownerId: "ana",
    items: { portfolios: ["a"], documents: [] },
    to: "c",
    actor: "ana",
  });
  const rows = await sql<{ color: string }>`
    select color from vault_portfolio where user_id = 'ana' and id not in ('a', 'b', 'c', 'obra')
    order by color
  `;
  assert.deepEqual(
    rows.map((row) => row.color),
    ["blue", "gray"],
  );
});

test("in a workspace, who may write in the folder gives it a colour that all see", async () => {
  await sql`insert into app_org (id, name) values ('org', 'Obra')`;
  for (const id of ["leo", "eva"])
    await sql`insert into app_org_member (org_id, user_id) values ('org', ${id})`;
  assert.deepEqual(await createWorkspace(sql, "org"), { ok: true });
  const [workspace] = await sql<{ owner_id: string; share_id: string; root: string }>`
    select owner_id, share_id, root_portfolio_id as root from workspace
  `;
  const { owner_id: owner, share_id: shareId, root } = workspace!;
  await sql`insert into vault_portfolio (user_id, id, name, parent_id, rev)
    values (${owner}, 'w', 'Normas', ${root}, 1)`;
  for (const [who, access] of [
    ["leo", "edit"],
    ["eva", "read"],
  ])
    await sql`insert into workspace_access (owner_id, portfolio_id, user_id, access)
      values (${owner}, 'w', ${who}, ${access})`;
  const paint = (as: string, color: string, portfolioId = "w") =>
    space.colorSharedPortfolio!({ as, data: { shareId, portfolioId, color } });
  assert.equal((await paint("eva", "red")).ok, false, "only read");
  assert.equal((await paint("ana", "red")).ok, false, "from outside");
  assert.equal((await paint("leo", "red", "obra")).ok, false, "a folder of another vault");
  assert.equal((await paint("leo", "green")).ok, true);
  const body = (await sharedTreeForUser(sql, "eva", shareId, true, true))!.body();
  assert.match(body, /\["w","Normas",[^\]]*"green"\]/);
});
