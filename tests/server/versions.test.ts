import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Versions and the roadmap: who sees and changes what, the groups, the notes, the warnings. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let versions: Functions;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  versions = await loadFunctions("versions.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false);
  assert.match(answer.error ?? "", says);
  return answer as any;
};

const TODAY = "2026-12-27";
const HEADINGS = { features: "Novedades", fixes: "Errores corregidos", others: "Otros" };

let codes = 0;
/** Ana runs it, Blas works in it and Carla reads; Dani is not in it. */
async function project(): Promise<string> {
  const code = `V${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${code}`,
        code,
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  );
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["carla", "lectura"],
  ])
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId },
      }),
    );
  return id;
}
const make = async (projectId: string, more: Record<string, unknown> = {}) =>
  (
    ok(
      await work.packageCreate!({
        as: "ana",
        data: { projectId, typeId: "task", title: "Algo", ...more },
      }),
    ) as { id: string }
  ).id;
const packageVersion = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from work_package where id = ${id}`)[0]!.version,
  );
const step = async (as: string, id: string, transition: string) =>
  work.packageStep!({ as, data: { id, version: await packageVersion(id), transition, patch: {} } });
const write = (as: string, data: Record<string, unknown>) =>
  versions.versionWrite!({
    as,
    data: {
      name: "1.0",
      state: "open",
      description: "",
      startDate: null,
      dueDate: null,
      ownerId: null,
      notes: "",
      ...data,
    },
  });
const roadmap = async (as: string, projectId: string) =>
  ok(await versions.versionRoadmap!({ as, data: { projectId, today: TODAY } }));
const read = async (as: string, projectId: string, id: string) =>
  ok(await versions.versionRead!({ as, data: { projectId, id, today: TODAY } })).read;
const titles = (list: { title: string }[]) => list.map((one) => one.title);

test("the migration runs twice and only adds", async () => {
  const text = readFileSync(new URL("../../migrations/0114_versions.sql", import.meta.url), "utf8");
  await sql.query(text);
  await sql.query(text);
  const columns = await sql<{ column_name: string }>`
    select column_name from information_schema.columns where table_name = 'project_version'
    order by column_name
  `;
  const names = columns.map((one) => one.column_name);
  for (const column of ["description", "start_date", "owner_id", "notes", "version"])
    assert.ok(names.includes(column), column);
});

test("who runs it writes; the others read; the owner takes part; saving over another is refused", async () => {
  const projectId = await project();
  refused(await write("blas", { projectId }), /papel/);
  refused(await write("dani", { projectId }), /no existe|puedes/);
  refused(await write("ana", { projectId, ownerId: "dani" }), /no participa/);
  refused(
    await write("ana", { projectId, startDate: "2027-02-01", dueDate: "2027-01-01" }),
    /inicio/,
  );
  const { id } = ok(
    await write("ana", {
      projectId,
      description: "La primera",
      startDate: "2027-01-01",
      dueDate: "2027-02-01",
      ownerId: "blas",
    }),
  );
  const { versions: all, may, people } = await roadmap("carla", projectId);
  assert.equal(may, false);
  assert.deepEqual(people, [], "who may not choose does not get the list");
  assert.deepEqual(
    [all[0].name, all[0].description, all[0].startDate, all[0].dueDate, all[0].ownerId],
    ["1.0", "La primera", "2027-01-01", "2027-02-01", "blas"],
  );
  assert.match(all[0].ownerName, /blas/i);
  assert.equal((await roadmap("ana", projectId)).may, true);
  refused(await versions.versionRoadmap!({ as: "dani", data: { projectId, today: TODAY } }), /./);

  const seen = all[0].version;
  ok(await write("ana", { projectId, id, version: seen, name: "1.0", notes: "Hola" }));
  refused(await write("ana", { projectId, id, version: seen, name: "1.0.1" }), /Otra persona/);
  refused(await write("ana", { projectId, id, name: "1.0.1" }), /leíste/);
  const now = (await roadmap("ana", projectId)).versions[0];
  assert.equal(now.version, seen + 1);
  assert.equal((await read("carla", projectId, id)).version.notes, "Hola");

  const { changes } = ok(await projects.projectChanges!({ as: "ana", data: { id: projectId } }));
  const saved = changes.find((one: { kind: string }) => one.kind === "version-saved");
  assert.deepEqual(
    saved.changes.map((one: { field: string }) => one.field),
    ["name", "startDate", "dueDate", "owner", "description", "notes"],
    "the last one: the dates and owner were cleared, the texts changed",
  );
  assert.equal(saved.changes[0].to, "1.0");
});

test("groups, and what is reserved is neither listed nor counted", async () => {
  const projectId = await project();
  const { id } = ok(await write("ana", { projectId, name: "2.0" }));
  const into = { targetVersionId: id };
  await make(projectId, { ...into, title: "Abierta" });
  const done = await make(projectId, { ...into, title: "Hecha" });
  const bug = await make(projectId, { ...into, typeId: "bug", title: "Fallo" });
  const fixed = await make(projectId, { ...into, typeId: "bug", title: "Arreglado" });
  await make(projectId, { ...into, typeId: "requirement", title: "Requisito" });
  await make(projectId, { ...into, typeId: "deliverable", title: "Entrega" });
  await make(projectId, { ...into, typeId: "milestone", title: "Hito" });
  const gone = await make(projectId, { ...into, title: "Cancelada" });
  await make(projectId, { ...into, title: "Secreta", reserved: true });
  await make(projectId, { title: "Fuera" });
  ok(await step("blas", done, "finish"));
  ok(await step("blas", fixed, "finish"));
  ok(await step("blas", gone, "cancel"));
  assert.ok(bug);

  const carla = await read("carla", projectId, id);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(carla.groups).map(([key, list]) => [key, titles(list as [])]),
    ),
    {
      planned: ["Abierta"],
      pending: ["Fallo"],
      fixed: ["Arreglado"],
      done: ["Hecha"],
      requirements: ["Requisito"],
      deliverables: ["Entrega"],
      milestones: ["Hito"],
    },
  );
  assert.equal(carla.cancelled, 1);
  assert.equal(carla.more, false);
  assert.equal(JSON.stringify(carla).includes("Secreta"), false);
  // Eight of hers: the reserved one is not one of them, nor said apart.
  assert.deepEqual([carla.version.packages, carla.version.closed], [8, 3]);
  // Six without the cancelled one and the milestone; two of them done.
  assert.deepEqual([carla.version.progress.percent, carla.version.progress.counted], [33, 6]);
  const [listed] = (await roadmap("carla", projectId)).versions;
  assert.deepEqual([listed.packages, listed.progress.counted], [8, 6]);
  const ana = await read("ana", projectId, id);
  assert.equal(ana.version.packages, 9, "who runs it sees what is reserved");
  assert.ok(titles(ana.groups.planned).includes("Secreta"));
});

test("late, and what finishes after its target date: it warns and moves nothing", async () => {
  const projectId = await project();
  const { id } = ok(await write("ana", { projectId, name: "3.0", dueDate: "2026-12-01" }));
  const after = await make(projectId, {
    targetVersionId: id,
    startDate: "2026-12-10",
    endDate: "2027-01-10",
  });
  await make(projectId, { targetVersionId: id, startDate: "2026-11-01", endDate: "2026-11-20" });
  const [one] = (await roadmap("carla", projectId)).versions;
  assert.deepEqual([one.late, one.finishesAfter], [true, 1]);
  const [row] = await sql<{
    end_date: string;
  }>`select end_date from work_package where id = ${after}`;
  assert.equal(row!.end_date, "2027-01-10", "nothing moved");
  const [version] = await sql<{ due_date: string }>`
    select due_date from project_version where id = ${id}
  `;
  assert.equal(version!.due_date, "2026-12-01");

  // Released with open packages: it is allowed, and says how many.
  const released = ok(
    await write("ana", {
      projectId,
      id,
      name: "3.0",
      state: "released",
      dueDate: "2026-12-01",
      version: one.version,
    }),
  );
  assert.equal(released.open, 2);
  const [now] = (await roadmap("carla", projectId)).versions;
  assert.deepEqual([now.state, now.late], ["released", false], "released is not late");
});

test("the draft of the notes leaves out what not all may read, and says how many", async () => {
  const projectId = await project();
  const { id } = ok(await write("ana", { projectId, name: "4.0" }));
  const into = { targetVersionId: id };
  const finished = [
    await make(projectId, { ...into, title: "Pantalla *nueva*" }),
    await make(projectId, { ...into, typeId: "bug", title: "Fallo al guardar" }),
    await make(projectId, { ...into, typeId: "deliverable", title: "Manual" }),
    await make(projectId, { ...into, title: "Secreta", reserved: true }),
    await make(projectId, { ...into, title: "Clasificada", classification: "restricted" }),
    await make(projectId, { ...into, typeId: "milestone", title: "Hito" }),
  ];
  await make(projectId, { ...into, title: "Sin terminar" });
  for (const one of finished) ok(await step("ana", one, "finish"));
  refused(
    await versions.versionNotesDraft!({ as: "blas", data: { projectId, id, headings: HEADINGS } }),
    /papel/,
  );
  const draft = ok(
    await versions.versionNotesDraft!({ as: "ana", data: { projectId, id, headings: HEADINGS } }),
  );
  assert.equal(draft.left, 2);
  assert.match(draft.markdown, /## Novedades\n\n- V\d+-\d+ Pantalla \\\*nueva\\\*/);
  assert.match(draft.markdown, /## Errores corregidos\n\n- V\d+-\d+ Fallo al guardar/);
  assert.match(draft.markdown, /## Otros\n\n- V\d+-\d+ Manual/);
  for (const hidden of ["Secreta", "Clasificada", "Hito", "Sin terminar"])
    assert.equal(draft.markdown.includes(hidden), false, hidden);
  const [saved] = await sql<{ notes: string }>`select notes from project_version where id = ${id}`;
  assert.equal(saved!.notes, "", "the draft is not saved by itself");
});

test("removing as before: only one nothing names", async () => {
  const projectId = await project();
  const { id } = ok(await write("ana", { projectId, name: "5.0" }));
  const used = ok(await write("ana", { projectId, name: "5.1" })).id;
  await make(projectId, { targetVersionId: used });
  refused(await versions.versionDelete!({ as: "blas", data: { projectId, id } }), /papel/);
  refused(await versions.versionDelete!({ as: "ana", data: { projectId, id: used } }), /ciérrala/);
  ok(await versions.versionDelete!({ as: "ana", data: { projectId, id } }));
  assert.deepEqual(
    (await roadmap("ana", projectId)).versions.map((one: { name: string }) => one.name),
    ["5.1"],
  );
});
