import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The REST routes of the projects (routes/api/v1/projects*, work-packages*), as a client calls them. */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
type Handler = (input: { request: Request; params: { ref: string } }) => Promise<Response>;
let projects: Functions;
let fn: Functions;
let forget: () => void;
const tokens: Record<string, string> = {};

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  fn = await loadFunctions("packages.functions.ts");
  forget = (
    (await loadFunctions("extensions.ts")) as never as { forgetExtensionChoice: () => void }
  ).forgetExtensionChoice;
  const { createToken } = (await loadFunctions("api-tokens.ts")) as never as {
    createToken: (...args: unknown[]) => Promise<{ token: string }>;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe'), ('nada', 'Sin proyectos')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await person("eva", "nada");
  for (const id of ["blas", "carla", "dani", "fede"]) await person(id, "miembro");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await setExtension(true);
  for (const id of ["root", "ana", "eva", "blas", "carla", "dani", "fede"])
    tokens[id] = (
      await createToken(sql, id, "t", { surfaces: ["rest"], readOnly: false, days: 0 })
    ).token;
  tokens.lector = (
    await createToken(sql, "blas", "solo leer", { surfaces: ["rest"], readOnly: true, days: 0 })
  ).token;
});
after(closeDatabase);

async function setExtension(on: boolean) {
  await sql`update app_plugin set enabled = ${on} where id = 'proyectos'`;
  forget();
}

const handlers = new Map<string, Record<string, Handler>>();
type Reply = { status: number; body: any; etag: string | null; headers: Headers };
/** As a client: who (their token), the method, the path with its query, the body and headers. */
async function call(
  who: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const url = new URL(path, "https://grafito.test");
  const [resource, ref, part] = url.pathname.slice("/api/v1/".length).split("/");
  const file = [resource, ref && "$ref", part].filter(Boolean).join(".");
  if (!handlers.has(file)) {
    const loaded = (await loadFunctions(`../routes/api/v1/${file}.ts`)) as never as {
      Route: { options: { server: { handlers: Record<string, Handler> } } };
    };
    handlers.set(file, loaded.Route.options.server.handlers);
  }
  const handler = handlers.get(file)![method];
  assert.ok(handler, `${method} ${file}`);
  const request = new Request(url, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const response = await handler({ request, params: { ref: decodeURIComponent(ref ?? "") } });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    etag: response.headers.get("etag"),
    headers: response.headers,
  };
}

const ok = (answer: { ok: boolean; error?: string }): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};
let codes = 0;
/** Ana runs it, Blas works in it and Carla reads. Dani, Eva and Fede never get in. */
async function project(members: [string, string][] = MEMBERS) {
  const code = `R${(codes += 1)}`;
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
  for (const [subjectId, roleId] of members)
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId },
      }),
    );
  return { id: id as string, code };
}
const MEMBERS: [string, string][] = [
  ["blas", "integrante"],
  ["carla", "lectura"],
];
const make = async (projectId: string, title: string, more: Record<string, unknown> = {}) =>
  ok(
    await fn.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }),
  ) as {
    id: string;
    ref: string;
  };
const titles = (reply: Reply) => reply.body.packages.map((one: any) => one.title);

test("each route answers each person as far as they reach", async () => {
  const { id, code } = await project();
  const first = await make(id, "Primera");
  const second = await make(id, "Segunda");
  for (const who of ["ana", "blas", "carla"]) {
    // Of one project, in the order of its board.
    assert.deepEqual(titles(await call(who, "GET", `/api/v1/work-packages?project=${code}`)), [
      "Primera",
      "Segunda",
    ]);
    assert.equal((await call(who, "GET", `/api/v1/projects/${code}`)).status, 200);
    assert.equal((await call(who, "GET", `/api/v1/work-packages/${first.ref}`)).status, 200);
  }
  // Somebody outside: nothing, and the same 404 as what does not exist.
  assert.deepEqual(titles(await call("dani", "GET", `/api/v1/work-packages?project=${id}`)), []);
  const none = await call("dani", "GET", "/api/v1/work-packages/NADA-0001");
  for (const path of [
    `/api/v1/projects/${code}`,
    `/api/v1/projects/${id}/members`,
    `/api/v1/work-packages/${first.ref}`,
    `/api/v1/work-packages/${first.id}/history`,
  ]) {
    const got = await call("dani", "GET", path);
    assert.equal(got.status, 404, path);
  }
  assert.deepEqual(
    (await call("dani", "GET", `/api/v1/work-packages/${first.id}`)).body,
    none.body,
  );
  assert.equal(
    (await call("dani", "PATCH", `/api/v1/work-packages/${first.ref}`, { title: "x", version: 1 }))
      .status,
    404,
  );

  // Who reads cannot change it.
  const writes: [string, string, unknown][] = [
    ["PATCH", `/api/v1/work-packages/${first.ref}`, { title: "x", version: 1 }],
    ["POST", `/api/v1/work-packages/${first.ref}/comments`, { body: "hola" }],
    [
      "POST",
      `/api/v1/work-packages/${first.ref}/relations`,
      { kind: "relates", other: second.ref },
    ],
    ["POST", "/api/v1/work-packages", { projectId: id, typeId: "task", title: "x" }],
  ];
  for (const [method, path, body] of writes)
    assert.equal((await call("carla", method, path, body)).status, 403, `${method} ${path}`);

  // A read-only token reads and nothing else, whoever it belongs to.
  assert.equal((await call("lector", "GET", `/api/v1/work-packages/${first.ref}`)).status, 200);
  for (const [method, path, body] of writes) {
    const got = await call("lector", method, path, body);
    assert.deepEqual([got.status, got.body.error], [403, "Este token es de solo lectura."]);
  }
  assert.equal(
    (await call("lector", "DELETE", `/api/v1/work-packages/${first.ref}/relations?id=x`)).status,
    403,
  );

  // Who works in it.
  const changed = await call("blas", "PATCH", `/api/v1/work-packages/${first.ref}`, {
    title: "Cambiada",
    version: 1,
  });
  assert.deepEqual(
    [changed.status, changed.etag, changed.body.package.title],
    [200, '"2"', "Cambiada"],
  );
  assert.equal(
    (await call("blas", "POST", `/api/v1/work-packages/${first.ref}/comments`, { body: "Hecho" }))
      .status,
    201,
  );
  assert.equal(
    (
      await call("blas", "POST", `/api/v1/work-packages/${first.ref}/relations`, {
        kind: "relates",
        other: second.ref,
      })
    ).status,
    201,
  );
  const read = await call("blas", "GET", `/api/v1/work-packages/${first.ref}`);
  assert.equal(read.body.package.comments[0].body, "Hecho");
  const [relation] = read.body.package.relations;
  assert.equal(relation.other.id, second.id);
  assert.equal(
    (await call("blas", "DELETE", `/api/v1/work-packages/${first.ref}/relations?id=${relation.id}`))
      .status,
    204,
  );
  const step = read.body.package.steps.find((one: any) => one.to.id === "status-doing");
  const moved = await call(
    "blas",
    "POST",
    `/api/v1/work-packages/${first.ref}/transitions`,
    { transition: step.id },
    { "if-match": read.etag! },
  );
  assert.deepEqual([moved.status, moved.body.package.status.id], [200, "status-doing"]);
  const history = await call("carla", "GET", `/api/v1/work-packages/${first.ref}/history`);
  assert.ok(history.body.changes.length >= 3);
  const members = await call("carla", "GET", `/api/v1/projects/${code}/members`);
  assert.deepEqual(members.body.people.map((one: any) => one.id).sort(), ["ana", "blas", "carla"]);

  // Without projects.use, or with the extension off, nobody gets in.
  assert.equal((await call("eva", "GET", "/api/v1/projects")).status, 403);
  await setExtension(false);
  try {
    for (const path of [
      "/api/v1/projects",
      `/api/v1/projects/${code}`,
      "/api/v1/work-packages",
      `/api/v1/work-packages/${first.ref}`,
    ]) {
      const got = await call("ana", "GET", path);
      assert.deepEqual([got.status, got.body.code], [403, "forbidden"], path);
    }
    assert.equal(
      (await call("ana", "POST", `/api/v1/work-packages/${first.ref}/comments`, { body: "x" }))
        .status,
      403,
    );
  } finally {
    await setExtension(true);
  }
});

test("what is wrong answers 400, 404, 409 or 428, and says where", async () => {
  const { id, code } = await project();
  const item = await make(id, "Una");
  const unknown = await call("blas", "GET", `/api/v1/work-packages?project=${code}&nada=1`);
  assert.deepEqual([unknown.status, unknown.body.fields[0].field], [400, "nada"]);
  for (const query of [
    "sort=w.id",
    "closed=quizá",
    "limit=500",
    "limit=0",
    "today=2026-02-31",
    "late=sí",
  ])
    assert.equal((await call("blas", "GET", `/api/v1/work-packages?${query}`)).status, 400, query);
  for (const field of ["status", "statusId", "number", "projectId", "authorId"]) {
    const got = await call("blas", "PATCH", `/api/v1/work-packages/${item.ref}`, {
      [field]: "x",
      version: 1,
    });
    assert.equal(got.status, 400, field);
    assert.ok(
      got.body.fields.some((one: any) => one.field === field),
      field,
    );
  }
  assert.equal(
    (await call("blas", "PATCH", `/api/v1/work-packages/${item.ref}`, "{no")).status,
    400,
  );
  const bare = await call("blas", "PATCH", `/api/v1/work-packages/${item.ref}`, {
    title: "Sin versión",
  });
  assert.deepEqual([bare.status, bare.body.code], [428, "version"]);
  const differ = await call(
    "blas",
    "PATCH",
    `/api/v1/work-packages/${item.ref}`,
    { title: "x", version: 2 },
    { "if-match": '"1"' },
  );
  assert.equal(differ.status, 400);
  const matched = await call(
    "blas",
    "PATCH",
    `/api/v1/work-packages/${item.ref}`,
    { title: "Primera" },
    { "if-match": 'W/"1"' },
  );
  assert.deepEqual([matched.status, matched.etag], [200, '"2"']);
  const late = await call("ana", "PATCH", `/api/v1/work-packages/${item.ref}`, {
    title: "Tarde",
    version: 1,
  });
  assert.equal(late.status, 409);
  assert.equal(late.body.code, "conflict");
  assert.ok(Array.isArray(late.body.fields));

  // Not there and out of reach say the same, also for what hangs from a package.
  const elsewhere = await make((await project([])).id, "Ajena");
  const missing = await call("blas", "GET", "/api/v1/work-packages/ZZ-0001");
  assert.equal(missing.status, 404);
  assert.deepEqual(
    (await call("blas", "GET", `/api/v1/work-packages/${elsewhere.ref}`)).body,
    missing.body,
  );
  const related = await call("blas", "POST", `/api/v1/work-packages/${item.ref}/relations`, {
    kind: "relates",
    other: elsewhere.ref,
  });
  assert.deepEqual([related.status, related.body], [404, missing.body]);
  assert.equal(
    (
      await call("blas", "POST", `/api/v1/work-packages/${item.ref}/relations`, {
        kind: "relates",
        other: "ZZ-0001",
      })
    ).status,
    404,
  );
  assert.equal(
    (await call("blas", "DELETE", `/api/v1/work-packages/${item.ref}/relations?id=nada`)).status,
    404,
  );
  assert.equal(
    (await call("blas", "DELETE", `/api/v1/work-packages/${item.ref}/documents?id=nada`)).status,
    404,
  );
  assert.equal(
    (
      await call("blas", "POST", `/api/v1/work-packages/${item.ref}/documents`, {
        kind: "document",
        id: "nada",
      })
    ).status,
    404,
  );
  assert.equal(
    (await call("blas", "POST", `/api/v1/work-packages/${elsewhere.ref}/comments`, { body: "x" }))
      .status,
    404,
  );
  assert.equal((await call("blas", "GET", "/api/v1/projects/NADA")).status, 404);
});

test("an id sent again gives the same package, also two at once", async () => {
  const { id, code } = await project();
  const own = randomUUID();
  const body = { id: own, projectId: code, typeId: "task", title: "Una vez", assigneeId: "blas" };
  const first = await call("ana", "POST", "/api/v1/work-packages", body);
  assert.deepEqual([first.status, first.body.package.id, first.etag], [201, own, '"1"']);
  const again = await call("ana", "POST", "/api/v1/work-packages", { ...body, title: "Otra vez" });
  assert.deepEqual(
    [again.status, again.body.package.ref, again.body.package.title],
    [200, first.body.package.ref, "Una vez"],
  );
  const told = await sql<{ n: number }>`
    select count(*)::int as n from notice where user_id = 'blas' and kind = 'work-assigned'
      and title like ${`${first.body.package.ref}%`}`;
  assert.equal(told[0]!.n, 1);
  const made = await sql<{
    n: number;
  }>`select count(*)::int as n from work_change where package_id = ${own} and kind = 'created'`;
  assert.equal(made[0]!.n, 1);
  // No number was spent on it.
  const next = await call("ana", "POST", "/api/v1/work-packages", {
    projectId: id,
    typeId: "task",
    title: "Siguiente",
  });
  assert.equal(next.body.package.ref, `${code}-0002`);

  const twin = randomUUID();
  const both = await Promise.all(
    [1, 2].map(() => call("ana", "POST", "/api/v1/work-packages", { ...body, id: twin })),
  );
  assert.deepEqual(both.map((one) => one.status).sort(), [200, 201]);
  assert.equal(both[0]!.body.package.ref, both[1]!.body.package.ref);
  const rows = await sql<{
    n: number;
  }>`select count(*)::int as n from work_package where id = ${twin}`;
  assert.equal(rows[0]!.n, 1);

  // Another person, or another project: refused, without saying whose it is.
  const theirs = await call("blas", "POST", "/api/v1/work-packages", { ...body, title: "Mía" });
  assert.deepEqual([theirs.status, theirs.body.code], [409, "conflict"]);
  assert.ok(
    !JSON.stringify(theirs.body).includes("ana") && !JSON.stringify(theirs.body).includes(code),
  );
  const moved = await call("ana", "POST", "/api/v1/work-packages", {
    ...body,
    projectId: (await project()).id,
  });
  assert.equal(moved.status, 409);
  assert.equal(
    (await call("ana", "POST", "/api/v1/work-packages", { ...body, id: "123" })).status,
    400,
  );
});

test("pages follow each other without missing nor repeating any", async () => {
  const { id, code } = await project();
  for (let n = 0; n < 23; n += 1)
    await make(id, `Tarea ${n % 4}`, n % 3 ? {} : { assigneeId: "blas" });
  for (const sort of ["", "&sort=title,-ref", "&sort=-updatedAt"]) {
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const after: string = next ? `&after=${encodeURIComponent(next)}` : "";
      const page = await call(
        "carla",
        "GET",
        `/api/v1/work-packages?project=${code}&limit=5${sort}${after}`,
      );
      assert.equal(page.status, 200);
      assert.ok(page.body.packages.length <= 5);
      assert.ok(page.body.packages.every((one: any) => !("description" in one)));
      seen.push(...page.body.packages.map((one: any) => one.id));
      next = page.body.next;
    } while (next);
    assert.equal(new Set(seen).size, 23, sort);
    assert.equal(seen.length, 23, sort);
  }
  const mine = await call(
    "blas",
    "GET",
    `/api/v1/work-packages?project=${id}&assignee=me&limit=200`,
  );
  assert.equal(mine.body.packages.length, 8);
  const nobody = await call(
    "blas",
    "GET",
    `/api/v1/work-packages?project=${id}&assignee=none,blas`,
  );
  assert.equal(nobody.body.packages.length, 23);
  const wrong = await call("blas", "GET", `/api/v1/work-packages?project=${id}&after=bm8`);
  assert.equal(wrong.status, 400);
});

test("a reserved package does not exist for who is not in it", async () => {
  const { id, code } = await project();
  const open = await make(id, "Abierto");
  const hidden = await make(id, "Reservado", { reserved: true });
  assert.deepEqual(titles(await call("blas", "GET", `/api/v1/work-packages?project=${code}`)), [
    "Abierto",
  ]);
  assert.deepEqual(titles(await call("ana", "GET", `/api/v1/work-packages?project=${code}`)), [
    "Abierto",
    "Reservado",
  ]);
  const missing = (await call("blas", "GET", "/api/v1/work-packages/ZZ-0001")).body;
  for (const path of [
    `/api/v1/work-packages/${hidden.ref}`,
    `/api/v1/work-packages/${hidden.id}/history`,
  ]) {
    const got = await call("blas", "GET", path);
    assert.deepEqual([got.status, got.body], [404, missing], path);
  }
  const related = await call("blas", "POST", `/api/v1/work-packages/${open.ref}/relations`, {
    kind: "relates",
    other: hidden.ref,
  });
  assert.equal(related.status, 404);
  const query = await call("blas", "GET", `/api/v1/work-packages?project=${code}&q=${hidden.ref}`);
  assert.deepEqual(titles(query), []);
});

test("projects: list, read, make and change them by REST", async () => {
  const made = await call("ana", "POST", "/api/v1/projects", {
    name: "Por REST",
    code: "rst",
    orgId: "o1",
  });
  assert.deepEqual([made.status, made.body.project.code, made.etag], [201, "RST", '"1"']);
  const listed = await call("ana", "GET", "/api/v1/projects?q=rest");
  assert.deepEqual(
    listed.body.projects.map((one: any) => one.code),
    ["RST"],
  );
  assert.equal(
    (await call("blas", "POST", "/api/v1/projects", { name: "x", code: "X1", orgId: "o1" })).status,
    403,
  );
  assert.equal(
    (
      await call("ana", "POST", "/api/v1/projects", {
        name: "x",
        code: "X1",
        orgId: "o1",
        owner: "y",
      })
    ).status,
    400,
  );
  assert.equal(
    (await call("ana", "PATCH", "/api/v1/projects/RST", { name: "Sin versión" })).status,
    428,
  );
  const changed = await call("ana", "PATCH", "/api/v1/projects/RST", {
    name: "Por REST 2",
    version: 1,
  });
  assert.deepEqual(
    [changed.status, changed.body.project.name, changed.etag],
    [200, "Por REST 2", '"2"'],
  );
  assert.equal(
    (await call("ana", "PATCH", "/api/v1/projects/RST", { name: "Tarde", version: 1 })).status,
    409,
  );
  assert.equal(
    (await call("dani", "PATCH", "/api/v1/projects/RST", { name: "x", version: 2 })).status,
    404,
  );
  assert.equal("passing" in changed.body.project, false);
});

test("an administrator who reads a project nobody gave them leaves it written", async () => {
  const { id, code } = await project();
  const item = await make(id, "Vista");
  await sql`delete from audit_event`;
  assert.equal((await call("root", "GET", `/api/v1/projects/${code}`)).status, 200);
  assert.equal((await call("root", "GET", `/api/v1/work-packages/${item.ref}`)).status, 200);
  let rows: { target: string }[] = [];
  for (let tries = 0; tries < 50 && !rows.length; tries += 1) {
    await new Promise((done) => setTimeout(done, 20));
    rows = await sql<{ target: string }>`
      select target from audit_event where actor_id = 'root' and detail = 'Entra como administrador del sistema'`;
  }
  assert.deepEqual(
    rows.map((one) => one.target),
    [id],
  );
});

test("more than the limit in a minute waits", async () => {
  const { PER_MINUTE } = (await loadFunctions("projects/rest.ts")) as never as {
    PER_MINUTE: number;
  };
  for (let n = 0; n < PER_MINUTE; n += 1)
    assert.equal((await call("fede", "GET", "/api/v1/projects")).status, 200);
  const over = await call("fede", "GET", "/api/v1/projects");
  assert.deepEqual(
    [over.status, over.body.code, over.headers.get("retry-after")],
    [429, "limit", "60"],
  );
  assert.equal((await call("dani", "GET", "/api/v1/projects")).status, 200);
});
