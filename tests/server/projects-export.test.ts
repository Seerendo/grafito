import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** A project as streamed JSON: only what who asks may download, said and written down. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Exporting = {
  projectJson: (
    context: unknown,
    projectId: string,
    today: string,
  ) => Promise<{ name: string; body: ReadableStream<Uint8Array> }>;
  projectExport: (caller: unknown, projectId: string, today: string) => Promise<Response>;
};
let projects: Functions;
let fn: Functions;
let exporting: Exporting;
let openProjects: (userId: string) => Promise<unknown>;
let readUserProfile: (sql: unknown, userId: string) => Promise<unknown>;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  exporting = (await loadFunctions("projects/export.ts")) as never;
  ({ openProjects } = (await loadFunctions("projects/door.ts")) as never);
  ({ readUserProfile } = (await loadFunctions("profile.ts")) as never);
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const id of ["blas", "dani"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

const TODAY = "2026-06-17";
const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error);
  return answer;
};
let codes = 0;
async function project(): Promise<string> {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Exportado ${(codes += 1)}`,
        code: `X${codes}`,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  ok(
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id, kind: "user", subjectId: "blas", roleId: "integrante" },
    }),
  );
  return id;
}
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as { id: string };

/** The stream read to the end, and how many packages came in each piece. */
async function readAll(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  const pieces: number[] = [];
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    const piece = decoder.decode(chunk, { stream: true });
    pieces.push(piece.match(/"ref":/g)?.length ?? 0);
    text += piece;
  }
  return { json: JSON.parse(text), pieces };
}
const exported = async (as: string, id: string) =>
  readAll((await exporting.projectJson(await openProjects(as), id, TODAY)).body);

test("a restricted package is left out and counted; a reserved one only goes to who sees it", async () => {
  const id = await project();
  await make(id, "Normal");
  await make(id, "Restringido", { classification: "restricted" });
  await make(id, "Reservado", { reserved: true });
  const { json } = await exported("blas", id);
  assert.equal(json.format, "grafito-project");
  assert.equal(json.project.id, id);
  assert.deepEqual(
    json.packages.map((item: any) => item.title),
    ["Normal"],
  );
  assert.deepEqual([json.total, json.left], [1, 1]);
  assert.ok(!("works" in json.packages[0]));
  const mine = await exported("ana", id);
  assert.deepEqual(mine.json.packages.map((item: any) => item.title).sort(), [
    "Normal",
    "Reservado",
  ]);
  assert.deepEqual([mine.json.total, mine.json.left], [2, 1]);
  const [log] = await sql<{ message: string }>`
    select message from app_log where actor = 'blas' order by at desc limit 1`;
  assert.equal(log?.message, "Exporta 1 paquetes en JSON");
});

test("who does not take part gets the same answer as for a project that does not exist", async () => {
  const id = await project();
  const answer = async (as: string, projectId: string) => {
    const caller = { sql, userId: as, profile: await readUserProfile(sql, as), via: "session" };
    return exporting.projectExport(caller, projectId, TODAY);
  };
  const outside = await answer("dani", id);
  const nowhere = await answer("dani", "no-existe");
  assert.equal(outside.status, 404);
  assert.deepEqual(await outside.json(), await nowhere.json());
  const inside = await answer("blas", id);
  assert.equal(inside.status, 200);
  assert.match(
    inside.headers.get("content-disposition") ?? "",
    /attachment; filename\*=UTF-8''X\d+\.json/,
  );
  assert.equal(inside.headers.get("cache-control"), "no-store");
  assert.deepEqual((await inside.json()).packages, []);
});

test("a big project goes out page by page, never more than a page at a time", async () => {
  const id = await project();
  const { id: first } = await make(id, "Primero");
  await sql`
    insert into work_package (id, project_id, number, type_id, title, status_id, author_name,
      created_at, updated_at)
    select 'masivo-' || n, project_id, 1000 + n, type_id, 'Masivo ' || n, status_id, author_name,
      created_at, updated_at
    from work_package, generate_series(1, 1000) n where id = ${first}`;
  const { json, pieces } = await exported("blas", id);
  assert.equal(json.packages.length, 1001);
  assert.equal(new Set(json.packages.map((item: any) => item.id)).size, 1001);
  assert.ok(Math.max(...pieces) <= 200, String(pieces));
  assert.ok(pieces.filter(Boolean).length >= 6);
});
