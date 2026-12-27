import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** GitHub and GitLab: who may send, what is linked, what is told to the rules and what never is. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let rules: Functions;
let setup: Functions;
let fn: Functions;
let engine: { runEvents: (on: typeof sql) => Promise<number> };
type Hook = { id: string; projectId: string; provider: string; secret: string; signing: string };
let door: {
  openHook: (on: typeof sql, id: string) => Promise<Hook | null>;
  isGenuine: (hook: Hook, headers: Headers, body: string, now?: number) => boolean;
  takeDelivery: (on: typeof sql, hook: Hook, event: string, body: string) => Promise<string[]>;
};

before(async () => {
  process.env.GRAFITO_ENCRYPTION_KEY ??= "clave-de-pruebas-de-los-repositorios-1234";
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  rules = await loadFunctions("rules.functions.ts");
  setup = await loadFunctions("work-setup.functions.ts");
  fn = await loadFunctions("code.functions.ts");
  engine = (await loadFunctions("projects/rules.ts")) as never;
  door = (await loadFunctions("projects/code-hook.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  for (const who of ["ana", "blas", "eva"]) await person(who, "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  for (const who of ["ana", "blas", "eva"])
    await sql`insert into app_org_member (org_id, user_id) values ('o1', ${who})`;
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
};
let count = 0;
type Place = { id: string; code: string; hook: Hook; repo: string };
async function place(provider = "github", repo = "casa/taller"): Promise<Place> {
  const code = `C${(count += 1)}X`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name: code, code, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  await sql`insert into project_member (id, project_id, role_id, user_id, added_at)
    values (${`b-${id}`}, ${id}, 'integrante', 'blas', 0)`;
  const made = ok(
    await fn.repoLink!({
      as: "ana",
      data: { projectId: id, provider, url: `https://${provider}.com/${repo}` },
    }),
  );
  return { id, code, hook: (await door.openHook(sql, made.id))!, repo: made.id };
}
const make = async (projectId: string, title: string, more: object = {}): Promise<string> =>
  ok(await work.packageCreate!({ as: "ana", data: { projectId, typeId: "task", title, ...more } }))
    .id;
const codeOf = async (packageId: string, as = "blas") =>
  ok(await fn.packageCode!({ as, data: { packageId } })).code;

const repository = { id: 7, full_name: "casa/taller", html_url: "https://github.com/casa/taller" };
let clock = Date.UTC(2026, 0, 1);
/** Each one a minute after the one before, unless it says when. */
const github = (at: Place, event: string, body: Record<string, any>) =>
  door.takeDelivery(sql, at.hook, event, JSON.stringify({ repository, ...body }));
const pull = (action: string, title: string, more: object = {}, at = (clock += 60_000)) => ({
  action,
  pull_request: {
    number: 5,
    title,
    state: "open",
    html_url: "https://github.com/casa/taller/pull/5",
    head: { ref: "rama" },
    updated_at: new Date(at).toISOString(),
    ...more,
  },
});
const sha = (letter: string) => letter.repeat(40);
const push = (commits: { id: string; message: string; url?: string }[], branch = "main") => ({
  ref: `refs/heads/${branch}`,
  commits: commits.map((one) => ({ timestamp: "2026-01-01T00:00:00Z", ...one })),
});

test("only who manages the project links, sees or changes one; its secret is given once", async () => {
  const at = await place();
  const data = { projectId: at.id };
  refused(
    await fn.repoLink!({
      as: "blas",
      data: { ...data, provider: "github", url: "https://github.com/casa/otro" },
    }),
    /no lo permite/,
  );
  refused(await fn.reposList!({ as: "blas", data }), /no lo permite/);
  refused(await fn.reposList!({ as: "eva", data }), /no existe/);
  for (const what of ["on", "off", "remove", "secret"])
    refused(
      await fn.repoChange!({ as: "blas", data: { id: at.repo, change: { what } } }),
      /no lo permite/,
    );
  const listed = ok(await fn.reposList!({ as: "ana", data }));
  assert.doesNotMatch(JSON.stringify(listed), new RegExp(at.hook.secret));
  const [kept] = await sql<{ secret: string }>`select secret from work_repo where id = ${at.repo}`;
  assert.notEqual(kept!.secret, at.hook.secret);
  refused(
    await fn.repoLink!({
      as: "ana",
      data: { ...data, provider: "github", url: "https://github.com/Casa/Taller.git" },
    }),
    /ya está enlazado/,
  );
  ok(await fn.repoChange!({ as: "ana", data: { id: at.repo, change: { what: "off" } } }));
  assert.equal(await door.openHook(sql, at.repo), null);
});

test("GitHub signs the body; a changed one, or one without a signature, is not taken", async () => {
  const { hook } = await place();
  const signed = (body: string, key = hook.secret) =>
    new Headers({
      "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
    });
  assert.ok(door.isGenuine(hook, signed("hola"), "hola"));
  assert.ok(!door.isGenuine(hook, signed("hola"), "hola "));
  assert.ok(!door.isGenuine(hook, signed("hola", "otra"), "hola"));
  assert.ok(!door.isGenuine(hook, new Headers(), "hola"));
  assert.ok(!door.isGenuine(hook, new Headers({ "x-gitlab-token": hook.secret }), "hola"));
});

test("GitLab: with a signing token the plain one is not enough, nor an old signature", async () => {
  const at = await place("gitlab");
  const plain = new Headers({ "x-gitlab-token": at.hook.secret });
  assert.ok(door.isGenuine(at.hook, plain, "hola"));
  const change = (token: string) =>
    fn.repoChange!({
      as: "ana",
      data: { id: at.repo, change: { what: "signing", token } },
    });
  refused(await change("cualquiera"), /whsec_/);
  const key = Buffer.from("una clave de treinta y dos bytes");
  ok(await change(`whsec_${key.toString("base64")}`));
  const hook = (await door.openHook(sql, at.repo))!;
  assert.ok(!door.isGenuine(hook, plain, "hola"));
  const now = Date.now();
  const signed = (seconds: number, body = "hola") => {
    const mac = createHmac("sha256", key).update(`id1.${seconds}.${body}`).digest("base64");
    return new Headers({
      "webhook-id": "id1",
      "webhook-timestamp": String(seconds),
      "webhook-signature": `v1,otra v1,${mac}`,
    });
  };
  const seconds = Math.floor(now / 1000);
  assert.ok(door.isGenuine(hook, signed(seconds), "hola", now));
  assert.ok(!door.isGenuine(hook, signed(seconds), "adiós", now));
  assert.ok(!door.isGenuine(hook, signed(seconds - 600), "hola", now));
});

test("a commit is linked to the packages it names, and only of this project", async () => {
  const at = await place();
  const other = await place("github", "casa/otra");
  const mine = await make(at.id, "Buscar");
  const theirs = await make(other.id, "Ajeno");
  const told = await github(
    at,
    "push",
    push([
      {
        id: sha("a"),
        message: `${at.code}-0001 y ${other.code}-0001, sha-256\n\ndetalle`,
        url: "https://github.com/casa/taller/commit/a",
      },
      { id: sha("b"), message: `${at.code}-1`, url: "https://malo.test/x" },
    ]),
  );
  assert.deepEqual(told, [mine]);
  const code = await codeOf(mine);
  assert.equal(code.length, 2);
  assert.ok(code.some((one: any) => one.url === "https://github.com/casa/taller/commit/a"));
  assert.ok(
    code.some((one: any) => one.key === sha("b") && one.url === ""),
    "no way out",
  );
  assert.deepEqual(await codeOf(theirs, "ana"), []);
  refused(await fn.packageCode!({ as: "eva", data: { packageId: mine } }), /no existe/);
});

test("who may not see a reserved package does not see its code", async () => {
  const at = await place();
  const hidden = await make(at.id, "Reservado", { reserved: true });
  await github(at, "push", push([{ id: sha("a"), message: `${at.code}-1` }]));
  refused(await fn.packageCode!({ as: "blas", data: { packageId: hidden } }), /no existe/);
  assert.equal((await codeOf(hidden, "ana")).length, 1);
});

test("the same delivery twice, or one that comes late, changes nothing", async () => {
  const at = await place();
  const id = await make(at.id, "Uno");
  const opened = pull("opened", `${at.code}-1`);
  assert.equal((await github(at, "pull_request", opened)).length, 1);
  assert.equal((await github(at, "pull_request", opened)).length, 0);
  const merged = pull("closed", `${at.code}-1`, { state: "closed", merged: true });
  await github(at, "pull_request", merged);
  await github(at, "pull_request", pull("reopened", `${at.code}-1`, {}, clock - 90_000));
  assert.equal((await codeOf(id))[0].state, "merged");
  await github(at, "pull_request", pull("edited", `${at.code}-1 mejor`));
  const [now] = await codeOf(id);
  assert.deepEqual([now.state, now.title], ["merged", `${at.code}-1 mejor`]);
  const { changes } = ok(await work.packageChanges!({ as: "blas", data: { id } }));
  assert.equal(changes.filter((one: any) => one.kind === "code").length, 2);
});

test("what comes from another repository is not taken, whatever name it has", async () => {
  const at = await place();
  const id = await make(at.id, "Uno");
  const body = push([{ id: sha("a"), message: `${at.code}-1` }]);
  await github(at, "push", { ...body, repository: { id: 8, full_name: "otra/cosa" } });
  assert.deepEqual(await codeOf(id), []);
  await github(at, "push", body);
  assert.equal((await codeOf(id)).length, 1);
  // Renamed, it is still the same; somebody else with the old name is not.
  await github(at, "push", {
    ...push([{ id: sha("b"), message: `${at.code}-1` }]),
    repository: { id: 7, full_name: "casa/nuevo" },
  });
  await github(at, "push", {
    ...push([{ id: sha("c"), message: `${at.code}-1` }]),
    repository: { id: 99, full_name: "casa/nuevo" },
  });
  assert.equal((await codeOf(id)).length, 2);
  const [repo] = ok(await fn.reposList!({ as: "ana", data: { projectId: at.id } })).repos;
  assert.match(repo.problem, /otro repositorio/);
  assert.match(repo.url, /casa\/nuevo$/);
});

const addRule = async (projectId: string, what: string[], actions: object[]) => {
  const { id } = ok(
    await rules.ruleSave!({
      as: "ana",
      data: {
        projectId,
        name: `Regla ${(count += 1)}`,
        rule: { trigger: { on: "code", what }, where: [], actions },
      },
    }),
  );
  ok(await rules.ruleSwitch!({ as: "ana", data: { id, on: true } }));
};

test("a rule waits for the code: once for each change, and a repeated failure is one", async () => {
  const at = await place();
  const id = await make(at.id, "Uno");
  await addRule(
    at.id,
    ["failed"],
    [{ do: "create", typeId: "task", title: "Falla", inside: true }],
  );
  await addRule(at.id, ["opened"], [{ do: "label", label: "en revisión" }]);
  await github(at, "push", push([{ id: sha("a"), message: `${at.code}-1` }]));
  const run = (conclusion: string) => ({
    action: "completed",
    workflow_run: {
      id: (count += 1),
      workflow_id: 3,
      name: "CI",
      head_branch: "main",
      head_sha: sha("a"),
      conclusion,
      updated_at: new Date((clock += 60_000)).toISOString(),
    },
  });
  await github(at, "workflow_run", run("failure"));
  await github(at, "workflow_run", run("failure"));
  await github(at, "pull_request", pull("opened", `${at.code}-1`));
  await engine.runEvents(sql);
  const children = await sql`select 1 from work_package where parent_id = ${id}`;
  assert.equal(children.length, 1);
  const [row] = await sql<{ labels: string[] }>`select labels from work_package where id = ${id}`;
  assert.deepEqual(row!.labels, ["en revisión"]);
  await github(at, "workflow_run", run("success"));
  await github(at, "workflow_run", run("failure"));
  await engine.runEvents(sql);
  assert.equal((await sql`select 1 from work_package where parent_id = ${id}`).length, 2);
});

test("a state is not changed when the flow does not let rules do it", async () => {
  const at = await place();
  const id = await make(at.id, "Uno");
  const [before] = await sql<{
    status_id: string;
  }>`select status_id from work_package where id = ${id}`;
  const { states } = ok(await rules.rulesList!({ as: "ana", data: { projectId: at.id } }));
  const to = states.find((one: { id: string }) => one.id !== before!.status_id).id;
  await addRule(at.id, ["merged"], [{ do: "move", to }]);
  await github(
    at,
    "pull_request",
    pull("closed", `${at.code}-1`, { state: "closed", merged: true }),
  );
  await engine.runEvents(sql);
  const [now] = await sql<{
    status_id: string;
  }>`select status_id from work_package where id = ${id}`;
  assert.equal(now!.status_id, before!.status_id);
  const { rules: listed } = ok(await rules.rulesList!({ as: "ana", data: { projectId: at.id } }));
  assert.equal(listed[0].wrong, 1);
});

test("a release gives its version as released if it was asked, and who asked still may", async () => {
  const at = await place();
  const release = (tag: string) => ({
    action: "published",
    release: { tag_name: tag, name: tag, published_at: new Date((clock += 60_000)).toISOString() },
  });
  const version = async (name: string): Promise<string> =>
    ok(
      await setup.versionSave!({
        as: "ana",
        data: { projectId: at.id, name, state: "open", dueDate: null },
      }),
    ).id;
  const one = await version("1.0.0");
  const two = await version("2.0.0");
  const stateOf = async (id: string) =>
    (await sql<{ state: string }>`select state from project_version where id = ${id}`)[0]!.state;
  const id = await make(at.id, "Uno", { targetVersionId: one });
  await github(at, "release", release("v1.0.0"));
  assert.equal(await stateOf(one), "open");
  assert.equal((await codeOf(id))[0].kind, "release", "it goes with those of its version");
  ok(
    await fn.repoChange!({
      as: "ana",
      data: { id: at.repo, change: { what: "releases", on: true } },
    }),
  );
  await github(at, "release", release("v1.0.0"));
  assert.equal(await stateOf(one), "released");
  await sql`update project_member set role_id = 'integrante' where project_id = ${at.id} and user_id = 'ana'`;
  await github(at, "release", release("v2.0.0"));
  assert.equal(await stateOf(two), "open");
  const [repo] = await sql<{
    problem: string;
  }>`select problem from work_repo where id = ${at.repo}`;
  assert.match(repo!.problem, /ya no dirige/);
});

test("a deployment goes with the packages of its commit", async () => {
  const at = await place("gitlab");
  const id = await make(at.id, "Uno");
  const project = {
    id: 9,
    path_with_namespace: "casa/taller",
    web_url: "https://gitlab.com/casa/taller",
  };
  const send = (body: object) =>
    door.takeDelivery(sql, at.hook, "", JSON.stringify({ project, ...body }));
  await send({
    object_kind: "push",
    ref: "refs/heads/main",
    after: sha("a"),
    commits: [{ id: sha("a"), message: `${at.code}-1`, timestamp: "2026-01-01T00:00:00Z" }],
  });
  await send({
    object_kind: "deployment",
    status: "success",
    deployment_id: 3,
    environment: "producción",
    short_sha: "aaaaaaaa",
    ref: "main",
    status_changed_at: "2026-01-02 10:00:00 +0200",
  });
  assert.deepEqual(
    (await codeOf(id)).map((one: any) => [one.kind, one.title]),
    [
      ["deploy", "producción"],
      ["commit", `${at.code}-1`],
    ],
  );
});
