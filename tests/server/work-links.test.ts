import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The dates of the work in the calendar, and the conversation of a project. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let rules: Functions;
let fn: Functions;
let engine: { runEvents: (on: typeof sql) => Promise<number> };

const PEOPLE = ["ana", "blas", "eva"];
before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  rules = await loadFunctions("rules.functions.ts");
  fn = await loadFunctions("links.functions.ts");
  engine = (await loadFunctions("projects/rules.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create'), ('jefe', 'chat.use')
    on conflict do nothing`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  for (const who of PEOPLE) {
    await person(who, "jefe");
    await sql`insert into app_org_member (org_id, user_id) values ('o1', ${who})`;
  }
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false);
  assert.match(answer.error ?? "", says);
};
let count = 0;
async function place() {
  const code = `L${(count += 1)}X`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name: code, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  await sql`insert into project_member (id, project_id, role_id, user_id, added_at)
    values (${`b-${id}`}, ${id}, 'integrante', 'blas', 0)`;
  return { id: id as string, code };
}
const make = async (projectId: string, title: string, more: object = {}): Promise<string> =>
  ok(await work.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }))
    .id;
const MAY = { from: "2026-05-01", to: "2026-05-31" };
const seen = async (who: string, range = MAY) =>
  ok(await fn.workInCalendar!({ as: who, data: range }));
const show = (who: string, id: string, shown = true) =>
  fn.workCalendarShow!({ as: who, data: { id, shown } });
const titles = (answer: any) => answer.dates.map((one: any) => `${one.kind} ${one.title}`).sort();

test("one's own work is there; a project, when it is turned on, and once", async () => {
  const at = await place();
  await make(at.id, "De Blas", {
    assigneeId: "blas",
    startDate: "2026-04-28",
    endDate: "2026-05-04",
    deadline: "2026-05-08",
  });
  await make(at.id, "De nadie", { startDate: "2026-05-10", endDate: "2026-05-12" });
  await make(at.id, "De junio", { startDate: "2026-06-01", endDate: "2026-06-02" });
  await make(at.id, "Sin fechas");
  await sql`insert into project_sprint (id, project_id, name, start_date, end_date, created_at)
    values (${`s-${at.id}`}, ${at.id}, 'Primero', '2026-05-04', '2026-05-15', 0)`;
  await sql`insert into project_version (id, project_id, name, due_date, created_at)
    values (${`v-${at.id}`}, ${at.id}, '1.0', '2026-05-20', 0)`;
  assert.deepEqual(titles(await seen("blas")), ["deadline De Blas", "package De Blas"]);
  ok(await show("blas", `work:project:${at.id}`));
  const all = await seen("blas");
  assert.deepEqual(titles(all), [
    "deadline De Blas",
    "package De Blas",
    "package De nadie",
    "sprint Primero",
    "version 1.0",
  ]);
  assert.equal(new Set(all.dates.map((one: any) => one.key)).size, all.dates.length);
  const mine = all.dates.find((one: any) => one.kind === "package" && one.title === "De Blas");
  assert.deepEqual(
    [mine.calendarId, mine.start, mine.end],
    ["work:me", "2026-04-28", "2026-05-04"],
  );
  ok(await show("blas", "work:me", false));
  assert.equal(
    (await seen("blas")).dates.find((one: any) => one.title === "De Blas").calendarId,
    `work:project:${at.id}`,
  );
  // A move in the project is the same date in the other place, and never a second one.
  const [row] = await sql<{ id: string }>`
    select id from work_package where project_id = ${at.id} and title = 'De nadie'`;
  await sql`update work_package set start_date = '2026-05-20', end_date = '2026-05-21'
    where id = ${row!.id}`;
  const moved = (await seen("blas")).dates.filter((one: any) => one.title === "De nadie");
  assert.deepEqual(
    moved.map((one: any) => one.start),
    ["2026-05-20"],
  );
  ok(await show("blas", `work:project:${at.id}`, false));
  ok(await show("blas", "work:me"));
});

test("only what the person reaches: not a reserved one, nor a project of others", async () => {
  const at = await place();
  await make(at.id, "Reservado", {
    reserved: true,
    startDate: "2026-05-10",
    endDate: "2026-05-10",
  });
  ok(await show("blas", `work:project:${at.id}`));
  ok(await show("ana", `work:project:${at.id}`));
  assert.deepEqual(
    titles(await seen("blas")).filter((one: string) => /Reserv/.test(one)),
    [],
  );
  assert.equal(titles(await seen("ana")).includes("package Reservado"), true);
  refused(await show("eva", `work:project:${at.id}`), /no existe/);
  // It was shown, and then they were taken out.
  await sql`delete from project_member where id = ${`b-${at.id}`}`;
  const after = await seen("blas");
  assert.equal(
    after.calendars.some((one: any) => one.id === `work:project:${at.id}`),
    false,
  );
});

test("a team and an organization, and an archived project is out", async () => {
  const at = await place();
  await sql`insert into work_team (id, org_id, name, created_at) values ('t1', 'o1', 'Redes', 0)`;
  await sql`insert into work_team_member (team_id, user_id, added_at) values ('t1', 'blas', 0)`;
  const id = await make(at.id, "Del equipo", { startDate: "2026-05-05", endDate: "2026-05-05" });
  await sql`update work_package set team_id = 't1' where id = ${id}`;
  ok(await show("blas", "work:team:t1"));
  const [one] = (await seen("blas")).dates.filter((each: any) => each.title === "Del equipo");
  assert.equal(one.calendarId, "work:team:t1");
  ok(await show("blas", "work:team:t1", false));
  ok(await show("blas", "work:org:o1"));
  assert.ok(titles(await seen("blas")).includes("package Del equipo"));
  await sql`update project set archived_at = 1 where id = ${at.id}`;
  assert.equal(titles(await seen("blas")).includes("package Del equipo"), false);
  // Out of the organization, no longer of its teams.
  const teams = async () =>
    (await seen("blas")).calendars.filter((one: any) => one.kind === "team").length;
  assert.equal(await teams(), 1);
  await sql`delete from app_org_member where user_id = 'blas'`;
  assert.equal(await teams(), 0);
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'blas')`;
});

async function group(id: string, ...people: string[]) {
  await sql`insert into chat_conversation (id, kind, name, last_at, created_at)
    values (${id}, 'group', ${`Grupo ${id}`}, 0, 0)`;
  for (const who of people)
    await sql`insert into chat_member (conversation_id, user_id, joined_at) values (${id}, ${who}, 0)`;
}
const link = (who: string, projectId: string, conversationId: string | null) =>
  fn.projectChatLink!({ as: who, data: { projectId, conversationId } });

test("a chat is linked by who manages the project and is in it, and gives access to nothing", async () => {
  const at = await place();
  await group("g1", "ana", "eva");
  await group("g2", "blas");
  await sql`insert into chat_conversation (id, kind, direct_key, last_at, created_at)
    values ('d1', 'direct', ${"ana\nblas"}, 0, 0)`;
  for (const who of ["ana", "blas"])
    await sql`insert into chat_member (conversation_id, user_id, joined_at) values ('d1', ${who}, 0)`;
  refused(await link("blas", at.id, "g2"), /no lo permite/);
  refused(await link("ana", at.id, "g2"), /en el que estés/);
  refused(await link("ana", at.id, "d1"), /en el que estés/);
  const { options } = ok(await fn.projectChatOptions!({ as: "ana", data: { projectId: at.id } }));
  assert.deepEqual(
    options.map((one: any) => one.id),
    ["g1"],
  );
  ok(await link("ana", at.id, "g1"));
  const read = (who: string) => fn.projectChat!({ as: who, data: { projectId: at.id } });
  assert.deepEqual(ok(await read("ana")).chat, { id: "g1", name: "Grupo g1" });
  // Blas is in the project and not in the chat: there is one, and its name is not said.
  const blas = ok(await read("blas"));
  assert.deepEqual([blas.linked, blas.chat], [true, null]);
  // Eva is in the chat, and that gives nothing of the project.
  refused(await read("eva"), /no existe/);
  const said = await sql<{ changes: unknown }>`
    select changes from work_change where project_id = ${at.id} and kind = 'chat-linked'`;
  assert.doesNotMatch(JSON.stringify(said), /Grupo/);
  ok(await link("ana", at.id, null));
  assert.equal(ok(await read("ana")).linked, false);
});

test("a rule tells the chat its name and the reference, and nothing else", async () => {
  const at = await place();
  const save = () =>
    rules.ruleSave!({
      as: "ana",
      data: {
        projectId: at.id,
        name: "Llega trabajo",
        rule: { trigger: { on: "created" }, where: [], actions: [{ do: "chat" }] },
      },
    });
  refused(await save(), /no tiene un chat/);
  await group("g3", "ana", "eva");
  ok(await link("ana", at.id, "g3"));
  const { id } = ok(await save());
  ok(await rules.ruleSwitch!({ as: "ana", data: { id, on: true } }));
  const tell = async (title: string) => {
    await make(at.id, title);
    while (await engine.runEvents(sql));
    return sql<{ body: string; kind: string; author_id: string | null; epoch: number | null }>`
      select body, kind, author_id, epoch from chat_message where conversation_id = 'g3' order by seq`;
  };
  const told = await tell("Cosa muy secreta");
  assert.deepEqual(told, [
    { body: `Llega trabajo: ${at.code}-0001`, kind: "system", author_id: null, epoch: null },
  ]);
  // Nobody read it for having written it.
  const [me] = await sql<{ read_seq: number }>`
    select read_seq from chat_member where conversation_id = 'g3' and user_id = 'ana'`;
  assert.equal(Number(me!.read_seq), 0);
  // One that is reserved is not named there.
  await make(at.id, "De unos pocos", { reserved: true });
  while (await engine.runEvents(sql));
  const [after] = await sql<{ n: number }>`
    select count(*)::int as n from chat_message where conversation_id = 'g3'`;
  assert.equal(Number(after!.n), 1);
  // Out of the chat, the rule of that person no longer writes there.
  await sql`delete from chat_member where conversation_id = 'g3' and user_id = 'ana'`;
  assert.equal((await tell("Otra")).length, 1);
});

test("the codes are those of the projects of each one", async () => {
  const at = await place();
  assert.ok(ok(await fn.workCodes!({ as: "blas", data: undefined })).codes.includes(at.code));
  assert.equal(
    ok(await fn.workCodes!({ as: "eva", data: undefined })).codes.includes(at.code),
    false,
  );
});

test("a message shows the packages it names, and only to who reaches them", async () => {
  const at = await place();
  const id = await make(at.id, "Revisar el plano", { assigneeId: "blas" });
  const hidden = await make(at.id, "Con cuidado", { reserved: true });
  const refs = [`${at.code}-0001`, `${at.code.toLowerCase()}-2`, `${at.code}-99`, "CVE-2026"];
  const cards = async (who: string) => ok(await fn.workCards!({ as: who, data: { refs } })).cards;
  const all = await cards("ana");
  assert.deepEqual(
    all.map((one: any) => [one.asked, one.package.id]).sort(),
    [
      [refs[0], id],
      [refs[1], hidden],
    ].sort(),
  );
  assert.equal(all[0].works, true);
  assert.deepEqual(
    (await cards("blas")).map((one: any) => one.package.id),
    [id],
  );
  assert.deepEqual(await cards("eva"), []);
  await sql`update work_package set deleted_at = 1 where id = ${id}`;
  assert.deepEqual(await cards("blas"), []);
});

test("writing, a package is found by its number, its reference or its title", async () => {
  const near = await place();
  const far = await place();
  const a = await make(near.id, "Zócalo del norte");
  const b = await make(far.id, "Zócalo del sur", { assigneeId: "ana" });
  await make(far.id, "Zócalo cerrado");
  await sql`update work_package set closed_at = 1 where project_id = ${far.id} and number = 2`;
  await sql`insert into chat_conversation (id, kind, name, last_at, created_at)
    values ('talk', 'group', 'Obra', 0, 0)`;
  await sql`insert into project_chat (project_id, conversation_id, linked_by, linked_at)
    values (${near.id}, 'talk', 'ana', 0)`;
  const offer = async (query: string, conversationId?: string, who = "ana") =>
    ok(await fn.workOffer!({ as: who, data: { query, conversationId } })).packages.map(
      (one: any) => one.id,
    );
  assert.deepEqual((await offer("zócalo", "talk")).slice(0, 2), [a, b]);
  assert.deepEqual((await offer("zócalo")).slice(0, 2), [b, a]);
  assert.equal((await offer("zócalo")).length, 3);
  assert.equal((await offer("", "talk"))[0], a);
  assert.equal((await offer("1", "talk"))[0], a);
  assert.deepEqual(await offer(`${far.code}-1`), [b]);
  assert.deepEqual(await offer("zócalo", "talk", "eva"), []);
  const places = ok(await fn.workPlaces!({ as: "ana", data: { conversationId: "talk" } })).places;
  assert.deepEqual([places[0].id, places[0].linked], [near.id, true]);
  assert.deepEqual(
    ok(await fn.workPlaces!({ as: "eva", data: { conversationId: "x" } })).places,
    [],
  );
});
