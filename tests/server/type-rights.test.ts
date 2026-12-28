import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What a role may do with each type of package, through every door that reads or changes one. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Answer = Awaited<ReturnType<Functions[string]>>;
let projects: Functions;
let fn: Functions;
let views: Functions;
const TODAY = "2027-02-01";
let project = "";
const ids: Record<string, string> = {};

const ok = <T extends Answer>(answer: T): T => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const make = async (as: string, typeId: string, more: Record<string, unknown> = {}) =>
  fn.packageCreate!({
    as,
    data: { projectId: project, typeId, title: `${typeId} de ${as}`, ...more },
  });
const all = { sees: 1, edits: 2, creates: true, comments: true, deletes: true };
const allow = (typeId: string, change: Partial<typeof all>, roleId = "integrante") =>
  projects.projectRoleRightsSave!({
    as: "root",
    data: { roleId, rights: [{ typeId, ...all, ...change }] },
  });
const read = (as: string, id: string) => fn.packageState!({ as, data: { ref: id } });
const version = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from work_package where id = ${id}`)[0]!.version,
  );
const rename = async (as: string, id: string) =>
  fn.packageUpdate!({
    as,
    data: { id, version: await version(id), patch: { title: `Otro ${as}` } },
  });
const comment = (as: string, id: string) => fn.packageComment!({ as, data: { id, body: "Visto" } });
const listed = async (as: string) =>
  (
    ok(await views.workFind!({ as, data: { query: { projects: [project] }, today: TODAY } }))
      .packages as { id: string }[]
  ).map((one) => one.id);

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  views = await loadFunctions("work-views.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as unknown as {
    forgetExtensionChoice: () => void;
  };
  await person("root", "admin");
  for (const id of ["ana", "blas", "eva", "carla"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  for (const id of ["root", "ana", "blas", "eva", "carla"])
    await sql`insert into app_org_member (org_id, user_id) values ('o1', ${id})`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  project = ok(
    await projects.projectCreate!({
      as: "root",
      data: {
        name: "Permisos",
        code: "PERM",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  ).id as string;
  for (const [subjectId, roleId] of [
    ["ana", "direccion"],
    ["blas", "integrante"],
    ["eva", "integrante"],
    ["carla", "lectura"],
  ])
    ok(
      await projects.projectMemberAdd!({
        as: "root",
        data: { id: project, kind: "user", subjectId, roleId },
      }),
    );
  ids.task = ok(await make("ana", "task")).id as string;
  ids.issue = ok(await make("ana", "incident", { assigneeId: "eva" })).id as string;
});
after(closeDatabase);

test("without anything written, the level of the role says it all", async () => {
  ok(await rename("blas", ids.issue!));
  ok(await comment("blas", ids.issue!));
  assert.equal((await listed("blas")).length, 2);
});

test("only who sets the projects up writes them, and not of who runs a project", async () => {
  const data = { roleId: "integrante", rights: [] };
  assert.equal((await projects.projectRoleRightsSave!({ as: "ana", data })).ok, false);
  assert.equal((await allow("incident", { edits: 0 }, "direccion")).ok, false);
  assert.equal((await allow("nada", { edits: 0 })).ok, false);
});

test("a type that is only read: no change, no new one, no comment; others stay as they were", async () => {
  ok(await allow("incident", { edits: 0, creates: false, comments: false, deletes: false }));
  for (const answer of [
    await rename("blas", ids.issue!),
    await comment("blas", ids.issue!),
    await make("blas", "incident"),
  ])
    assert.equal(answer.code, "forbidden", String(answer.error));
  const page = ok(await read("blas", ids.issue!)).package as { may: Record<string, boolean> };
  assert.equal(page.may.change, false);
  assert.equal(page.may.comment, false);
  ok(await rename("blas", ids.task!));
  ok(await rename("ana", ids.issue!));
  ok(await make("blas", "task"));
  // Into that type from another one is making one.
  const turned = await fn.packageUpdate!({
    as: "blas",
    data: { id: ids.task, version: await version(ids.task!), patch: { typeId: "incident" } },
  });
  assert.equal(turned.code, "forbidden");
});

test("only one's own are changed: made by, given to, or taking part", async () => {
  ok(await allow("incident", { edits: 1 }));
  ok(await rename("eva", ids.issue!));
  assert.equal((await rename("blas", ids.issue!)).code, "forbidden");
  const own = ok(await make("blas", "incident")).id as string;
  ok(await rename("blas", own));
  await sql`delete from work_package where id = ${own}`;
});

test("one that is not seen is as if it were not there, except for who takes part in it", async () => {
  ok(await allow("incident", { sees: 0 }));
  ok(await allow("incident", { sees: 0 }, "lectura"));
  for (const who of ["blas", "carla"]) {
    assert.equal((await listed(who)).includes(ids.issue!), false, who);
    assert.equal((await read(who, ids.issue!)).code, "missing", who);
  }
  assert.equal((await rename("blas", ids.issue!)).code, "missing");
  assert.equal((await comment("blas", ids.issue!)).code, "missing");
  for (const who of ["eva", "ana", "root"])
    assert.equal((await listed(who)).includes(ids.issue!), true, who);
  ok(await read("eva", ids.issue!));
  const report = ok(
    await views.workReport!({
      as: "blas",
      data: {
        query: { projects: [project] },
        today: TODAY,
        report: { rows: ["typeId"] },
      },
    }),
  );
  assert.equal(JSON.stringify(report).includes("Incidente"), false);
});

test("the most of what one's roles give is what counts", async () => {
  ok(await allow("incident", { sees: 0, edits: 0, creates: false }));
  ok(
    await projects.projectMemberAdd!({
      as: "root",
      data: { id: project, kind: "org", subjectId: "o1", roleId: "calidad" },
    }),
  );
  ok(await rename("blas", ids.issue!));
});

test("all allowed again leaves nothing written", async () => {
  ok(await allow("incident", {}));
  ok(await allow("incident", {}, "lectura"));
  assert.equal((await sql`select 1 from project_role_type`).length, 0);
});
