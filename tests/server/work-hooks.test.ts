import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Webhooks: who approves them, what they say, how they are signed and when they are tried again. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let rules: Functions;
let fn: Functions;
let engine: { runEvents: (on: typeof sql) => Promise<number> };
type Call = {
  address: string;
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};
let hooks: { sendHooks: (on: typeof sql, options: Record<string, unknown>) => Promise<number> };

const calls: Call[] = [];
let answers: (number | Error)[] = [];
/** The other side: it keeps what it is given and answers what it is told, or 200. */
const request = async (to: Call) => {
  calls.push(to);
  const next = answers.shift() ?? 200;
  if (next instanceof Error) throw next;
  return { status: next, headers: {}, body: "" };
};
const send = (now = Date.now()) => hooks.sendHooks(sql, { now, request });

before(async () => {
  process.env.GRAFITO_ENCRYPTION_KEY ??= "clave-de-pruebas-de-los-webhooks-123456";
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  rules = await loadFunctions("rules.functions.ts");
  fn = await loadFunctions("work-hooks.functions.ts");
  engine = (await loadFunctions("projects/rules.ts")) as never;
  hooks = (await loadFunctions("projects/work-hooks.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("root", "admin");
  await person("ana", "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
});
after(closeDatabase);
beforeEach(() => {
  calls.length = 0;
  answers = [];
});

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
const refused = (answer: Answer, says: RegExp) => {
  assert.equal(answer.ok, false);
  assert.match(answer.error ?? "", says);
};
let names = 0;
const save = (as: string, more: Record<string, unknown> = {}) =>
  fn.hookSave!({
    as,
    data: {
      name: `Aviso ${(names += 1)}`,
      // An address, so that no name is looked for.
      url: "https://93.184.215.14/hook/clave?x=1",
      allowPrivate: false,
      caPem: null,
      ...more,
    },
  });
/** A project whose rule tells the hook of each package that is made. */
async function told(hookId: string): Promise<{ id: string; code: string; ruleId: string }> {
  const code = `W${(names += 1)}`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name: code, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  const saved = ok(
    await rules.ruleSave!({
      as: "ana",
      data: {
        projectId: id,
        name: "Fuera",
        rule: {
          trigger: { on: "created" },
          where: [],
          actions: [{ do: "webhook", hookId, note: "Mirad esto" }],
        },
      },
    }),
  );
  ok(await rules.ruleSwitch!({ as: "ana", data: { id: saved.id, on: true } }));
  return { id, code, ruleId: saved.id };
}
const make = async (projectId: string, more: Record<string, unknown> = {}) => {
  ok(
    await work.packageCreate!({
      as: "ana",
      data: { projectId, typeId: "task", title: "Algo", ...more },
    }),
  );
  await engine.runEvents(sql);
};
const deliveries = async (id: string) =>
  ok(await fn.hookDeliveries!({ as: "root", data: { id } })).deliveries;
const hookOf = async (id: string) =>
  ok(await fn.hooksList!({ as: "root", data: {} })).hooks.find(
    (one: { id: string }) => one.id === id,
  );

test("only who configures the projects approves an address, and its key is not shown again", async () => {
  refused(await save("ana"), /no permite configurar/);
  refused(await fn.hooksList!({ as: "ana", data: {} }), /no permite configurar/);
  const { id, secret } = ok(await save("root"));
  assert.match(secret, /^whsec_/);
  const listed = await hookOf(id);
  assert.equal(listed.url, "https://93.184.215.14/…");
  assert.doesNotMatch(JSON.stringify(listed), /clave|whsec/);
  const [kept] = await sql<{ secret: string }>`select secret from work_hook where id = ${id}`;
  assert.doesNotMatch(kept!.secret, /whsec/);
  for (const what of ["on", "off", "remove", "secret"])
    refused(await fn.hookSet!({ as: "ana", data: { id, what } }), /no permite configurar/);
  refused(await fn.hookPing!({ as: "ana", data: { id } }), /no permite configurar/);
  refused(await fn.hookDeliveries!({ as: "ana", data: { id } }), /no permite configurar/);
});

test("nothing inside: this machine, its services and link-local never, the network only on purpose", async () => {
  for (const url of [
    "https://127.0.0.1/",
    "https://localhost/",
    "https://postgres/",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/",
  ])
    for (const allowPrivate of [false, true])
      refused(await save("root", { url, allowPrivate }), /propio servidor/);
  refused(await save("root", { url: "https://192.168.1.20/" }), /red del servidor/);
  ok(await save("root", { url: "https://192.168.1.20/", allowPrivate: true }));
  refused(await save("root", { url: "http://93.184.215.14/" }), /https/);
});

test("an address that now leads inside is not called", async () => {
  const { id } = ok(await save("root"));
  await sql`update work_hook set url = 'https://127.0.0.1/x' where id = ${id}`;
  const { id: projectId } = await told(id);
  await make(projectId);
  await send();
  assert.equal(calls.length, 0);
  assert.match((await deliveries(id))[0].problem, /propio servidor/);
});

test("it is signed as Standard Webhooks says, and is the same each time it is sent", async () => {
  const { id, secret } = ok(await save("root"));
  const { id: projectId, code } = await told(id);
  await make(projectId);
  answers = [500, 200];
  const now = Date.now();
  await send(now);
  assert.equal(await send(now + 1_000), 0, "it waits before trying again");
  await send(now + 61_000);
  assert.equal(calls.length, 2);
  const [first, second] = calls;
  assert.equal(first!.host, "93.184.215.14");
  assert.equal(first!.path, "/hook/clave?x=1");
  assert.equal(first!.headers["webhook-id"], second!.headers["webhook-id"]);
  assert.equal(first!.body, second!.body);
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const { headers, body } = second!;
  assert.equal(
    headers["webhook-signature"],
    `v1,${createHmac("sha256", key)
      .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`)
      .digest("base64")}`,
  );
  const said = JSON.parse(body);
  assert.equal(said.type, "work_package.rule");
  assert.equal(said.data.title, "Algo");
  assert.equal(said.data.ref, `${code}-0001`);
  assert.equal(said.data.note, "Mirad esto");
  assert.doesNotMatch(body, /ana/, "nobody is named");
  const [done] = await deliveries(id);
  assert.deepEqual([done.state, done.attempts, done.status], ["sent", 2, 200]);
  const [kept] = await sql<{
    body: string;
  }>`select body from work_hook_delivery where id = ${done.id}`;
  assert.equal(kept!.body, "", "once given, what it said is not kept");
});

test("of a reserved or confidential one, only its reference goes", async () => {
  const { id } = ok(await save("root"));
  const { id: projectId } = await told(id);
  await make(projectId, { title: "Despidos", reserved: true });
  await sql`update project set level = 'confidential' where id = ${projectId}`;
  await make(projectId, { title: "Compra" });
  await send();
  assert.equal(calls.length, 2);
  for (const { body } of calls) {
    assert.doesNotMatch(body, /Despidos|Compra|title|status/);
    assert.match(body, /"ref"/);
  }
});

test("given up after the last try, sent again by hand, and off after ten in a row", async () => {
  const { id } = ok(await save("root"));
  const { id: projectId } = await told(id);
  await make(projectId);
  answers = Array.from({ length: 6 }, () =>
    Object.assign(new Error("x"), { code: "ECONNREFUSED" }),
  );
  let now = Date.now();
  for (let times = 0; times < 6; times += 1) {
    await send(now);
    now += 13 * 3_600_000;
  }
  const [lost] = await deliveries(id);
  assert.deepEqual([lost.state, lost.attempts], ["failed", 6]);
  assert.match(lost.problem, /conectar/);
  ok(await fn.hookAgain!({ as: "root", data: { id: lost.id } }));
  await send();
  assert.equal((await deliveries(id))[0].state, "sent");
  refused(await fn.hookAgain!({ as: "root", data: { id: lost.id } }), /ya no se puede repetir/);

  await sql`update work_hook set failures = 9 where id = ${id}`;
  await make(projectId);
  await sql`update work_hook_delivery set attempts = 5 where hook_id = ${id} and state = 'waiting'`;
  answers = [500];
  await send();
  assert.equal((await hookOf(id)).state, "paused");
  await make(projectId);
  assert.equal(await send(), 0, "nothing goes to one that is off");
  const { rules: listed } = ok(await rules.rulesList!({ as: "ana", data: { projectId } }));
  assert.ok(listed[0].wrong > 0, "and the rule says that it could not");
});

test("an address that says it is gone is not called again", async () => {
  const { id } = ok(await save("root"));
  const { id: projectId } = await told(id);
  await make(projectId);
  answers = [410];
  await send();
  const now = await hookOf(id);
  assert.equal(now.state, "paused");
  assert.match(now.reason, /410/);
});

test("trying a rule sends nothing, and one that names no hook is not kept", async () => {
  const { id } = ok(await save("root"));
  const { id: projectId } = await told(id);
  await make(projectId);
  await send();
  calls.length = 0;
  const rule = {
    trigger: { on: "created" },
    where: [],
    actions: [{ do: "webhook", hookId: id, note: "" }],
  };
  const { trials } = ok(await rules.ruleTry!({ as: "ana", data: { projectId, name: "x", rule } }));
  assert.equal(trials.length, 1);
  assert.equal(trials[0].ok, true);
  assert.equal(await send(), 0);
  rule.actions[0]!.hookId = "otro";
  refused(
    await rules.ruleTry!({ as: "ana", data: { projectId, name: "x", rule } }),
    /ya no existe/,
  );
});

test("two servers at once give each one once", async () => {
  const { id } = ok(await save("root"));
  const { id: projectId } = await told(id);
  for (let times = 0; times < 4; times += 1) await make(projectId);
  await Promise.all([send(), send(), send()]);
  assert.equal(new Set(calls.map((call) => call.headers["webhook-id"])).size, 4);
  assert.equal(calls.length, 4);
});
