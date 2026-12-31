import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MODULES } from "../../src/domain/modules/catalog.ts";
import { holders, type Module } from "../../src/domain/modules/module.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";
import { readInventory, routes, serverFunctions, type Inventory } from "./modules-inventory.ts";

/** A module that is off (server/modules.ts): what is refused, what answers by itself, and the rest as before. */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Door = typeof import("../../src/server/modules.ts");
let door: Door;
let extensions: typeof import("../../src/server/extensions.ts");
let mcp: typeof import("../../src/server/mcp/tools.ts");
let inventory: Inventory;
let profile: any;

/** The switches there are, with what they take with them. */
const SWITCHES = [
  "api",
  "aplicaciones",
  "asistentes",
  "calendario",
  "chat",
  "correo",
  "descubrimiento",
  "dibujos",
  "firmas",
  "git",
  "grafo",
  "inventario",
  "latex",
  "mermaid",
  "mesa",
  "office",
  "proyectos",
  "salud",
  "salud-admision",
  "salud-citas",
  "salud-enfermeria",
  "salud-consulta",
  "tablas",
  "videollamadas",
  "vinculos",
  "webdav",
];
const taken = (id: string) => [
  id,
  ...MODULES.filter((m) => m.needs?.includes(id)).map((m) => m.id),
];
const ownerOf = (part: "functions" | "routes" | "tools", name: string) =>
  holders(MODULES, part, name)[0]!;
/** The ones a module says it answers by itself. */
const answers = (part: "functions" | "routes", name: string) => {
  const { id, answers } = MODULES.find((module) => module.id === ownerOf(part, name))!;
  const own: Module = { id, name: "", [part]: answers?.[part] };
  return holders([own], part, name).length > 0;
};

async function only(off: string | null): Promise<void> {
  await sql`update app_plugin set enabled = (id <> ${off ?? ""})`;
  extensions.forgetExtensionChoice();
}
const refuses = (name: string) => {
  const [file, fn] = name.split("/");
  return door.functionRefusal(`src/server/${file}.functions.ts`, fn!);
};
/** The addresses of others that go through a module. */
const over = (id: string, route: string) =>
  MODULES.find((module) => module.id === id)?.over?.some((one) => route.startsWith(one)) ?? false;
const path = (route: string) => route.replaceAll(/\$\w*/g, "x");

before(async () => {
  door = (await loadFunctions("modules.ts")) as never;
  extensions = (await loadFunctions("extensions.ts")) as never;
  mcp = (await loadFunctions("mcp/tools.ts")) as never;
  inventory = await readInventory();
  await person("ana", "admin");
  profile = await ((await loadFunctions("profile.ts")) as any).readUserProfile(sql, "ana");
});
after(() => closeDatabase());

test("with everything on, the door refuses nothing", async () => {
  await only(null);
  for (const name of serverFunctions()) assert.equal(await refuses(name), null, name);
  for (const route of routes()) assert.equal(await door.pathRefusal(path(route)), null, route);
  const { tools } = mcp.vaultTools(sql, "ana", profile, "es", {
    extensions: await mcp.activeExtensions(sql),
  });
  // Those of LaTeX also need its service, which is not here.
  const latex = inventory.tools.filter((name) => ownerOf("tools", name) === "latex");
  assert.equal(tools.length, inventory.tools.length - latex.length);
});

for (const id of SWITCHES)
  test(`${id} off: what is its own is refused, and nothing else`, async () => {
    await only(id);
    const gone = taken(id);
    for (const name of serverFunctions()) {
      const refused = await refuses(name);
      const should = gone.includes(ownerOf("functions", name)) && !answers("functions", name);
      assert.equal(refused !== null, should, name);
    }
    for (const route of routes()) {
      const refused = await door.pathRefusal(path(route));
      const should =
        /^\/(api|dav|wopi)(\/|$)/.test(route) &&
        (over(id, route) || (gone.includes(ownerOf("routes", route)) && !answers("routes", route)));
      assert.equal(refused !== null, should, route);
      if (refused) {
        assert.equal(refused.status, 403);
        assert.equal((await refused.json()).code, "module_off");
      }
    }
    const { tools } = mcp.vaultTools(sql, "ana", profile, "es", {
      extensions: await mcp.activeExtensions(sql),
    });
    const names = new Set(tools.map((tool) => tool.spec.name));
    for (const name of inventory.tools) {
      const module = ownerOf("tools", name);
      if (module !== "latex") assert.equal(names.has(name), !gone.includes(module), name);
    }
  });

test("a function that is refused already said no by itself, in the same way", async () => {
  await sql`update app_plugin set enabled = false`;
  extensions.forgetExtensionChoice();
  const wrong: string[] = [];
  for (const name of serverFunctions()) {
    const refused = await refuses(name);
    if (!refused) continue;
    const [file, fn] = name.split("/");
    const all = await loadFunctions(`${file}.functions.ts`);
    const own = await all[fn!]!({ as: "ana", data: {}, unread: true });
    // Anything the screens read in its answer has to be in that of the door.
    if (own.ok !== false || Object.keys(own).some((key) => !(key in refused)))
      wrong.push(`${name}: ${JSON.stringify(own).slice(0, 80)}`);
  }
  assert.deepEqual(wrong, [], "Say it in `answers` of its module, or make it say no the same way");
});

test("an address is refused however it is written; one that is of nobody is not", async () => {
  await only("git");
  for (const written of ["/api/git/hook/1", "//api//git/hook/1", "/api/%67it/hook/1"])
    assert.equal((await door.pathRefusal(written))?.status, 403, written);
  for (const other of ["/api/gitx", "/api/nothing", "/%", "/", "/api/files/1"])
    assert.equal(await door.pathRefusal(other), null, other);
});

test("without its row an extension is on, Git too; one that needs another goes with it", async () => {
  await only(null);
  await sql`delete from app_plugin where id = 'git'`;
  extensions.forgetExtensionChoice();
  assert.equal(await door.moduleOn(sql, "git"), true);
  assert.equal(await door.moduleOn(sql, "mesa"), true);
  await only("proyectos");
  assert.equal(await door.moduleOn(sql, "mesa"), false);
  assert.equal(await door.moduleOn(sql, "nucleo"), true);
});

test("Vínculos off: what is linked stays, and no more is linked from a share", async () => {
  const vault = (await loadFunctions("vault.ts")) as any;
  const share = await loadFunctions("share.functions.ts");
  await person("eva", "admin");
  await only(null);
  const folder = await vault.createPortfolio(sql, "ana", { name: "Común", parentId: null });
  const make = (title: string) =>
    vault.createNote(sql, "ana", { title, content: "", portfolioId: folder.id, actor: "Ana" });
  const [one, two] = [await make("Uno"), await make("Dos")];
  await sql`
    insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
    values ('s1', 'ana', 'portfolio', ${folder.id}, 'Común', 'shared', 'edit')`;
  await sql`insert into share_grant (share_id, user_id, access, granted_at)
    values ('s1', 'eva', 'edit', 0)`;
  const link = (kind: string) =>
    share.setSharedLink!({
      as: "eva",
      data: { shareId: "s1", docId: one.id, add: { targetId: two.id, kind } },
    });
  assert.equal((await link("referencia")).ok, true);
  await only("vinculos");
  assert.equal((await link("llama")).ok, false);
  const [kept] = await sql<{ links_json: string }>`
    select links_json from vault_doc where id = ${one.id}`;
  assert.equal(JSON.parse(kept!.links_json).length, 1);
});

test("Correo off: nobody's mail is brought nor sent, and what was to be deleted is", async () => {
  const { MailWorker } = (await loadFunctions("mail/worker.ts")) as any;
  const later = Date.now() + 86_400_000;
  await only("correo");
  await sql`
    insert into mail_account (id, user_id, provider, email, secret, created_at, updated_at)
    values ('m1', 'ana', 'imap', 'ana@x.test', 'sealed', 0, 0)`;
  await sql`
    insert into mail_job (id, user_id, account_id, kind, dedupe_key, run_after, created_at, updated_at)
    values ('j1', 'ana', 'm1', 'sync', 'j1', 0, 0, 0), ('j2', 'ana', 'm1', 'cleanup', 'j2', 0, 0, 0)`;
  await sql`
    insert into mail_scheduled (id, user_id, account_id, payload, message_id, send_at, state,
      created_at, updated_at)
    values ('p1', 'ana', 'm1', '{}', '<p1@x>', ${Date.now() - 1000}, 'waiting', 0, 0)`;
  const worker = new MailWorker(sql, 5);
  const ran: string[] = [];
  worker.run = async (job: { id: string }) => void ran.push(job.id);
  const pass = async () => {
    await sql`delete from app_setting where key like 'job:%'`;
    await sql`delete from mail_job where kind = 'sync' and id <> 'j1'`;
    await worker.schedule();
    await worker.sendDue();
    await worker.fill();
    await Promise.all([...worker.active.values()]);
  };
  await pass();
  assert.deepEqual(ran, ["j2"]);
  const waiting = async () =>
    (await sql<{ state: string; attempts: number }>`select state, attempts from mail_scheduled`)[0];
  assert.deepEqual(await waiting(), { state: "waiting", attempts: 0 });
  assert.equal((await sql`select id from mail_job where kind = 'sync' and id <> 'j1'`).length, 0);

  // On again, it goes on: what was queued runs, and the account is synced.
  await only(null);
  await sql`update mail_scheduled set send_at = ${later}`;
  await sql`update mail_account set lease_owner = null, lease_until = null`;
  await pass();
  assert.ok(ran.includes("j1"));
});
