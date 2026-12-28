import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What comes from other tools: tables and OpenProject, whole, once, and undone. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let imports: Functions;
let store: any;
let engine: any;
let openproject: any;

process.env.GRAFITO_ENCRYPTION_KEY = "only-for-this-test-of-what-is-imported";

const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};
const actor = (id: string) => ({ id, name: id, loginName: id, configures: false }) as any;

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  imports = await loadFunctions("imports.functions.ts");
  store = await loadFunctions("imports/store.ts");
  engine = await loadFunctions("imports/engine.ts");
  openproject = await loadFunctions("imports/openproject.ts");
  const forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  for (const who of ["ana", "blas", "lea"]) await person(who, "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  forget();
  await sql`insert into app_setting (key, value) values ('clamav_enabled', '0')`;
});
after(closeDatabase);

let codes = 0;
async function project() {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Mudanza",
        code: `M${(codes += 1)}`,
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
  return id as string;
}

const take = async (projectId: string, text: string, name = "tareas.csv") => {
  const { id } = await store.takeTable(sql, actor("ana"), projectId, {
    name,
    bytes: new TextEncoder().encode(text),
  });
  await store.guessImport(sql, actor("ana"), id);
  return id as string;
};
const move = (id: string, what: string, as = "ana"): any =>
  imports.importMove!({ as, data: { id, move: what } });
const state = async (id: string) =>
  (await sql<any>`select state, problem, secret from work_import where id = ${id}`)[0];
/** The loop, until it has nothing to do. */
async function run(id: string) {
  for (let turns = 0; turns < 50; turns += 1) {
    await engine.tendImports(sql);
    const now = await state(id);
    if (!["reading", "running", "undoing"].includes(now.state)) return now;
    // What waits for the other server does not wait here.
    await sql`update work_import set lease_until = 0 where id = ${id}`;
  }
  throw new Error("it never ends");
}
const rows = (projectId: string) => sql<any>`
  select w.*, s.category, s.name as status, (select title from work_package x where x.id = w.parent_id) as above
  from work_package w join work_choice s on s.id = w.status_id
  where w.project_id = ${projectId} and w.deleted_at is null order by w.number
`;

const TABLE = `Id;Título;Tipo;Estado;Asignado;Padre;Predecesoras;Inicio;Fin;Estimado;Creado;Autor;Versión
1;Obra;Tarea;En curso;blas;;;01/02/2026;28/02/2026;8;05/01/2026;Rosa;1.0
2;Pintar;Tarea;Nuevo;Nadie;1;3;10/02/2026;12/02/2026;1h 30m;;;1.0
3;Lijar;Rara;Cancelado;;1;;;;;;;
`;

test("a table comes whole, with what ties it, and says what had no place", async () => {
  const id = await project();
  await sql`insert into work_rule (id, project_id, name, state, runs_as, number, since, created_at, updated_at)
    values (${`r-${id}`}, ${id}, 'Oye', 'on', 'ana', 1, '2020-01-01', 0, 0)`.catch(() => undefined);
  const one = await take(id, TABLE);
  const read = ok(await imports.importRead!({ as: "ana", data: { id: one } }));
  assert.deepEqual(read.settings.columns.slice(0, 7), [
    "id",
    "title",
    "type",
    "status",
    "assignee",
    "parent",
    "follows",
  ]);
  assert.deepEqual([read.checked.total, read.checked.fresh, read.checked.wrong], [3, 3, 0]);
  assert.deepEqual(read.settings.words.person, { blas: "blas" });
  assert.ok(read.checked.notes.some((it: any) => it.note.vars.value === "Rara"));
  assert.equal((await rows(id)).length, 0, "looking writes nothing");
  assert.equal(((await imports.importRead!({ as: "blas", data: { id: one } })) as any).ok, false);
  assert.equal((await move(one, "start", "blas")).ok, false);
  ok(await move(one, "start"));
  assert.deepEqual(await run(one), { state: "done", problem: "", secret: null });
  const [obra, pintar, lijar] = await rows(id);
  assert.deepEqual(
    [obra.title, obra.status, obra.assignee_id, obra.author_id, obra.author_name],
    ["Obra", "En curso", "blas", null, "Rosa"],
  );
  assert.equal(new Date(Number(obra.created_at)).toISOString().slice(0, 10), "2026-01-05");
  assert.deepEqual([pintar.above, pintar.estimated_minutes, lijar.above], ["Obra", 90, "Obra"]);
  assert.ok(lijar.closed_at, "a closed one is closed");
  const [link] =
    await sql<any>`select from_id, to_id, type from work_dependency where to_id = ${pintar.id}`;
  assert.deepEqual(link, { from_id: lijar.id, to_id: pintar.id, type: "FS" });
  assert.equal((await sql`select 1 from project_version where project_id = ${id}`).length, 1);
  // Nobody hears it.
  assert.equal((await sql`select 1 from work_event where project_id = ${id}`).length, 0);
  const report = ok(
    await imports.importReport!({ as: "ana", data: { id: one, state: "noted", after: -1 } }),
  );
  assert.deepEqual(
    report.rows.map((row: any) => [row.title, row.notes.length]),
    [
      ["Pintar", 1],
      ["Lijar", 1],
    ],
  );
  const kinds = await sql<any>`select kind, via from work_change where package_id = ${obra.id}`;
  assert.deepEqual(kinds[0], { kind: "imported", via: "import" });
});

test("bringing it again brings only what is new, and what changed waits for a person", async () => {
  const id = await project();
  const first = await take(id, TABLE);
  ok(await move(first, "start"));
  await run(first);
  const changed =
    TABLE.replace("Pintar;Tarea", "Pintar de azul;Tarea") + "4;Barrer;Tarea;Nuevo;;;;;;;;;\n";
  const again = await take(id, changed);
  const read = ok(await imports.importRead!({ as: "ana", data: { id: again } }));
  assert.deepEqual([read.checked.fresh, read.checked.same, read.checked.differs], [1, 2, 1]);
  ok(await move(again, "start"));
  await run(again);
  const all = await rows(id);
  assert.deepEqual(
    all.map((row) => row.title),
    ["Obra", "Pintar", "Lijar", "Barrer"],
  );
  const { rows: differ } = ok(
    await imports.importReport!({ as: "ana", data: { id: again, state: "differs", after: -1 } }),
  );
  assert.equal(differ.length, 1);
  const at = { id: again, n: differ[0].n };
  const seen = ok(await imports.importDifference!({ as: "ana", data: at }));
  assert.deepEqual(seen.fields, [{ field: "title", here: "Pintar", there: "Pintar de azul" }]);
  assert.equal(seen.touched, false);
  assert.equal(
    (
      (await imports.importTake!({
        as: "blas",
        data: { ...at, version: seen.version, fields: ["title"] },
      })) as any
    ).ok,
    false,
  );
  ok(
    await imports.importTake!({
      as: "ana",
      data: { ...at, version: seen.version, fields: ["title"] },
    }),
  );
  assert.equal((await rows(id))[1].title, "Pintar de azul");
  const third = ok(await imports.importRead!({ as: "ana", data: { id: await take(id, changed) } }));
  assert.deepEqual([third.checked.same, third.checked.differs], [4, 0]);
});

test("undone, it takes away what nobody has touched, and it can be brought again", async () => {
  const id = await project();
  const one = await take(id, TABLE);
  ok(await move(one, "start"));
  await run(one);
  const [, pintar] = await rows(id);
  ok(
    await work.packageUpdate!({
      as: "blas",
      data: { id: pintar.id, version: Number(pintar.version), patch: { title: "Pintar bien" } },
    }),
  );
  ok(await move(one, "undo"));
  assert.equal((await run(one)).state, "undone");
  const left = await rows(id);
  assert.deepEqual(
    left.map((row) => [row.title, row.above]),
    [["Pintar bien", null]],
  );
  const again = await take(id, TABLE);
  ok(await move(again, "start"));
  await run(again);
  assert.deepEqual(
    (await rows(id)).map((row) => row.title),
    ["Pintar bien", "Obra", "Lijar"],
  );
});

test("undoing leaves what others wrote in, whenever they did it", async () => {
  const id = await project();
  const one = await take(id, TABLE);
  ok(await move(one, "start"));
  await run(one);
  const [first, second] = await rows(id);
  await sql`insert into work_comment (id, package_id, author_id, author_name, body, created_at)
    values ('de-blas', ${second.id}, 'blas', 'Blas', 'Empiezo yo', 0)`;
  ok(await move(one, "undo"));
  assert.equal((await run(one)).state, "undone");
  assert.deepEqual(
    (await rows(id)).map((row) => row.title),
    [second.title],
  );
  assert.notEqual(first.title, second.title);
});

test("an import waits when its project is archived, and goes on after", async () => {
  const id = await project();
  const one = await take(id, TABLE);
  ok(await move(one, "start"));
  await sql`update project set archived_at = 1 where id = ${id}`;
  assert.equal((await run(one)).state, "paused");
  assert.equal(
    (
      await sql`select 1 from work_import_row where import_id = ${one}
    and state = 'failed'`
    ).length,
    0,
  );
  await sql`update project set archived_at = null where id = ${id}`;
  ok(await move(one, "start"));
  assert.equal((await run(one)).state, "done");
});

test("a row that does not fit stops only itself, and who loses the project stops it all", async () => {
  const id = await project();
  const one = await take(
    id,
    "Id,Título,Inicio\n1,Bien,2026-01-01\n2,Mal,ayer\n3,,2026-01-01\n1,Repetida,\n",
  );
  const read = ok(await imports.importRead!({ as: "ana", data: { id: one } }));
  assert.deepEqual([read.checked.fresh, read.checked.wrong], [1, 3]);
  ok(await move(one, "start"));
  await run(one);
  assert.deepEqual(
    (await rows(id)).map((row) => row.title),
    ["Bien"],
  );
  const listed = ok(await imports.importsList!({ as: "ana", data: { projectId: id } }));
  assert.deepEqual(listed.imports[0].counts, { done: 1, failed: 3 });

  const other = await take(id, "Id,Título\n8,Tarde\n");
  ok(await move(other, "start"));
  await sql`update work_import set created_by = 'blas' where id = ${other}`;
  assert.equal((await run(other)).state, "paused");
  assert.equal((await rows(id)).length, 1);
  ok(await move(other, "start"));
  await run(other);
  assert.equal((await rows(id)).length, 2);
});

// ── OpenProject ──────────────────────────────────────────────────────────────

const KEY = "clave-que-no-sale";
const wp = (id: number, subject: string, more: any = {}, links: any = {}) => ({
  _type: "WorkPackage",
  id,
  subject,
  description: { format: "markdown", raw: `Texto de ${subject}` },
  startDate: "2026-03-02",
  dueDate: "2026-03-06",
  estimatedTime: "PT8H",
  percentageDone: 40,
  createdAt: "2026-01-05T10:00:00Z",
  updatedAt: "2026-02-05T10:00:00Z",
  customField3: "rojo",
  ...more,
  _links: {
    type: { title: "Task" },
    status: { title: "In progress" },
    priority: { title: "Normal" },
    author: { href: "/api/v3/users/7", title: "Rosa Paz" },
    assignee: { href: "/api/v3/users/8", title: "Blas" },
    project: { href: "/api/v3/projects/5" },
    schema: { href: "/api/v3/work_packages/schemas/5-1" },
    ...links,
  },
});
const list = (elements: any[], total = elements.length) => ({
  _type: "Collection",
  total,
  count: elements.length,
  pageSize: 100,
  _embedded: { elements },
});
const asked: any[] = [];
let busy = 1;
/** An OpenProject with two packages of the project and one of another. */
async function server(to: any) {
  asked.push(to);
  const url = new URL(`https://${to.host}${to.path}`);
  const say = (body: unknown, status = 200, headers = {}) => ({
    status,
    headers,
    body: JSON.stringify(body),
  });
  if (to.host === "93.184.215.15")
    return { status: 200, headers: {}, body: "", bytes: new TextEncoder().encode("hola") };
  const path = url.pathname.replace("/op/api/v3", "");
  if (path === "/projects/web") return say({ _type: "Project", id: 5, name: "Web" });
  if (path === "/projects/5/work_packages") {
    // The first time it is busy.
    if (busy-- > 0) return say({}, 429, { "retry-after": "2" });
    return say(
      list([
        wp(11, "Raíz"),
        wp(12, "Hoja", {}, { parent: { href: "/api/v3/work_packages/11" } }),
        wp(13, "Otra"),
        wp(90, "De otro", {}, { project: { href: "/api/v3/projects/6" } }),
      ]),
    );
  }
  if (path === "/work_packages/schemas/5-1") return say({ customField3: { name: "Color" } });
  if (path === "/relations")
    return say(
      list([
        {
          id: 1,
          type: "follows",
          lag: 2,
          _links: { from: { href: "/x/13" }, to: { href: "/x/12" } },
        },
        // Inside of what it waits for: here that has no way out.
        { id: 4, type: "follows", _links: { from: { href: "/x/12" }, to: { href: "/x/11" } } },
        { id: 2, type: "blocks", _links: { from: { href: "/x/11" }, to: { href: "/x/12" } } },
        { id: 3, type: "partof", _links: { from: { href: "/x/11" }, to: { href: "/x/12" } } },
      ]),
    );
  if (path === "/time_entries")
    return say(
      list([
        {
          id: 70,
          hours: "PT1H30M",
          spentOn: "2026-03-02",
          comment: { raw: "Rato" },
          _links: {
            entity: { href: "/api/v3/work_packages/12" },
            user: { title: "Rosa Paz" },
            activity: { title: "Desarrollo" },
          },
        },
      ]),
    );
  if (path === "/work_packages/12/activities")
    return say(
      list([
        {
          id: 31,
          comment: { raw: "Hecho <img src=x onerror=1>" },
          createdAt: "2026-02-01T09:00:00Z",
          _links: { user: { href: "/api/v3/users/7" } },
        },
        { id: 32, internal: true, comment: { raw: "Secreto" }, _links: {} },
        { id: 33, comment: { raw: "" }, _links: {} },
      ]),
    );
  if (path === "/work_packages/12/attachments")
    return say(
      list([
        { id: 41, fileName: "../plano.txt", fileSize: 4, contentType: "text/plain" },
        { id: 42, fileName: "virus.exe", fileSize: 4, contentType: "text/plain" },
        {
          id: 43,
          fileName: "roto.txt",
          fileSize: 4,
          contentType: "text/plain",
          digest: { algorithm: "md5", hash: "00" },
        },
      ]),
    );
  if (/^\/attachments\/4[13]\/content$/.test(path))
    return { status: 302, headers: { location: "https://93.184.215.15/f" }, body: "" };
  return say(list([]));
}
const from = (projectId: string, more = {}, as = "ana"): any =>
  imports.importOpenProject!({
    as,
    data: {
      projectId,
      url: "https://93.184.215.14/op/projects/web",
      key: KEY,
      project: "web",
      allowPrivate: false,
      ...more,
    },
  });

test("only a public address with https is asked, and the key goes to nobody else", async () => {
  const id = await project();
  openproject.useTransport(server);
  for (const url of [
    "http://93.184.215.14",
    "https://127.0.0.1",
    "https://169.254.169.254",
    "https://10.0.0.8",
    "https://[::1]",
    "https://ana:x@93.184.215.14",
    "nada",
  ])
    assert.equal((await from(id, { url })).ok, false, url);
  assert.equal(asked.length, 0);
  assert.equal((await from(id, { allowPrivate: true })).ok, false);
  assert.equal((await from(id, {}, "blas")).ok, false);
});

test("a project of OpenProject comes with its comments, files, hours and links", async () => {
  const id = await project();
  const made = ok(await from(id));
  assert.equal((await run(made.id)).state, "draft");
  const read = ok(await imports.importRead!({ as: "ana", data: { id: made.id } }));
  assert.deepEqual([read.checked.total, read.fields], [3, ["Color"]]);
  assert.deepEqual(read.missed, ["Las relaciones de un tipo que aquí no existe"]);
  assert.ok(!JSON.stringify(read).includes(KEY));
  const settings = structuredClone(read.settings);
  settings.words.status["In progress"] = read.ours.status.find(
    (one: any) => one.name === "En curso",
  ).id;
  ok(await imports.importSettings!({ as: "ana", data: { id: made.id, settings } }));
  ok(await move(made.id, "start"));
  assert.equal((await run(made.id)).state, "done");
  const [raiz, hoja, otra] = await rows(id);
  assert.deepEqual(
    [raiz.title, raiz.status, raiz.progress, raiz.author_name, raiz.estimated_minutes],
    ["Raíz", "En curso", 40, "Rosa Paz", 480],
  );
  assert.equal(hoja.above, "Raíz");
  const [comment] = await sql<any>`select * from work_comment where package_id = ${hoja.id}`;
  assert.deepEqual(
    [comment.author_id, comment.author_name, comment.body, Number(comment.created_at)],
    [
      null,
      "Rosa Paz (OpenProject)",
      "Hecho <img src=x onerror=1>",
      Date.parse("2026-02-01T09:00:00Z"),
    ],
  );
  const files = await sql<any>`select name, size from work_file where package_id = ${hoja.id}`;
  assert.deepEqual(files, [{ name: "plano.txt", size: 4 }]);
  const said = await sql<any>`select notes from work_import_row
    where import_id = ${made.id} and kind = 'detail' and external_id = '12'`;
  assert.equal(said[0].notes.length, 3);
  assert.equal((await sql`select 1 from work_comment where body = 'Secreto'`).length, 0);
  const [hours] =
    await sql<any>`select user_id, user_name, minutes from work_time_entry where package_id = ${hoja.id}`;
  assert.deepEqual(hours, { user_id: null, user_name: "Rosa Paz (OpenProject)", minutes: 90 });
  assert.equal((await sql`select 1 from work_relation where from_id = ${raiz.id}`).length, 1);
  const [wait] = await sql<any>`select from_id, lag from work_dependency where to_id = ${otra.id}`;
  assert.deepEqual(wait, { from_id: hoja.id, lag: 2 });
  const failed = await sql<any>`select external_id from work_import_row
    where import_id = ${made.id} and state = 'failed'`;
  assert.deepEqual(failed, [{ external_id: "4" }]);
  for (const to of asked) {
    assert.equal(to.method, "GET");
    if (to.host !== "93.184.215.14") assert.equal(to.headers.authorization, undefined);
  }
  assert.equal((await state(made.id)).secret, null);
  const [kept] =
    await sql<any>`select row_to_json(i)::text as all from work_import i where id = ${made.id}`;
  assert.ok(!kept.all.includes(KEY));

  // Again: nothing twice.
  const again = ok(await from(id));
  await run(again.id);
  ok(await move(again.id, "start"));
  await run(again.id);
  assert.equal((await rows(id)).length, 3);
  assert.equal((await sql`select 1 from work_comment where package_id = ${hoja.id}`).length, 1);
  assert.equal((await sql`select 1 from work_time_entry where package_id = ${hoja.id}`).length, 1);
  openproject.useTransport(null);
});

test("a server that never ends, or answers nonsense, is given up, and its key goes", async () => {
  const id = await project();
  const answers = (page: (path: string) => unknown) =>
    openproject.useTransport(async (to: any) => {
      const path = to.path.replace("/op/api/v3", "");
      const body = path.startsWith("/projects/web")
        ? { _type: "Project", id: 5, name: "Web" }
        : page(path);
      return { status: 200, headers: {}, body: JSON.stringify(body) };
    });
  answers(() => ({ ...list([wp(1, "De otro", {}, { project: { href: "/x/6" } })]), total: 1e9 }));
  const endless = ok(await from(id));
  const after = await run(endless.id);
  assert.deepEqual([after.state, after.secret], ["failed", null]);
  assert.equal(
    (await sql`select 1 from work_import where id = ${endless.id} and finished_at > 0`).length,
    1,
  );

  answers((path) => list(path.startsWith("/projects/5") ? [null, 7, wp(1, "Una")] : [null]));
  const odd = ok(await from(id));
  assert.equal((await run(odd.id)).state, "draft");

  const future = { hours: "PT30H", spentOn: "2026-03-02", comment: null };
  answers((path) =>
    path.startsWith("/time_entries")
      ? list([
          { id: 1, ...future, _links: { entity: { href: "/x/1" } } },
          {
            id: 2,
            ...future,
            hours: "PT1H",
            spentOn: "2999-01-01",
            _links: { entity: { href: "/x/1" } },
          },
        ])
      : list(path.startsWith("/projects/5") ? [wp(1, "Una")] : []),
  );
  const hours = ok(await from(id));
  await run(hours.id);
  ok(await move(hours.id, "start"));
  await run(hours.id);
  assert.equal((await sql`select 1 from work_time_entry where project_id = ${id}`).length, 0);
  assert.equal(
    (
      await sql`select 1 from work_import_row where import_id = ${hours.id}
    and kind = 'time' and state = 'failed'`
    ).length,
    2,
  );
  openproject.useTransport(null);
});
