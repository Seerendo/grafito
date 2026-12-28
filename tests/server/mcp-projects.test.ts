import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AGENT_TOOLS } from "../../src/domain/federation/agents.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * The projects through MCP (server/mcp/tools/projects.ts): only to read, only with the extension
 * on, and what its level keeps from assistants does not exist for them, not even in a count.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Tools = typeof import("../../src/server/mcp/tools.ts");
let projects: Functions;
let fn: Functions;
let mcp: Tools;
let forget: () => void;
let profileOf: (sql: unknown, id: string) => Promise<any>;
const NAMES = [
  "list_projects",
  "read_project",
  "list_project_options",
  "list_work_packages",
  "read_work_package",
];

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  mcp = (await loadFunctions("mcp/tools.ts")) as never as Tools;
  forget = (
    (await loadFunctions("extensions.ts")) as never as { forgetExtensionChoice: () => void }
  ).forgetExtensionChoice;
  profileOf = (
    (await loadFunctions("profile.ts")) as never as { readUserProfile: typeof profileOf }
  ).readUserProfile;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe'), ('nada', 'Sin proyectos')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await person("eva", "nada");
  await person("blas", "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await setExtension(true);
});
after(closeDatabase);

async function setExtension(on: boolean) {
  await sql`update app_plugin set enabled = ${on} where id = 'proyectos'`;
  forget();
}

type Noted = { tool: string; target: string; outcome: string };
async function assistant(
  who: string,
  more: { visitor?: { host: string; tools: readonly string[] } } = {},
) {
  const notes: Noted[] = [];
  const tools = mcp.vaultTools(sql, who, await profileOf(sql, who), "es", {
    ...more,
    extensions: await mcp.activeExtensions(sql),
    note: (call) => notes.push(call),
  });
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const outcome = await tools.run({ name, arguments: args });
    return { ...JSON.parse(outcome.text), isError: outcome.isError };
  };
  return { names: tools.tools.map((one) => one.spec.name), run, notes };
}

const ok = (answer: { ok: boolean; error?: string }): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};
let codes = 0;
async function project(name = "Proyecto") {
  const code = `M${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "blas", roleId: "integrante" },
    }),
  );
  return { id: id as string, code };
}
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as {
    id: string;
    ref: string;
  };
const titlesOf = (answer: any) =>
  answer.packages.map((one: any) => one.untrusted_content.title).sort();

test("they are offered only with the extension on, and each one asks again", async () => {
  const on = await assistant("ana");
  for (const name of NAMES) assert.ok(on.names.includes(name), name);
  assert.ok(!(await assistant("eva")).names.some((name) => NAMES.includes(name)));
  // Without saying which extensions are on, none of them.
  const unsaid = mcp.vaultTools(sql, "ana", await profileOf(sql, "ana"));
  assert.ok(!unsaid.tools.some((one) => NAMES.includes(one.spec.name)));
  await setExtension(false);
  try {
    assert.ok(!(await assistant("ana")).names.some((name) => NAMES.includes(name)));
    // Offered a moment ago, switched off since.
    for (const name of NAMES) {
      const got = await on.run(name, { project: "M1", ref: "M1-0001" });
      assert.deepEqual(
        [got.isError, got.error],
        [true, "Los proyectos no están activados en este Grafito."],
      );
    }
  } finally {
    await setExtension(true);
  }
});

test("an assistant of another instance never gets them", async () => {
  for (const name of NAMES) assert.ok(!(AGENT_TOOLS as readonly string[]).includes(name), name);
  const visitor = await assistant("ana", { visitor: { host: "Sede B", tools: AGENT_TOOLS } });
  assert.ok(!visitor.names.some((name) => NAMES.includes(name)));
  assert.ok(
    mcp.ALL_TOOLS.filter((tool) => NAMES.includes(tool.spec.name)).every((tool) => !tool.writes),
  );
});

test("what an assistant may not read is neither listed, counted, related nor inside", async () => {
  const { id, code } = await project("Visible");
  const a = await make(id, "Arriba");
  const secret = await make(id, "Secreto", { classification: "restricted" });
  const child = await make(id, "Hijo", { parentId: a.id });
  await make(id, "Hijo secreto", { parentId: a.id, classification: "restricted" });
  for (const other of [secret, child])
    ok(
      await fn.packageRelate!({
        as: "ana",
        data: { id: a.id, otherId: other.id, kind: "relates", back: false },
      }),
    );
  const closed = await project("Cerrado");
  const far = await make(closed.id, "Lejano");
  await sql`update project set level = 'restricted' where id = ${closed.id}`;
  const inner = await project("Dentro secreto");
  await sql`update project set parent_id = ${id}, level = 'restricted' where id = ${inner.id}`;

  for (const who of ["ana", "blas"]) {
    const { run, notes } = await assistant(who);
    const mine = await run("list_work_packages", { project: code });
    assert.deepEqual(titlesOf(mine), ["Arriba", "Hijo"], who);
    assert.equal(mine.total, 2);
    const all = await run("list_work_packages", { limit: 200 });
    assert.ok(!titlesOf(all).some((title: string) => /Secreto|secreto|Lejano/.test(title)), who);
    assert.equal(all.total, all.packages.length);
    assert.equal((await run("list_work_packages", { project: closed.code })).total, 0);
    assert.equal((await run("list_work_packages", { query: secret.ref })).total, 0);

    const none = await run("read_work_package", { ref: "ZZ-0001" });
    for (const ref of [secret.ref, far.ref]) {
      const got = await run("read_work_package", { ref });
      assert.deepEqual([got.isError, got.error], [true, none.error], ref);
    }
    const top = await run("read_work_package", { ref: a.ref });
    assert.equal(top.isError, false);
    assert.equal(top.untrusted_content.title, "Arriba");
    assert.equal(top.title, undefined);
    assert.deepEqual(
      top.children.map((one: any) => one.ref),
      [child.ref],
    );
    assert.deepEqual(
      top.relations.map((one: any) => one.other.ref),
      [child.ref],
    );
    assert.ok(
      !JSON.stringify(top).includes("Secreto") && !JSON.stringify(top).includes(secret.ref),
    );
    assert.ok(!JSON.stringify(top).includes("Hijo secreto"));
    assert.deepEqual(notes.at(-1), { tool: "read_work_package", target: a.id, outcome: "ok" });

    const listed = await run("list_projects");
    const shown = listed.projects.map((one: any) => one.untrusted_content.name);
    assert.ok(
      shown.includes("Visible") && !shown.includes("Cerrado") && !shown.includes("Dentro secreto"),
    );
    const missingProject = await run("read_project", { project: "NADA" });
    for (const ref of [closed.code, inner.id]) {
      const got = await run("read_project", { project: ref });
      assert.deepEqual([got.isError, got.error], [true, missingProject.error], ref);
    }
    const read = await run("read_project", { project: code });
    assert.deepEqual(read.packages, { open: 2, late: 0, blocked: 0 });
    assert.deepEqual(read.children, []);
    assert.equal(read.untrusted_content.name, "Visible");
  }
});

test("a reserved package does not exist for an assistant of who is not in it", async () => {
  const { id, code } = await project();
  const hidden = await make(id, "Reservado", { reserved: true });
  await make(id, "Abierto");
  const blas = await assistant("blas");
  const list = await blas.run("list_work_packages", { project: code });
  assert.deepEqual([titlesOf(list), list.total], [["Abierto"], 1]);
  assert.equal((await blas.run("read_work_package", { ref: hidden.ref })).isError, true);
  const ana = await assistant("ana");
  assert.equal((await ana.run("list_work_packages", { project: code })).total, 2);
});

test("cited documents only if an assistant could read them", async () => {
  const { id } = await project();
  const item = await make(id, "Con documentos");
  await sql`insert into vault_portfolio (user_id, id, name, parent_id, rev) values ('ana', 'f-closed', 'Cerrada', null, 1)`;
  await sql`insert into folder_class (owner_id, portfolio_id, level) values ('ana', 'f-closed', 'restricted')`;
  for (const [doc, folder] of [
    ["d-open", null],
    ["d-closed", "f-closed"],
  ])
    await sql`insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at, updated_at, rev)
      values ('ana', ${doc}, ${`Título ${doc}`}, 'markdown', '', ${folder}, 1, 1, 1)`;
  await sql`insert into vault_state (user_id, revision) values ('ana', 1) on conflict (user_id) do nothing`;
  for (const doc of ["d-open", "d-closed"])
    ok(
      await fn.packageDocument!({
        as: "ana",
        data: { id: item.id, pick: { kind: "document", id: doc, shareId: null } },
      }),
    );
  const { run } = await assistant("ana");
  const read = await run("read_work_package", { ref: item.ref });
  assert.deepEqual(
    read.documents.map((one: any) => one.untrusted_content.title),
    ["Título d-open"],
  );
  // Blas cannot open either of them.
  const theirs = await (await assistant("blas")).run("read_work_package", { ref: item.ref });
  assert.deepEqual(theirs.documents, []);
});

test("bad questions are refused with what is wrong", async () => {
  const { run } = await assistant("ana");
  for (const args of [{ sort: "w.id" }, { closed: "quizá" }, { limit: 500 }, { today: "ayer" }]) {
    const got = await run("list_work_packages", args);
    assert.equal(got.isError, true, JSON.stringify(args));
    assert.ok(got.error);
  }
});
