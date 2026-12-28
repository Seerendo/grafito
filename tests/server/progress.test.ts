import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** How far a project is: its methods, what they leave out, and who sees and writes what. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let progress: Functions;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  progress = await loadFunctions("progress.functions.ts");
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const id of ["blas", "carla"]) await person(id, "miembro");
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

let codes = 0;
/** Ana runs it, Blas works in it and Carla reads. */
async function project(parentId: string | null = null, people = true): Promise<string> {
  const code = `G${(codes += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: `Proyecto ${code}`,
        code,
        kind: "project",
        orgId: "o1",
        parentId,
        templateId: null,
      },
    }),
  );
  if (people)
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
const version = async (id: string) =>
  Number(
    (await sql<{ version: number }>`select version from work_package where id = ${id}`)[0]!.version,
  );
const change = async (as: string, id: string, patch: Record<string, unknown>) =>
  work.packageUpdate!({ as, data: { id, version: await version(id), patch } });
const step = async (as: string, id: string, transition: string, patch = {}) =>
  work.packageStep!({ as, data: { id, version: await version(id), transition, patch } });
const method = async (as: string, id: string, progressMethod: string) => {
  const { project: read } = ok(await projects.projectState!({ as: "ana", data: { ref: id } }));
  return projects.projectUpdate!({
    as,
    data: { id, version: read.version, patch: { progressMethod } },
  });
};
const figure = async (as: string, id: string) =>
  ok(await progress.projectProgress!({ as, data: { id } })).progress;
const own = async (id: string) =>
  (
    await sql<{ progress: number; weight: number }>`
    select progress, weight from work_package where id = ${id}
  `
  )[0]!;

/** The four packages of the design (5.1): 40 h finished; 20 h with 10 left; nothing; cancelled. */
async function example(): Promise<{ id: string; packages: string[] }> {
  const id = await project();
  const done = await make(id, { estimatedMinutes: 2400, remainingMinutes: 0 });
  const half = await make(id, { estimatedMinutes: 1200, remainingMinutes: 600 });
  const nothing = await make(id);
  const gone = await make(id, { estimatedMinutes: 1800, remainingMinutes: 1800 });
  ok(await step("blas", done, "finish"));
  ok(await change("blas", half, { progress: 50 }));
  ok(await step("blas", gone, "cancel"));
  return { id, packages: [done, half, nothing, gone] };
}

test("the example of the design: four methods, and the one that counts nothing says so", async () => {
  const { id } = await example();
  const said = async (name: string) => {
    if (name !== "packages") ok(await method("ana", id, name));
    const { percent, counted, missing, hidden } = await figure("carla", id);
    return { percent, counted, missing, hidden };
  };
  assert.deepEqual(await said("packages"), { percent: 33, counted: 3, missing: 0, hidden: false });
  assert.deepEqual(await said("weighted"), { percent: 50, counted: 3, missing: 0, hidden: false });
  assert.deepEqual(await said("effort"), { percent: 83, counted: 2, missing: 1, hidden: false });
  assert.deepEqual(await said("deliverables"), {
    percent: null,
    counted: 0,
    missing: 0,
    hidden: false,
  });
  const empty = await project();
  ok(await method("ana", empty, "effort"));
  await make(empty);
  assert.equal((await figure("ana", empty)).percent, null, "nothing estimated: not 0%");
});

test("the method and the approval of hours: who runs the project, with its history", async () => {
  const id = await project();
  refused(await method("blas", id, "effort"), /papel/);
  const { project: read } = ok(await projects.projectState!({ as: "carla", data: { ref: id } }));
  assert.deepEqual([read.progressMethod, read.approvesTime], ["packages", false]);
  ok(
    await projects.projectUpdate!({
      as: "ana",
      data: {
        id,
        version: read.version,
        patch: { progressMethod: "weighted", approvesTime: true },
      },
    }),
  );
  const { project: now } = ok(await projects.projectState!({ as: "carla", data: { ref: id } }));
  assert.deepEqual([now.progressMethod, now.approvesTime], ["weighted", true]);
  const { changes } = ok(await projects.projectChanges!({ as: "carla", data: { id } }));
  assert.deepEqual(
    changes[0].changes.map((one: { field: string; to: unknown }) => [one.field, one.to]),
    [
      ["progressMethod", "weighted"],
      ["approvesTime", true],
    ],
  );
  const wrong = await projects.projectUpdate!({
    as: "ana",
    data: { id, version: now.version, patch: { progressMethod: "luck" } },
  }).catch((error: Error) => error);
  assert.ok(wrong instanceof Error, "a method that is not one does not get in");
});

test("a package's own progress: who writes it, finishing keeps it, reopening is never 100", async () => {
  const id = await project();
  ok(await method("ana", id, "weighted"));
  const one = await make(id);
  const other = await make(id, { title: "Otro" });
  refused(await change("carla", one, { progress: 40 }), /papel/);
  refused(await change("blas", one, { progress: 100 }), /100 %/);
  const before = await version(one);
  ok(await change("blas", one, { progress: 40, weight: 3 }));
  assert.equal(await version(one), before + 1, "a change of the package like any other");
  const [history] = await sql<{ changes: { field: string; from: number; to: number }[] }>`
    select changes from work_change where package_id = ${one} order by id desc limit 1
  `;
  assert.deepEqual(
    history!.changes.map(({ field, from, to }) => [field, from, to]),
    [
      ["progress", 0, 40],
      ["weight", 1, 3],
    ],
  );
  // 3 × 40% + 1 × 0% of 4.
  assert.equal((await figure("carla", id)).percent, 30);

  ok(await step("blas", one, "finish"));
  assert.deepEqual(await own(one), { progress: 40, weight: 3 }, "what was written stays");
  assert.equal((await figure("carla", id)).percent, 75, "finished counts as 100");
  refused(await change("blas", one, { progress: 60 }), /cerrado/);

  ok(await step("blas", one, "reopen"));
  assert.equal((await own(one)).progress, 40);
  assert.equal((await figure("carla", id)).percent, 30);
  // Written as 100 by some other way, reopening leaves it at 99.
  ok(await step("blas", one, "finish"));
  await sql`update work_package set progress = 100 where id = ${one}`;
  ok(await step("blas", one, "reopen"));
  assert.equal((await own(one)).progress, 99);
  // Whoever reopens may say how far it is, but not 100.
  ok(await step("blas", one, "finish"));
  refused(await step("blas", one, "reopen", { progress: 100 }), /100 %/);
  ok(await step("blas", one, "reopen", { progress: 20 }));
  assert.equal((await own(one)).progress, 20);
  const heavy = await change("blas", other, { weight: 10_001 }).catch((error: Error) => error);
  assert.ok(heavy instanceof Error, "a weight out of bounds does not get in");
});

test("parents count by what is under them; cancelled ones by nothing", async () => {
  const id = await project();
  const phase = await make(id, { typeId: "phase", title: "Fase" });
  const [a, b] = [await make(id, { parentId: phase }), await make(id, { parentId: phase })];
  ok(await step("blas", a, "finish"));
  // The phase is no package of its own: one of two.
  assert.deepEqual([(await figure("ana", id)).percent, (await figure("ana", id)).counted], [50, 2]);
  ok(await step("blas", b, "cancel"));
  assert.deepEqual(
    [(await figure("ana", id)).percent, (await figure("ana", id)).counted],
    [100, 1],
  );
  // With all under it cancelled, it is a package again, and it is open.
  ok(await step("blas", a, "reopen"));
  ok(await step("blas", a, "cancel"));
  assert.deepEqual([(await figure("ana", id)).percent, (await figure("ana", id)).counted], [0, 1]);
  ok(await work.packageTrash!({ as: "ana", data: { id: phase } }));
  assert.equal((await figure("ana", id)).percent, null, "what is in the trash is out");
});

test("deliverables: finished and, if its flow asks for it, approved", async () => {
  await sql`insert into work_flow (id, name) values ('approved', 'Con aprobación')`;
  const definition = {
    start: "status-new",
    statuses: ["status-new", "status-doing", "status-done"],
    transitions: [
      {
        id: "finish",
        name: "Entregar",
        from: ["status-new", "status-doing"],
        to: "status-done",
        approval: { votes: 1, roles: [], people: [] },
      },
      { id: "close", name: "Cerrar", from: ["status-doing"], to: "status-done" },
      { id: "reopen", name: "Reabrir", from: ["status-done"], to: "status-doing" },
    ],
  };
  await sql`
    insert into work_flow_version (flow_id, number, state, definition, created_at, published_at)
    values ('approved', 1, 'published', ${JSON.stringify(definition)}::jsonb, 0, 0)
  `;
  const id = await project();
  await sql`
    update project_type set flow_id = 'approved', flow_number = 1
    where project_id = ${id} and type_id = 'deliverable'
  `;
  ok(await method("ana", id, "deliverables"));
  const one = await make(id, { typeId: "deliverable" });
  await make(id, { typeId: "deliverable", title: "Otro" });
  await make(id, { title: "Una tarea no es un entregable" });
  const said = async () => (await figure("carla", id)).percent;
  assert.equal(await said(), 0);

  const vote = async () => {
    assert.equal(ok(await step("blas", one, "finish")).waiting, true);
    assert.equal(await said(), 0, "waiting is not approved");
    const [waiting] = await sql<{ id: string }>`
      select id from work_approval where package_id = ${one} and state = 'waiting'
    `;
    const voted = await work.packageVote!({
      as: "ana",
      data: { id: one, approvalId: waiting!.id, approves: true },
    });
    assert.equal(ok(voted).ended, "approved");
  };
  await vote();
  assert.equal(await said(), 50);
  ok(await step("blas", one, "reopen"));
  assert.equal(await said(), 0, "reopened, not approved again");
  // Finished the other way, past the approval.
  ok(await step("blas", one, "close"));
  assert.equal(await said(), 0, "finished, but not approved");
  ok(await step("blas", one, "reopen"));
  await vote();
  assert.equal(await said(), 50);

  // Without an approval in its flow, finished is approved.
  const plain = await project();
  ok(await method("ana", plain, "deliverables"));
  const given = await make(plain, { typeId: "deliverable" });
  ok(await step("blas", given, "finish"));
  assert.equal((await figure("carla", plain)).percent, 100);
});

test("a project inside counts by the method of its parent, only for who reaches it", async () => {
  const id = await project();
  ok(await method("ana", id, "effort"));
  // Ana alone is in it: Carla and Blas do not reach it.
  const inside = await project(id, false);
  await make(id, { estimatedMinutes: 600, remainingMinutes: 300 });
  const theirs = await make(inside, { estimatedMinutes: 600, remainingMinutes: 0 });
  await make(inside);
  // Its own method does not count: only one way.
  ok(await method("ana", inside, "manual"));
  const ana = await figure("ana", id);
  assert.deepEqual([ana.percent, ana.counted, ana.missing, ana.hidden], [75, 2, 1, false]);
  const carla = await figure("carla", id);
  assert.deepEqual([carla.percent, carla.counted, carla.missing, carla.hidden], [50, 1, 0, true]);
  assert.equal(JSON.stringify(carla).includes(inside), false, "nor which one");

  // What is reserved counts for all, and nothing says it.
  const reserved = await make(id, { reserved: true, estimatedMinutes: 600, remainingMinutes: 600 });
  refused(await work.packageState!({ as: "carla", data: { ref: reserved } }), /no existe/);
  const now = await figure("carla", id);
  assert.deepEqual([now.percent, now.counted], [25, 2]);

  // Archived inside: what was not finished is out, what was is not.
  ok(await step("ana", theirs, "finish"));
  ok(await projects.projectArchive!({ as: "ana", data: { id: inside, archived: true } }));
  const later = await figure("ana", id);
  // 300 of 600, 0 of 600 reserved, and 600 of 600 finished inside.
  assert.deepEqual([later.percent, later.counted, later.missing], [50, 3, 0]);
});

test("the manual method: by who runs it, with who and when; nothing written is not 0%", async () => {
  const id = await project();
  refused(
    await progress.projectProgressSet!({ as: "ana", data: { id, percent: 62 } }),
    /método manual/,
  );
  ok(await method("ana", id, "manual"));
  const empty = await figure("carla", id);
  assert.deepEqual([empty.method, empty.percent, empty.may], ["manual", null, false]);
  refused(await progress.projectProgressSet!({ as: "blas", data: { id, percent: 62 } }), /papel/);
  ok(await progress.projectProgressSet!({ as: "ana", data: { id, percent: 62 } }));
  const said = await figure("carla", id);
  assert.equal(said.percent, 62);
  assert.match(said.by, /ana/i);
  assert.ok(said.at > 0);
  assert.equal((await figure("ana", id)).may, true);
  const { changes } = ok(await projects.projectChanges!({ as: "ana", data: { id } }));
  assert.deepEqual(changes[0].changes, [{ field: "progressManual", from: null, to: 62 }]);
  refused(
    await progress.projectProgressSet!({ as: "ana", data: { id: "nope", percent: 1 } }),
    /no existe/,
  );
  refused(await progress.projectProgress!({ as: "blas", data: { id: "nope" } }), /no existe/);
});

test("a package's own progress as its screen reads it", async () => {
  const id = await project();
  const one = await make(id);
  ok(await change("blas", one, { progress: 30 }));
  const read = ok(await progress.packageProgress!({ as: "carla", data: { packageId: one } }));
  assert.deepEqual(
    [read.progress.value, read.progress.weight, read.progress.method, read.progress.may],
    [30, 1, "packages", false],
  );
  const blas = ok(await progress.packageProgress!({ as: "blas", data: { packageId: one } }));
  assert.equal(blas.progress.may, true);
  ok(await step("blas", one, "finish"));
  const closed = ok(await progress.packageProgress!({ as: "blas", data: { packageId: one } }));
  assert.deepEqual([closed.progress.closed, closed.progress.may], [true, false]);
});

test("in the lists, one with others inside is the mean of theirs, level by level", async () => {
  const views = await loadFunctions("work-views.functions.ts");
  const id = await project();
  const top = await make(id, { title: "Arriba" });
  const middle = await make(id, { title: "En medio", parentId: top });
  const low = await make(id, { title: "Abajo", parentId: middle });
  const other = await make(id, { title: "Hermano", parentId: middle });
  ok(await change("blas", low, { progress: 50 }));
  ok(await change("blas", top, { progress: 90 }));
  ok(await step("blas", other, "start"));
  ok(await step("blas", other, "finish"));
  const list = async () => {
    const answer = ok(
      await views.workFind!({
        as: "blas",
        data: { query: { projects: [id] }, today: "2027-01-01" },
      }),
    );
    return Object.fromEntries(
      answer.packages.map((one: any) => [one.title, [one.progress.percent, one.progress.own]]),
    );
  };
  assert.deepEqual(await list(), {
    Arriba: [75, false],
    "En medio": [75, false],
    Abajo: [50, true],
    Hermano: [100, true],
  });
  const { progress: read } = ok(
    await progress.packageProgress!({ as: "blas", data: { packageId: top } }),
  );
  assert.equal(read.inside, 75);
});
