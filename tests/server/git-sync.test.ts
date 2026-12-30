import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * A folder kept as a folder of a repository (server/git/sync.ts), against a GitLab and a GitHub
 * that answer as theirs do, with the repository in memory.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_ENCRYPTION_KEY ||= "a-key-only-for-these-tests-0123456789";

type Files = Map<string, string>;
const commits = new Map<string, Files>();
const blobs = new Map<string, string>();
const trees = new Map<string, Files>();
let branch: string | null = null;
let messages: string[] = [];
let mayWrite = true;
let next = 0;

const sha = (text: string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest("hex");
const files = (): Files => new Map(branch ? commits.get(branch) : []);
function commit(change: (now: Files) => void, message = "from outside"): string {
  const now = files();
  change(now);
  for (const text of now.values()) blobs.set(sha(text), text);
  branch = `commit${++next}`;
  commits.set(branch, now);
  messages.push(message);
  return branch;
}

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", "http://x");
  let raw = "";
  for await (const part of request) raw += part;
  const body = raw ? JSON.parse(raw) : null;
  const say = (value: unknown, status = 200) => {
    response.statusCode = status;
    response.end(JSON.stringify(value));
  };
  if (
    request.headers["private-token"] !== "good" &&
    request.headers.authorization !== "Bearer good"
  )
    return say({ message: "401 Unauthorized" }, 401);
  const lab = "/api/v4/projects/team%2Fnotes";
  if (url.pathname.startsWith(lab)) {
    const path = url.pathname.slice(lab.length);
    if (!path)
      return say({
        default_branch: "main",
        permissions: { project_access: { access_level: mayWrite ? 40 : 20 } },
      });
    if (path === "/repository/branches/main")
      return branch ? say({ commit: { id: branch } }) : say({ message: "404" }, 404);
    if (path === "/repository/tree")
      return say(
        [...commits.get(url.searchParams.get("ref")!)!].map(([name, text]) => ({
          path: name,
          type: "blob",
          id: sha(text),
        })),
      );
    const blob = /^\/repository\/blobs\/(\w+)\/raw$/.exec(path)?.[1];
    if (blob) return void response.end(blobs.get(blob));
    if (path === "/repository/commits") {
      const id = commit((now) => {
        for (const item of body.actions)
          if (item.action === "delete") now.delete(item.file_path);
          else now.set(item.file_path, Buffer.from(item.content, "base64").toString("utf8"));
      }, body.commit_message);
      return say({ id }, 201);
    }
  }
  const hub = "/api/v3/repos/team/notes";
  if (url.pathname.startsWith(hub)) {
    const path = url.pathname.slice(hub.length);
    if (!path) return say({ default_branch: "main", permissions: { push: mayWrite } });
    if (path === "/branches/main")
      return branch ? say({ commit: { sha: branch } }) : say({ message: "Not Found" }, 404);
    if (path === "/git/blobs") {
      const text = Buffer.from(body.content, "base64").toString("utf8");
      blobs.set(sha(text), text);
      return say({ sha: sha(text) }, 201);
    }
    if (path === "/git/trees") {
      const now: Files = new Map(trees.get(body.base_tree) ?? commits.get(body.base_tree));
      for (const item of body.tree)
        if (item.sha) now.set(item.path, blobs.get(item.sha)!);
        else now.delete(item.path);
      trees.set(`tree${++next}`, now);
      return say({ sha: `tree${next}` }, 201);
    }
    if (path === "/git/commits") {
      commits.set(`commit${++next}`, trees.get(body.tree)!);
      messages.push(body.message);
      return say({ sha: `commit${next}` }, 201);
    }
    if (path === "/git/refs/heads/main") {
      branch = body.sha;
      return say({});
    }
    const [, kind, id] = /^\/git\/(commits|trees|blobs)\/(\w+)$/.exec(path) ?? [];
    if (kind === "commits") return say({ tree: { sha: id } });
    if (kind === "trees")
      return say({
        tree: [...(trees.get(id!) ?? commits.get(id!))!].map(([name, text]) => ({
          path: name,
          type: "blob",
          sha: sha(text),
        })),
      });
    if (kind === "blobs")
      return say({
        content: Buffer.from(blobs.get(id!)!).toString("base64"),
        encoding: "base64",
      });
  }
  say({ message: `not here: ${url.pathname}` }, 404);
}

const server = createServer((request, response) => void answer(request, response));
let git: Awaited<ReturnType<typeof loadFunctions>>;
let vault: typeof import("../../src/server/vault.ts");
let sync: typeof import("../../src/server/git/sync.ts");
let extensions: typeof import("../../src/server/extensions.ts");
let baseUrl = "";
let folder = "";

const settings = (more: object = {}) => ({
  portfolioId: folder,
  provider: "gitlab",
  baseUrl,
  repo: "team/notes",
  branch: "main",
  folder: "",
  direction: "both",
  token: "good",
  ...more,
});
const save = (more: object = {}) => git.saveGitLink!({ as: "ana", data: settings(more) });
const now = () => git.syncGitNow!({ as: "ana", data: { portfolioId: folder } });
const note = (title: string, content: string) =>
  vault.createNote(sql, "ana", { title, content, portfolioId: folder, actor: "Ana" });
const notes = async () =>
  Object.fromEntries(
    (
      await sql<{ title: string; content: string }>`
        select title, content from vault_doc where user_id = 'ana' and not deleted order by title`
    ).map((row) => [row.title, row.content]),
  );
async function turn(on: boolean): Promise<void> {
  await extensions.setExtension(sql, "git", on);
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.GRAFITO_GIT_HOSTS = host;
  baseUrl = `http://${host}`;
  git = await loadFunctions("git.functions.ts");
  vault = (await loadFunctions("vault.ts")) as never;
  sync = (await loadFunctions("git/sync.ts")) as never;
  extensions = (await loadFunctions("extensions.ts")) as never;
  await person("ana", "miembro");
  await person("eva", "miembro");
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('miembro', 'git.sync') on conflict do nothing`;
});
after(async () => {
  // The loop of the syncs, started by the first link.
  const kept = globalThis as { __grafitoGitSync__?: ReturnType<typeof setInterval> };
  clearInterval(kept.__grafitoGitSync__);
  server.close();
  await closeDatabase();
});
beforeEach(async () => {
  await sql`delete from git_link`;
  await sql`delete from vault_doc`;
  await sql`delete from vault_portfolio`;
  commits.clear();
  messages = [];
  branch = null;
  mayWrite = true;
  await turn(true);
  folder = (await vault.createPortfolio(sql, "ana", { name: "Informes", parentId: null })).id;
});

for (const provider of ["gitlab", "github"])
  test(`${provider}: linking brings what is there and sends what is here`, async () => {
    commit((now) => now.set("Acta.md", "del repositorio").set("2026/Plan.md", "con carpeta"));
    await note("Resumen", "de aquí");
    const saved = await save({ provider });
    assert.equal(saved.ok, true, saved.error ?? "");
    assert.equal(saved.link.lastError, "");
    assert.deepEqual(await notes(), {
      Acta: "del repositorio",
      Plan: "con carpeta",
      Resumen: "de aquí",
    });
    assert.deepEqual(files().get("Resumen.md"), "de aquí");
    const [plan] = await sql<{ name: string }>`
      select p.name from vault_doc d join vault_portfolio p on p.id = d.portfolio_id
      where d.title = 'Plan'`;
    assert.equal(plan!.name, "2026", "the folder of the repository is a folder here");
    // Nothing changed: nothing is written on either side.
    const before = messages.length;
    assert.equal((await now()).message, "Sin cambios");
    assert.equal(messages.length, before);
  });

test("a change goes to the other side, and so does what is deleted", async () => {
  commit((now) => now.set("A.md", "uno").set("B.md", "dos").set("C.md", "tres"));
  assert.equal((await save()).ok, true);
  commit((now) => {
    now.set("A.md", "uno, cambiado allí");
    now.delete("B.md");
  });
  const [mine] = await sql<{ id: string }>`select id from vault_doc where title = 'C'`;
  await vault.updateNote(sql, "ana", mine!.id, { content: "tres, cambiado aquí", actor: "Ana" });
  assert.equal((await now()).synced, true);
  assert.deepEqual(await notes(), { A: "uno, cambiado allí", C: "tres, cambiado aquí" });
  assert.equal(files().get("C.md"), "tres, cambiado aquí");

  await vault.deleteDoc(sql, "ana", mine!.id);
  assert.equal((await now()).synced, true);
  assert.deepEqual([...files().keys()], ["A.md"]);
});

test("changed on both sides: joined if they are apart, and both kept if not", async () => {
  const text = "primera\n\nsegunda\n\ntercera\n";
  commit((now) => now.set("Junta.md", text).set("Choque.md", "igual\n"));
  assert.equal((await save()).ok, true);
  const id = async (title: string) =>
    (await sql<{ id: string }>`select id from vault_doc where title = ${title}`)[0]!.id;
  commit((now) =>
    now.set("Junta.md", text.replace("primera", "PRIMERA")).set("Choque.md", "allí\n"),
  );
  await vault.updateNote(sql, "ana", await id("Junta"), {
    content: text.replace("tercera", "TERCERA"),
    actor: "Ana",
  });
  await vault.updateNote(sql, "ana", await id("Choque"), { content: "aquí\n", actor: "Ana" });
  assert.equal((await now()).synced, true);
  const kept = await notes();
  assert.equal(kept.Junta, "PRIMERA\n\nsegunda\n\nTERCERA\n");
  assert.equal(kept.Choque, "aquí\n");
  assert.equal(kept["Choque (Git)"], "allí\n");
  assert.equal(files().get("Junta.md"), kept.Junta);
  assert.equal(files().get("Choque.md"), "aquí\n");
});

test("only bringing sends nothing, and only sending brings nothing", async () => {
  commit((now) => now.set("Allí.md", "allí"));
  await note("Aquí", "aquí");
  mayWrite = false;
  assert.match((await save()).error!, /solo puede leer/);
  assert.equal((await save({ direction: "pull" })).ok, true);
  assert.deepEqual([...files().keys()], ["Allí.md"]);
  assert.deepEqual(Object.keys(await notes()).sort(), ["Allí", "Aquí"]);

  mayWrite = true;
  await git.removeGitLink!({ as: "ana", data: { portfolioId: folder } });
  commit((now) => now.set("Otro.md", "otro"));
  assert.equal((await save({ direction: "push" })).ok, true);
  assert.ok(files().has("Aquí.md"));
  assert.ok(!("Otro" in (await notes())));
});

test("a branch or a folder that disappears empties nothing", async () => {
  commit((now) => now.set("docs/Uno.md", "uno"));
  assert.equal((await save({ folder: "docs" })).ok, true);
  commit((now) => now.delete("docs/Uno.md"));
  const failed = await now();
  assert.equal(failed.synced, false);
  assert.match(failed.message, /No se borró nada/);
  assert.deepEqual(await notes(), { Uno: "uno" });
});

test("what is refused: the token, the server, somebody else's link; and unlinking keeps all", async () => {
  commit((now) => now.set("Uno.md", "uno"));
  assert.match((await save({ token: "bad" })).error!, /token no es válido/);
  assert.match((await save({ baseUrl: "http://10.0.0.1" })).error!, /no está permitido/);
  assert.equal((await save()).ok, true);
  const [row] = await sql<{ token: string }>`select token from git_link`;
  assert.ok(!row!.token.includes("good"), "the token is sealed");
  const other = await git.syncGitNow!({ as: "eva", data: { portfolioId: folder } });
  assert.equal(other.ok, false);
  assert.equal((await git.removeGitLink!({ as: "ana", data: { portfolioId: folder } })).ok, true);
  assert.deepEqual(await notes(), { Uno: "uno" });
  assert.ok(files().has("Uno.md"));
});

test("off, nothing goes in or out; on again, it goes on from where it was", async () => {
  commit((now) => now.set("Uno.md", "uno"));
  assert.equal((await save()).ok, true);
  await turn(false);
  commit((now) => now.set("Dos.md", "dos"));
  await sql`update git_link set pending = true`;
  await sync.syncDue(sql);
  assert.deepEqual(await notes(), { Uno: "uno" });
  assert.equal((await now()).ok, false);
  assert.equal(
    (await git.gitLinkState!({ as: "ana", data: { portfolioId: folder } })).available,
    false,
  );
  await turn(true);
  await sync.syncDue(sql);
  assert.deepEqual(await notes(), { Dos: "dos", Uno: "uno" });
});

test("a file that is not a note goes both ways, with its bytes and its changes", async () => {
  await sql`insert into app_setting (key, value) values ('clamav_enabled', 'false')
    on conflict (key) do update set value = excluded.value`;
  const { putBlob, readBlob } = (await loadFunctions("blobs.ts")) as any;
  commit((now) => now.set("datos/Aforo.csv", "hora;caudal\n1;20\n"));
  await putBlob(sql, "vault/ana/plano", new TextEncoder().encode("<svg/>"), "image/svg+xml");
  await vault.pushChanges(sql, "ana", {
    docs: [
      {
        id: "plano",
        title: "Plano.svg",
        portfolioId: folder,
        kind: "file",
        content: "",
        file: { name: "Plano.svg", mime: "image/svg+xml", key: "vault/ana/plano", size: 6 },
        links: [],
        pinned: false,
        createdAt: 1,
        updatedAt: 1,
        createdBy: "Ana",
        updatedBy: "Ana",
      },
    ],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
  } as never);
  const saved = await save();
  assert.equal(saved.link?.lastError, "", saved.error ?? "");
  const kept = async () =>
    (
      await sql<{ kind: string; file_key: string }>`
        select kind, file_key from vault_doc where file_name = 'Aforo.csv' and not deleted`
    )[0]!;
  const bytes = async () => Buffer.from(await readBlob(sql, (await kept()).file_key)).toString();
  assert.equal((await kept()).kind, "file");
  assert.equal(await bytes(), "hora;caudal\n1;20\n");
  assert.equal(files().get("Plano.svg"), "<svg/>");

  commit((now) => now.set("datos/Aforo.csv", "hora;caudal\n1;25\n"));
  await vault.deleteDoc(sql, "ana", "plano");
  assert.equal((await now()).synced, true);
  assert.equal(await bytes(), "hora;caudal\n1;25\n");
  assert.deepEqual([...files().keys()], ["datos/Aforo.csv"]);
});
