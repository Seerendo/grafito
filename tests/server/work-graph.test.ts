import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/**
 * The copy of the projects in Grafeno and what is around somebody. What needs the engine runs
 * against a real one, as tests/server/graph/engine.test.ts: GRAFENO_BIN names it.
 */

const binary = [
  process.env.GRAFENO_BIN,
  "C:/Program Files/Grafeno/grafeno.exe",
  "/usr/bin/grafeno",
  "/usr/local/bin/grafeno",
].find((path) => path && existsSync(path));
const skip = !binary && "no engine";

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Facts = { id: string; open: boolean; edges: { label: string; to: string; id: string }[] };
type Sync = {
  workGraphPass: (on: typeof sql) => Promise<void>;
  workFacts: (on: typeof sql, kind: string, ids: string[]) => Promise<Facts[]>;
  checkWorkGraph: (on: typeof sql) => Promise<{ right: boolean; kinds: unknown[] }>;
  resetWorkGraph: (on: typeof sql) => Promise<void>;
};
let projects: Functions;
let work: Functions;
let fn: Functions;
let sync: Sync;
let extensions: { forgetExtensionChoice: () => void };
let child: ChildProcess | null = null;

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

before(async () => {
  if (binary) {
    const port = await freePort();
    process.env.GRAFENO_URL = `http://127.0.0.1:${port}`;
    process.env.GRAFENO_TOKEN = "grafito-test";
    child = spawn(
      binary,
      ["serve", "--memory", "--addr", `127.0.0.1:${port}`, "--token", "grafito-test"],
      { stdio: "ignore" },
    );
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (await fetch(`${process.env.GRAFENO_URL}/health`).catch(() => null)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  fn = await loadFunctions("work-graph.functions.ts");
  sync = (await loadFunctions("graph/work-sync.ts")) as never;
  extensions = (await loadFunctions("extensions.ts")) as never;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create') on conflict do nothing`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  for (const who of ["ana", "blas", "eva"]) {
    await person(who, "jefe");
    await sql`insert into app_org_member (org_id, user_id) values ('o1', ${who})`;
  }
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(async () => {
  child?.kill();
  await closeDatabase();
});

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""}`);
  return answer;
};
let count = 0;
async function place(...people: string[]) {
  const code = `G${(count += 1)}X`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name: code, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  for (const who of people)
    await sql`insert into project_member (id, project_id, role_id, user_id, added_at)
      values (${`${who}-${id}`}, ${id}, 'integrante', ${who}, 0)`;
  return { id: id as string, code };
}
const make = async (projectId: string, title: string, more: object = {}): Promise<string> =>
  ok(await work.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }))
    .id;
const waits = (id: string, other: string) =>
  sql`insert into work_dependency (id, from_id, to_id, created_at)
    values (${`${other}>${id}`}, ${other}, ${id}, 0)`;
const queued = async () =>
  (await sql<{ kind: string; what: string }>`select kind, what from work_graph_queue`).map(
    (row) => `${row.kind} ${row.what}`,
  );
const said = (facts: Facts[]) =>
  facts.flatMap((one) => one.edges.map((edge) => `${edge.label} ${edge.to} ${edge.id}`)).sort();

test("what goes out of a package, and what changes is written down by the database", async () => {
  const at = await place("blas");
  const first = await make(at.id, "Primero", { assigneeId: "blas" });
  const second = await make(at.id, "Segundo", { parentId: first });
  await waits(second, first);
  await sql`insert into work_person (package_id, user_id, role, added_at)
    values (${second}, 'ana', 'reviewer', 0), (${second}, 'blas', 'watcher', 0)`;
  assert.deepEqual(said(await sync.workFacts(sql, "package", [second])), [
    `belongs_to project ${at.id}`,
    `depends_on package ${first}`,
    `inside package ${first}`,
    "reviews person ana",
  ]);
  await sql`delete from work_graph_queue`;
  await sql`update work_package set title = 'Otro', updated_at = 1 where id = ${first}`;
  assert.deepEqual(await queued(), []);
  await sql`update work_package set assignee_id = null where id = ${first}`;
  await sql`delete from work_person where package_id = ${second} and user_id = 'ana'`;
  assert.deepEqual(await queued(), [`package ${first}`, `package ${second}`]);
  // In the trash it has nothing that goes out, and it is still written.
  await sql`update work_package set deleted_at = 1 where id = ${second}`;
  assert.deepEqual(said(await sync.workFacts(sql, "package", [second])), []);
});

const around = (who: string, kind: string, id: string, closed = false) =>
  fn.workAround!({ as: who, data: { kind, id, closed } });
const names = (answer: Answer) =>
  ok(answer)
    .found.nodes.map((node: any) => `${node.kind} ${node.name}`)
    .sort();
const has = (answer: Answer, name: string) => names(answer).includes(name);

test("the whole copy, then only what changed; it can be checked", { skip }, async () => {
  const at = await place("blas");
  const one = await make(at.id, "Copiado", { assigneeId: "blas" });
  const two = await make(at.id, "Que espera");
  await waits(two, one);
  await sync.workGraphPass(sql);
  await sync.workGraphPass(sql);
  assert.deepEqual(await queued(), []);
  assert.equal((await sync.checkWorkGraph(sql)).right, true);
  assert.ok(has(await around("ana", "package", two), "package Copiado"));

  await sql`delete from work_dependency where to_id = ${two}`;
  await sync.workGraphPass(sql);
  assert.equal((await sync.checkWorkGraph(sql)).right, true);
  // Twice the same, and gone for good.
  await sql`insert into work_graph_queue (kind, what) values ('package', ${one}), ('package', ${one})`;
  await sync.workGraphPass(sql);
  await sql`delete from work_package where id = ${two}`;
  await sync.workGraphPass(sql);
  assert.equal((await sync.checkWorkGraph(sql)).right, true);
  // From nothing it is the same again.
  await sync.resetWorkGraph(sql);
  await sync.workGraphPass(sql);
  assert.equal((await sync.checkWorkGraph(sql)).right, true);
});

test("nobody reaches through it what they do not see", { skip }, async () => {
  const at = await place("blas");
  const other = await place();
  const open = await make(at.id, "A la vista", { assigneeId: "blas" });
  const secret = await make(at.id, "Reservado", { reserved: true, assigneeId: "eva" }).catch(() =>
    make(at.id, "Reservado", { reserved: true }),
  );
  const far = await make(other.id, "De otro proyecto");
  await waits(open, secret);
  await waits(open, far);
  // Behind the hidden one.
  const behind = await make(at.id, "Detrás");
  await waits(secret, behind);
  await sync.workGraphPass(sql);

  assert.ok(has(await around("ana", "package", open), "package Reservado"));
  const blas = await around("blas", "package", open);
  const seen = names(blas);
  assert.ok(seen.includes("package A la vista"));
  for (const hidden of ["package Reservado", "package De otro proyecto", `project ${other.code}`])
    assert.equal(seen.includes(hidden), false, hidden);
  // Nor is an edge given that ends in what is not there.
  const keys = new Set(ok(blas).found.nodes.map((node: any) => node.key));
  assert.ok(ok(blas).found.edges.every((edge: any) => keys.has(edge.from) && keys.has(edge.to)));
  for (const [kind, id] of [
    ["package", secret],
    ["package", far],
    ["project", other.id],
  ] as const)
    assert.equal((await around("blas", kind, id)).ok, false, kind);
  // Taken out of the project, at once: the graph knows nothing of who may see.
  await sql`delete from project_member where id = ${`blas-${at.id}`}`;
  assert.equal((await around("blas", "package", open)).ok, false);
});

test("a person: with whom something is shared, and themselves", { skip }, async () => {
  const at = await place("blas");
  await make(at.id, "De Blas", { assigneeId: "blas" });
  const done = await make(at.id, "Ya hecho", { assigneeId: "blas" });
  await sql`update work_package set closed_at = 1 where id = ${done}`;
  await sql`insert into work_team (id, org_id, name, created_at) values ('t1', 'o1', 'Redes', 0)`;
  await sql`insert into work_team_member (team_id, user_id, added_at) values ('t1', 'blas', 0)`;
  await sync.workGraphPass(sql);
  const mine = await around("blas", "person", "blas");
  for (const name of ["package De Blas", `project ${at.code}`, "team Redes"])
    assert.ok(has(mine, name), name);
  assert.equal(has(mine, "package Ya hecho"), false);
  assert.ok(has(await around("blas", "person", "blas", true), "package Ya hecho"));
  // Ana shares the project, and is not told of a team that is not hers.
  assert.ok(has(await around("ana", "person", "blas"), "package De Blas"));
  assert.equal(has(await around("ana", "person", "blas"), "team Redes"), false);
  // Eva shares nothing with Blas: as if they were not there.
  assert.equal((await around("eva", "person", "blas")).ok, false);
  assert.deepEqual(names(await around("eva", "person", "eva")), ["person eva"]);
});

test("turned off, nothing of the projects stays there", { skip }, async () => {
  await sql`update app_plugin set enabled = false where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  await sync.workGraphPass(sql);
  assert.equal((await sql`select 1 from work_graph_state`).length, 0);
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  await sync.workGraphPass(sql);
  assert.equal((await sync.checkWorkGraph(sql)).right, true);
});
