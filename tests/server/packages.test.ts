import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The work packages, through the functions the window calls, each with who calls it. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let fn: Functions;
let files: typeof import("../../src/server/projects/files.ts");
let extensions: { forgetExtensionChoice: (id?: string) => void };

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  files = (await loadFunctions("projects/files.ts")) as never;
  extensions = (await loadFunctions("extensions.ts")) as never;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  for (const id of ["blas", "carla", "dani"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

let codes = 0;
/** One that Ana runs, where Blas works and Carla only reads. Dani is not in it. */
async function project(more: Record<string, unknown> = {}): Promise<{ id: string; code: string }> {
  const code = `W${(codes += 1)}`;
  const made = await projects.projectCreate!({
    as: "ana",
    data: {
      name: `Proyecto ${codes}`,
      code,
      kind: "project",
      orgId: "o1",
      parentId: null,
      templateId: null,
      ...more,
    },
  });
  assert.equal(made.ok, true, made.error ?? "");
  for (const [subjectId, roleId] of [
    ["blas", "integrante"],
    ["carla", "lectura"],
  ])
    await projects.projectMemberAdd!({
      as: "ana",
      data: { id: made.id, kind: "user", subjectId, roleId },
    });
  return { id: made.id as string, code };
}
async function make(as: string, projectId: string, more: Record<string, unknown> = {}) {
  const made = await fn.packageCreate!({
    as,
    data: { projectId, typeId: "task", title: "Una tarea", ...more },
  });
  assert.equal(made.ok, true, made.error ?? "");
  return made as unknown as { id: string; ref: string };
}
const read = (as: string, ref: string) => fn.packageState!({ as, data: { ref } });
const seen = async (as: string, ref: string) => {
  const answer = await read(as, ref);
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer.package;
};
const change = (as: string, id: string, version: number, patch: Record<string, unknown>) =>
  fn.packageUpdate!({ as, data: { id, version, patch } });
const step = (as: string, id: string, transition: string, more: Record<string, unknown> = {}) =>
  fn.packageStep!({ as, data: { id, version: 1, transition, ...more } });
const list = async (as: string, projectId: string, show = "open", query = "") =>
  fn.packagesList!({ as, data: { projectId, show, query } });
const told = async (who: string) =>
  (
    await sql<{
      kind: string;
      title: string;
    }>`select kind, title from notice where user_id = ${who} order by created_at, id`
  ).map((row) => `${row.kind} ${row.title}`);

test("off, or for whoever is not in the project, every door answers the same as for nothing", async () => {
  const { id: projectId } = await project();
  const one = await make("ana", projectId);
  const other = await make("ana", projectId);
  const inputs: Record<string, Record<string, unknown>> = {
    packagesList: { projectId },
    packageForm: { projectId },
    packageState: { ref: one.ref },
    packageChanges: { id: one.id },
    packageCreate: { projectId, typeId: "task", title: "x" },
    packageUpdate: { id: one.id, version: 1, patch: { title: "x" } },
    packageStep: { id: one.id, version: 1, transition: "start" },
    packageMove: { id: one.id, projectId: "x" },
    packageTrash: { id: one.id },
    packageRestore: { id: one.id },
    packagePurge: { id: one.id },
    packagePerson: { id: one.id, userId: "dani", role: "watcher", on: true },
    packageRelate: { id: one.id, kind: "blocks", back: false, otherId: other.id },
    packageUnrelate: { id: one.id, partId: "x" },
    packageComment: { id: one.id, body: "x" },
    packageCommentSet: { id: one.id, partId: "x", body: null },
    packageDocument: { id: one.id, pick: { kind: "document", id: "x", shareId: null } },
    packageDocumentRemove: { id: one.id, partId: "x" },
    packageRedact: { id: one.id, changeId: 1 },
    packageVote: { id: one.id, approvalId: "x", approves: true },
    packageWithdraw: { id: one.id, partId: "x" },
    packageDuplicate: { id: one.id, otherId: other.id, transition: "cancel", version: 1 },
    packageFileRemove: { id: one.id, partId: "x" },
  };
  const doors = [
    ...readFileSync("src/server/packages.functions.ts", "utf8").matchAll(
      /export const (\w+) = createServerFn/g,
    ),
  ].map((found) => found[1]!);
  // One that is new and not written above fails here.
  assert.deepEqual(
    doors.filter((name) => !["packagesFind", "packageDocuments"].includes(name)).sort(),
    Object.keys(inputs).sort(),
  );
  for (const [name, data] of Object.entries(inputs))
    assert.equal((await fn[name]!({ as: "dani", data })).code, "missing", name);
  const found = await fn.packagesFind!({ as: "dani", data: { query: one.ref } });
  assert.deepEqual(found.packages, []);
  await sql`update app_plugin set enabled = false where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  for (const [name, data] of Object.entries({
    ...inputs,
    packagesFind: { query: "" },
    packageDocuments: { query: "" },
  }))
    assert.equal((await fn[name]!({ as: "ana", data })).code, "forbidden", name);
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});

test("numbers in order, found by its reference, and each level does what it may", async () => {
  const { id, code } = await project();
  const first = await make("blas", id, { priorityId: "priority-high", labels: ["a", "A", " b "] });
  const second = await make("ana", id, { parentId: first.id });
  assert.deepEqual([first.ref, second.ref], [`${code}-0001`, `${code}-0002`]);
  const mine = await seen("carla", `${code.toLowerCase()}-1`);
  assert.deepEqual([mine.id, mine.labels, mine.children.length], [first.id, ["a", "b"], 1]);
  assert.deepEqual([mine.may.change, mine.steps.length], [false, 0]);
  assert.equal((await change("carla", first.id, 1, { title: "No" })).code, "forbidden");
  const refused = await fn.packageCreate!({
    as: "carla",
    data: { projectId: id, typeId: "task", title: "No" },
  });
  assert.equal(refused.code, "forbidden");
  // What was refused took no number.
  assert.equal((await make("blas", id)).ref, `${code}-0003`);
  assert.equal((await list("carla", id)).packages.length, 3);
  assert.equal((await list("carla", id, "open", `${code}-2`)).packages[0].id, second.id);
});

test("what is written is checked: parents, people, dates, types and lists", async () => {
  const { id } = await project();
  const { id: elsewhere } = await project();
  const top = await make("ana", id);
  const below = await make("ana", id, { parentId: top.id });
  const stranger = await make("ana", elsewhere);
  const bad: Record<string, unknown>[] = [
    { parentId: below.id },
    { parentId: top.id },
    { parentId: stranger.id },
    { assigneeId: "dani" },
    { responsibleId: "nobody" },
    { priorityId: "severity-low" },
    { teamId: "x" },
    { typeId: "x" },
    { startDate: "2027-03-02", endDate: "2027-03-01" },
    { title: "   " },
  ];
  for (const patch of bad)
    assert.equal((await change("ana", top.id, 1, patch)).ok, false, JSON.stringify(patch));
  assert.equal((await seen("ana", top.id)).version, 1);
  await assert.rejects(change("ana", top.id, 1, { statusId: "status-done" }));
  const milestone = await make("ana", id, { typeId: "milestone", endDate: "2027-05-01" });
  const day = await seen("ana", milestone.id);
  assert.deepEqual([day.startDate, day.endDate], ["2027-05-01", "2027-05-01"]);
});

test("two at once: different fields both stand, the same one is refused and says who", async () => {
  const { id } = await project();
  const { id: one } = await make("ana", id);
  assert.equal((await change("ana", one, 1, { title: "De Ana" })).version, 2);
  // Blas had version 1 on the screen.
  assert.equal((await change("blas", one, 1, { description: "De Blas" })).version, 3);
  const late = await change("blas", one, 1, { title: "Tarde", deadline: "2027-01-01" });
  assert.equal(late.code, "conflict");
  assert.deepEqual(
    (late as unknown as { fields: { field: string; vars: unknown }[] }).fields.map((item) => [
      item.field,
      item.vars,
    ]),
    [["title", { who: "ana" }]],
  );
  const now = await seen("ana", one);
  assert.deepEqual(
    [now.title, now.description, now.deadline, now.version],
    ["De Ana", "De Blas", null, 3],
  );
  const { changes } = await fn.packageChanges!({ as: "carla", data: { id: one } });
  assert.deepEqual(changes[0].changes, [{ field: "description", from: "", to: "De Blas" }]);
  assert.equal(changes.length, 3);
  // To write the same that there is changes nothing and leaves no trace.
  assert.equal((await change("ana", one, 3, { title: "De Ana" })).version, 3);
});

test("the state only moves by the steps of its flow", async () => {
  const { id } = await project();
  const { id: one } = await make("ana", id, { assigneeId: "blas" });
  assert.deepEqual(
    (await seen("blas", one)).steps.map((item: { id: string }) => item.id),
    ["start", "finish", "cancel"],
  );
  assert.equal((await step("blas", one, "reopen")).code, "conflict");
  assert.equal((await step("carla", one, "start")).code, "forbidden");
  assert.equal((await step("blas", one, "start")).ok, true);
  const done = await step("blas", one, "finish", {
    version: 2,
    comment: "Hecho",
    patch: { resolutionId: "resolution-done" },
  });
  assert.equal(done.ok, true, done.error ?? "");
  let now = await seen("ana", one);
  assert.equal(now.status.id, "status-done");
  assert.ok(now.closedAt);
  assert.deepEqual([now.resolutionId, now.comments[0].body], ["resolution-done", "Hecho"]);
  assert.equal((await list("ana", id)).packages.length, 0);
  assert.equal((await list("ana", id, "all")).packages.length, 1);
  await step("blas", one, "reopen", { version: 3 });
  now = await seen("ana", one);
  assert.deepEqual([now.closedAt, now.resolutionId], [null, null]);
});

test("its people, and only those who still reach it are told", async () => {
  const { id } = await project();
  await sql`delete from notice`;
  const one = await make("ana", id, { title: "Aviso", assigneeId: "blas" });
  assert.deepEqual(await told("blas"), [`work-assigned ${one.ref} Aviso`]);
  // A reader may watch, and nothing else; nobody makes others watch who are not in the project.
  const set = (as: string, userId: string, role: string, on = true) =>
    fn.packagePerson!({ as, data: { id: one.id, userId, role, on } });
  assert.equal((await set("carla", "carla", "watcher")).ok, true);
  assert.equal((await set("carla", "carla", "reviewer")).code, "forbidden");
  assert.equal((await set("ana", "dani", "reviewer")).ok, false);
  assert.equal((await set("ana", "carla", "reviewer")).ok, true);
  await sql`delete from notice`;
  await fn.packageComment!({
    as: "blas",
    data: { id: one.id, body: "Mira @carla", mentions: ["carla", "dani"] },
  });
  assert.deepEqual(await told("carla"), [`mention ${one.ref} Aviso`]);
  assert.deepEqual(await told("ana"), [`comment ${one.ref} Aviso`]);
  assert.deepEqual(await told("dani"), []);
  // Restricted: its title does not travel.
  await change("ana", one.id, 1, { classification: "restricted" });
  assert.equal((await change("blas", one.id, 2, { classification: null })).code, "forbidden");
  await sql`delete from notice`;
  await step("ana", one.id, "start", { version: 2 });
  assert.deepEqual(await told("carla"), [`work-state ${one.ref}`]);
  // Out of the project: still written in the package, and it says so.
  await sql`delete from project_member where project_id = ${id} and user_id = 'blas'`;
  assert.deepEqual((await seen("ana", one.id)).gone, ["blas"]);
  await sql`delete from notice`;
  await step("ana", one.id, "review", { version: 3 });
  assert.deepEqual(await told("blas"), []);
});

test("comments: one's own are corrected, others' are only taken out by who runs it", async () => {
  const { id } = await project();
  const { id: one } = await make("ana", id);
  const say = (as: string, body: string, replyTo: string | null = null) =>
    fn.packageComment!({ as, data: { id: one, body, replyTo } });
  const set = (as: string, partId: string, body: string | null) =>
    fn.packageCommentSet!({ as, data: { id: one, partId, body } });
  assert.equal((await say("carla", "No puedo")).code, "forbidden");
  await say("blas", "Primero");
  const [first] = (await seen("ana", one)).comments;
  await say("ana", "Respuesta", first.id);
  const [, answer] = (await seen("ana", one)).comments;
  await say("blas", "A la respuesta", answer.id);
  const comments = (await seen("ana", one)).comments;
  assert.deepEqual(
    comments.map((item: { replyTo: string | null }) => item.replyTo),
    [null, first.id, first.id],
  );
  assert.equal((await set("blas", answer.id, null)).code, "forbidden");
  assert.equal((await set("ana", first.id, "No es mío")).code, "forbidden");
  assert.equal((await set("blas", first.id, "la clave es 1234")).ok, true);
  const [, , last] = (await seen("ana", one)).comments;
  assert.equal((await set("blas", last.id, "otra clave")).ok, true);
  assert.equal((await set("ana", first.id, null)).ok, true);
  const gone = (await seen("carla", one)).comments[0];
  assert.deepEqual([gone.deleted, gone.body], [true, ""]);
  // What it said goes from the history too; that of others, when who runs it empties the entry.
  const history = async () =>
    (await fn.packageChanges!({ as: "ana", data: { id: one } })).changes as {
      id: number;
      kind: string;
      changes: unknown[];
    }[];
  const entry = (await history()).find((item) => item.kind === "comment-changed")!;
  const redact = (as: string) => fn.packageRedact!({ as, data: { id: one, changeId: entry.id } });
  assert.equal((await redact("blas")).code, "forbidden");
  assert.doesNotMatch(JSON.stringify(await history()), /es 1234|commentId/);
  assert.equal((await redact("ana")).ok, true);
  assert.doesNotMatch(JSON.stringify(await history()), /clave/);
  assert.ok((await history()).some((item) => item.id === entry.id && item.kind === "redacted"));
});

test("a comment brings files and documents, and each sees of them what they may", async () => {
  const { id } = await project();
  const { id: one } = await make("ana", id);
  const { id: other } = await make("ana", id);
  const put = (as: string, packageId: string, key: string) =>
    files.keepWorkFile(sql as never, { id: as, name: as } as never, {
      packageId,
      key: `work/${as}/${key}`,
      name: `${key}.png`,
      mime: "image/png",
      size: 5,
      evidence: false,
      talk: true,
    });
  const say = (as: string, more: Record<string, unknown>) =>
    fn.packageComment!({ as, data: { id: one, body: "", replyTo: null, ...more } });
  // Who only reads sends none; nobody brings what another sent, or what is of another package.
  await assert.rejects(put("carla", one, "c1"));
  const mine = (await put("blas", one, "b1")).file.id;
  const elsewhere = (await put("blas", other, "b2")).file.id;
  assert.equal((await say("ana", { files: [mine] })).ok, false);
  assert.equal((await say("blas", { files: [elsewhere] })).ok, false);
  assert.equal((await say("blas", {})).ok, false);
  assert.equal((await say("blas", { files: [mine] })).ok, true);

  await sql`insert into vault_state (user_id, revision) values ('ana', 1) on conflict do nothing`;
  await sql`
    insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev, deleted)
    values ('ana', 'acta', 'Acta reservada', 'markdown', '', ${Date.now()}, ${Date.now()}, 1, false)
  `;
  const acta = { kind: "document", id: "acta", shareId: null };
  assert.equal((await say("blas", { body: "x", documents: [acta] })).ok, false);
  const cited = await say("ana", { body: "Mira", documents: [acta] });
  assert.equal(cited.ok, true, cited.error ?? "");
  // Cited again it is the same one.
  assert.equal((await say("ana", { body: "Otra vez", documents: [acta] })).ok, true);
  const forBlas = await seen("blas", one);
  assert.doesNotMatch(JSON.stringify(forBlas), /reservada/);
  assert.deepEqual(
    [forBlas.documents.length, forBlas.documents[0].view, forBlas.comments.length],
    [1, null, 3],
  );
  const [first, second] = forBlas.comments;
  assert.deepEqual([first.files, first.documents], [[mine], []]);
  assert.deepEqual(second.documents, [forBlas.documents[0].id]);

  // A comment that is taken out leaves its file in the package.
  await fn.packageCommentSet!({ as: "blas", data: { id: one, partId: first.id, body: null } });
  const left = await seen("ana", one);
  assert.deepEqual([left.comments[0].files, left.files.length], [[], 1]);
});

test("relations are seen from both ends, and one out of reach is not shown nor counted", async () => {
  const { id } = await project();
  const secret = await project();
  await sql`delete from project_member where project_id = ${secret.id} and user_id <> 'ana'`;
  const [one, two, hidden] = [
    await make("ana", id),
    await make("ana", id),
    await make("ana", secret.id, { title: "Secreto" }),
  ];
  const relate = (as: string, from: string, kind: string, otherId: string, back = false) =>
    fn.packageRelate!({ as, data: { id: from, kind, back, otherId } });
  assert.equal((await relate("blas", one.id, "blocks", two.id)).ok, true);
  assert.equal((await relate("blas", two.id, "blocks", one.id)).ok, false);
  assert.equal((await relate("blas", one.id, "relates", one.id)).ok, false);
  assert.equal((await relate("blas", one.id, "relates", hidden.id)).code, "missing");
  assert.equal((await relate("ana", one.id, "causes", hidden.id, true)).ok, true);
  const mine = (await seen("ana", two.id)).relations;
  assert.deepEqual([mine[0].kind, mine[0].back, mine[0].other.ref], ["blocks", true, one.ref]);
  assert.equal((await seen("ana", one.id)).relations.length, 2);
  assert.equal((await seen("blas", one.id)).relations.length, 1);
  const { changes } = await fn.packageChanges!({ as: "blas", data: { id: one.id } });
  assert.doesNotMatch(JSON.stringify(changes), /Secreto|Causado/);
  assert.match(JSON.stringify(changes), /Bloquea a/);
  // It is written in both: only reading the other one, or with it archived, is not enough.
  const other = await project();
  const { id: far } = await make("ana", other.id);
  await sql`update project_member set role_id = 'lectura'
    where project_id = ${other.id} and user_id = 'blas'`;
  assert.equal((await relate("blas", one.id, "relates", far)).code, "forbidden");
  await projects.projectArchive!({ as: "ana", data: { id: other.id, archived: true } });
  assert.equal((await relate("ana", one.id, "relates", far)).ok, false);
  // Taken out from either end.
  const [tie] = (await seen("ana", two.id)).relations;
  const cut = (as: string) => fn.packageUnrelate!({ as, data: { id: two.id, partId: tie.id } });
  assert.equal((await cut("carla")).code, "forbidden");
  assert.equal((await cut("blas")).ok, true);
  assert.equal((await seen("blas", one.id)).relations.length, 0);
});

test("a move keeps every reference it had, and takes nobody who does not reach it", async () => {
  const from = await project();
  const to = await project();
  await sql`delete from project_member where project_id = ${to.id} and user_id = 'carla'`;
  await make("ana", to.id);
  const top = await make("ana", from.id, { assigneeId: "blas", responsibleId: "carla" });
  const below = await make("ana", from.id, { parentId: top.id });
  const outer = await make("ana", from.id);
  await change("ana", top.id, 1, { parentId: outer.id });
  const move = (as: string, id: string, projectId: string) =>
    fn.packageMove!({ as, data: { id, projectId } });
  assert.equal((await move("carla", top.id, to.id)).ok, false);
  const moved = await move("ana", top.id, to.id);
  assert.equal(moved.ok, true, moved.error ?? "");
  assert.deepEqual([moved.ref, moved.lost], [`${to.code}-0002`, ["carla"]]);
  for (const ref of [top.ref, `${to.code}-2`]) assert.equal((await seen("blas", ref)).id, top.id);
  const now = await seen("ana", top.ref);
  assert.deepEqual([now.parent, now.assigneeId, now.responsibleId], [null, "blas", null]);
  assert.equal(now.children[0].id, below.id);
  const { changes } = await fn.packageChanges!({ as: "ana", data: { id: top.id } });
  assert.deepEqual(
    changes[0].changes.map((item: { field: string }) => item.field),
    ["ref", "parentId", "responsibleId"],
  );
  assert.equal((await read("carla", top.ref)).code, "missing");
  // And back: another number, and all the ones it had go on leading to it.
  const back = await move("ana", top.id, from.id);
  assert.equal(back.ref, `${from.code}-0004`);
  for (const ref of [top.ref, moved.ref as string, back.ref as string])
    assert.equal((await seen("ana", ref)).id, top.id, ref);
  assert.equal((await make("ana", from.id)).ref, `${from.code}-0006`);
  // Where less care is asked for, only by who runs the one it leaves.
  await sql`update project set level = 'confidential' where id = ${from.id}`;
  assert.equal((await move("blas", outer.id, to.id)).code, "forbidden");
  assert.equal((await move("ana", outer.id, to.id)).ok, true);
  // Everything written of it went along.
  const [stray] = await sql<{ n: number }>`
    select count(*)::int as n from work_change c join work_package w on w.id = c.package_id
    where w.project_id <> c.project_id
  `;
  assert.equal(stray!.n, 0);
});

test("the trash: with all inside or without it, back with its number, and for good", async () => {
  const { id, code } = await project();
  const top = await make("ana", id);
  const mid = await make("blas", id, { parentId: top.id });
  const low = await make("ana", id, { parentId: mid.id });
  const trash = (as: string, one: string, inside = "with") =>
    fn.packageTrash!({ as, data: { id: one, inside } });
  assert.equal((await trash("blas", top.id)).code, "forbidden");
  assert.equal((await trash("blas", mid.id)).code, "forbidden");
  assert.equal((await trash("ana", mid.id, "up")).ok, true);
  assert.equal((await seen("ana", low.id)).parent.id, top.id);
  assert.equal((await trash("ana", top.id)).ok, true);
  assert.equal((await list("ana", id)).packages.length, 0);
  assert.equal((await list("ana", id, "trash")).packages.length, 3);
  assert.equal((await list("carla", id, "trash")).code, "forbidden");
  assert.equal((await read("carla", top.ref)).code, "missing");
  assert.equal((await change("ana", top.id, 9, { title: "x" })).ok, false);
  // It comes back with what went with it, and not with what had gone before.
  assert.equal((await fn.packageRestore!({ as: "ana", data: { id: top.id } })).ok, true);
  assert.deepEqual(
    (await list("ana", id)).packages.map((item: { ref: string }) => item.ref),
    [`${code}-0001`, `${code}-0003`],
  );
  assert.equal((await fn.packagePurge!({ as: "ana", data: { id: top.id } })).ok, false);
  assert.equal((await fn.packagePurge!({ as: "blas", data: { id: mid.id } })).code, "forbidden");
  assert.equal((await fn.packagePurge!({ as: "ana", data: { id: mid.id } })).ok, true);
  const { sweepPackages } = (await loadFunctions("projects/sweeps.ts")) as never as {
    sweepPackages: (on: typeof sql, now: number) => Promise<number>;
  };
  await trash("ana", low.id);
  assert.equal(await sweepPackages(sql, Date.now()), 0);
  assert.equal(await sweepPackages(sql, Date.now() + 31 * 86_400_000), 1);
  assert.equal((await make("ana", id)).ref, `${code}-0004`);
  // For good with all that went with it, and the history of the project names each one.
  const outer = await make("ana", id);
  const inner = await make("ana", id, { parentId: outer.id });
  await trash("ana", outer.id);
  assert.equal((await fn.packagePurge!({ as: "ana", data: { id: outer.id } })).ok, true);
  assert.equal((await list("ana", id, "trash")).packages.length, 0);
  const said = JSON.stringify(
    (await projects.projectChanges!({ as: "ana", data: { id } })).changes,
  );
  for (const ref of [mid.ref, low.ref, outer.ref, inner.ref]) assert.match(said, new RegExp(ref));
});

test("a document is cited, not opened: who may not see it is not told what it is called", async () => {
  const { id } = await project();
  const { id: one } = await make("ana", id);
  await sql`insert into vault_state (user_id, revision) values ('ana', 1) on conflict do nothing`;
  await sql`
    insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev, deleted)
    values ('ana', 'plan', 'Plan secreto', 'markdown', '', ${Date.now()}, ${Date.now()}, 1, false)
  `;
  const cite = (as: string) =>
    fn.packageDocument!({
      as,
      data: { id: one, pick: { kind: "document", id: "plan", shareId: null }, purpose: "evidence" },
    });
  const choices = async (as: string) =>
    JSON.stringify(await fn.packageDocuments!({ as, data: { query: "" } }));
  assert.match(await choices("ana"), /Plan secreto/);
  assert.doesNotMatch(await choices("blas"), /Plan secreto/);
  assert.equal((await cite("blas")).ok, false);
  const done = await cite("ana");
  assert.equal(done.ok, true, done.error ?? "");
  assert.equal((await seen("ana", one)).documents[0].view.title, "Plan secreto");
  const [seenByBlas] = (await seen("blas", one)).documents;
  assert.deepEqual([seenByBlas.view, seenByBlas.purpose], [null, "evidence"]);
  const { changes } = await fn.packageChanges!({ as: "blas", data: { id: one } });
  assert.doesNotMatch(JSON.stringify(changes), /secreto/);
  const partId = seenByBlas.id;
  assert.equal(
    (await fn.packageDocumentRemove!({ as: "blas", data: { id: one, partId } })).ok,
    true,
  );
  const kept = await sql`select 1 from vault_doc where id = 'plan' and not deleted`;
  assert.equal(kept.length, 1);
});

test("a template brings its packages, and a project goes with all of its own", async () => {
  const template = await project({ template: true });
  const top = await make("ana", template.id, { title: "Fase 1", typeId: "phase" });
  await make("ana", template.id, { title: "Paso", parentId: top.id, assigneeId: "blas" });
  const made = await project({ templateId: template.id });
  const { packages } = await list("ana", made.id);
  assert.deepEqual(
    packages.map((item: { ref: string; title: string }) => `${item.ref} ${item.title}`),
    [`${made.code}-0001 Fase 1`, `${made.code}-0002 Paso`],
  );
  assert.equal(packages[1].parentId, packages[0].id);
  assert.equal(packages[1].assigneeId, null);
  assert.equal((await make("ana", made.id)).ref, `${made.code}-0003`);
  await projects.projectArchive!({ as: "ana", data: { id: made.id, archived: true } });
  assert.equal((await change("ana", packages[0].id, 1, { title: "x" })).ok, false);
  const gone = await projects.projectDelete!({ as: "ana", data: { id: made.id, code: made.code } });
  assert.equal(gone.ok, true, gone.error ?? "");
  const left = await sql`select 1 from work_package where project_id = ${made.id}`;
  assert.equal(left.length, 0);
});

test("the history cannot be changed, and every version of a package has its entry", async () => {
  await assert.rejects(sql`update work_change set changes = '[]'::jsonb where version = 1`);
  await assert.rejects(sql`delete from work_change where package_id is not null`);
  const [untold] = await sql<{ n: number }>`
    select count(*)::int as n from work_package w
    where w.version <> (select count(*) from work_change c
      where c.package_id = w.id and c.version is not null)
  `;
  assert.equal(untold!.n, 0);
});
