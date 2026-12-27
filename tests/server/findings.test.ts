import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What the scanners find: one of each, its package reserved, and nothing closed by itself. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let code: Functions;
let fn: Functions;
type Source = { id: string; projectId: string };
type Taken = { fresh: number; gone: number; back: number; made: number; packages: string[] };
let door: {
  openSource: (on: typeof sql, id: string, token: string) => Promise<Source | null>;
  takeReport: (on: typeof sql, source: Source, report: object) => Promise<Taken>;
  sweepFindings: (on: typeof sql, now?: number) => Promise<void>;
};
let hooks: {
  openHook: (on: typeof sql, id: string) => Promise<object | null>;
  takeDelivery: (on: typeof sql, hook: object, event: string, body: string) => Promise<string[]>;
};

before(async () => {
  process.env.GRAFITO_ENCRYPTION_KEY ??= "clave-de-pruebas-de-los-hallazgos-1234";
  projects = await loadFunctions("projects.functions.ts");
  code = await loadFunctions("code.functions.ts");
  fn = await loadFunctions("findings.functions.ts");
  door = (await loadFunctions("projects/findings.ts")) as never;
  hooks = (await loadFunctions("projects/code-hook.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  for (const who of ["ana", "blas", "eva"]) {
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
async function place(more: object = {}) {
  const name = `H${(count += 1)}X`;
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: { name, code: name, kind: "project", orgId: "o1", parentId: null, templateId: null },
    }),
  );
  await sql`insert into project_member (id, project_id, role_id, user_id, added_at)
    values (${`b-${id}`}, ${id}, 'integrante', 'blas', 0)`;
  const input = {
    projectId: id,
    name: "Grype",
    repoId: null,
    typeId: "bug",
    least: "high",
    ...more,
  };
  const made = ok(await fn.sourceSave!({ as: "ana", data: input }));
  return { id, input, source: made.id as string, token: made.token as string };
}
type Place = Awaited<ReturnType<typeof place>>;
const one = (key: string, severity = "high", more: object = {}) => ({
  key,
  title: `CVE-${key} · lib`,
  severity,
  url: "",
  detail: { id: `CVE-${key}`, text: "Se puede romper." },
  ...more,
});
const send = async (at: Place, findings: object[], more: object = {}) =>
  door.takeReport(sql, (await door.openSource(sql, at.source, at.token))!, {
    tool: "Grype",
    target: "app",
    whole: true,
    findings,
    ...more,
  });
const list = async (at: Place) =>
  ok(await fn.findingsList!({ as: "ana", data: { projectId: at.id } }));
const kinds = async (packageId: string) =>
  (
    await sql<{ kind: string }>`
    select kind from work_change where package_id = ${packageId} order by id
  `
  ).map((row) => row.kind);

test("only who manages the project sees or changes them, and a token serves for its source", async () => {
  const at = await place();
  const other = await place();
  await send(at, [one("1")]);
  const [found] = (await list(at)).findings;
  for (const [who, says] of [
    ["blas", /no lo permite/],
    ["eva", /no existe/],
  ] as const) {
    refused(await fn.findingsList!({ as: who, data: { projectId: at.id } }), says);
    refused(await fn.sourceSave!({ as: who, data: at.input }), says);
    refused(await fn.sourceSave!({ as: who, data: { ...at.input, id: at.source } }), says);
    refused(await fn.findingMake!({ as: who, data: { id: found.id } }), says);
    for (const what of ["on", "off", "remove", "token"])
      refused(await fn.sourceChange!({ as: who, data: { id: at.source, what } }), says);
  }
  assert.equal(await door.openSource(sql, at.source, other.token), null);
  assert.equal(await door.openSource(sql, "nada", at.token), null);
  assert.doesNotMatch(JSON.stringify(await list(at)), new RegExp(at.token));
  const [kept] = await sql<{ token_hash: string }>`
    select token_hash from work_finding_source where id = ${at.source}`;
  assert.notEqual(kept!.token_hash, at.token);
  const { token } = ok(
    await fn.sourceChange!({ as: "ana", data: { id: at.source, what: "token" } }),
  );
  assert.equal(await door.openSource(sql, at.source, at.token), null);
  assert.ok(await door.openSource(sql, at.source, token));
  ok(await fn.sourceChange!({ as: "ana", data: { id: at.source, what: "off" } }));
  assert.equal(await door.openSource(sql, at.source, token), null);
  // Nobody saves one project's source from another.
  refused(
    await fn.sourceSave!({ as: "ana", data: { ...other.input, id: at.source } }),
    /ya no existe/,
  );
});

test("what is grave makes one reserved package, however many times it comes", async () => {
  const at = await place();
  const first = await send(at, [one("1"), one("2", "low")]);
  assert.deepEqual([first.fresh, first.made], [2, 1]);
  const again = await send(at, [one("1"), one("2", "low")]);
  assert.deepEqual([again.fresh, again.made, again.gone], [0, 0, 0]);
  const [pkg] = await sql<{ id: string; reserved: boolean; title: string; severity_id: string }>`
    select id, reserved, title, severity_id from work_package where project_id = ${at.id}`;
  assert.deepEqual(
    { ...pkg, id: null },
    { id: null, reserved: true, title: "CVE-1 · lib (app)", severity_id: "severity-high" },
  );
  // Blas works in the project, and is not one of its people.
  refused(
    await fn.packageFindings!({ as: "blas", data: { packageId: pkg!.id } }),
    /no puedes verlo/,
  );
  const seen = ok(await fn.packageFindings!({ as: "ana", data: { packageId: pkg!.id } }));
  assert.equal(seen.findings.length, 1);
});

test("that it is not seen is said, and closes nothing; if it comes back, too", async () => {
  const at = await place();
  const { packages } = await send(at, [one("1")]);
  const id = packages[0]!;
  assert.equal((await send(at, [])).gone, 1);
  assert.equal((await send(at, [])).gone, 0);
  const [row] = await sql<{ closed_at: number | null; status_id: string }>`
    select closed_at, status_id from work_package where id = ${id}`;
  assert.equal(row!.closed_at, null);
  assert.equal((await list(at)).findings[0].goneAt === null, false);
  const back = await send(at, [one("1")]);
  assert.deepEqual([back.back, back.made], [1, 0]);
  assert.deepEqual((await kinds(id)).slice(-2), ["finding-gone", "finding-back"]);
  // The report of another image says nothing of this one.
  assert.equal((await send(at, [], { target: "otra" })).gone, 0);
});

test("by hand; one that is graver now; and one whose package was deleted is not made again", async () => {
  const at = await place();
  await send(at, [one("1", "low"), one("2", "medium")]);
  const slight = (await list(at)).findings.find((each: any) => each.detail.id === "CVE-1");
  const { ref } = ok(await fn.findingMake!({ as: "ana", data: { id: slight.id } }));
  assert.match(ref, /-0001$/);
  refused(await fn.findingMake!({ as: "ana", data: { id: slight.id } }), /ya tiene un paquete/);
  const up = await send(at, [one("1", "low"), one("2", "critical")]);
  assert.equal(up.made, 1);
  await sql`update work_package set deleted_at = 1 where id = ${up.packages[0]!}`;
  assert.equal((await send(at, [one("1", "low"), one("2", "critical")])).made, 0);
  const lost = (await list(at)).findings.find((each: any) => each.detail.id === "CVE-2");
  assert.equal(lost.package, null);
  ok(await fn.findingMake!({ as: "ana", data: { id: lost.id } }));
});

test("without who answers for it, it is kept and makes no package until somebody saves it", async () => {
  const at = await place();
  await sql`update work_finding_source set created_by = 'blas' where id = ${at.source}`;
  assert.deepEqual([(await send(at, [one("1")])).made, (await list(at)).findings.length], [0, 1]);
  assert.match((await list(at)).sources[0].problem, /ya no dirige/);
  ok(await fn.sourceSave!({ as: "ana", data: { ...at.input, id: at.source } }));
  assert.equal((await send(at, [one("1")])).made, 1);
});

test("two reports at once make one of each", async () => {
  const at = await place();
  const both = await Promise.all([send(at, [one("1")]), send(at, [one("1")])]);
  assert.equal(both[0].made + both[1].made, 1);
  assert.equal(both[0].fresh + both[1].fresh, 1);
});

test("the alerts of a linked repository: of that one, and in the order they happened", async () => {
  const at = await place();
  const repo = ok(
    await code.repoLink!({
      as: "ana",
      data: { projectId: at.id, provider: "github", url: "https://github.com/casa/taller" },
    }),
  ).id;
  const hook = (await hooks.openHook(sql, repo))!;
  const alert = (state: string, minute: number, id = 7) =>
    hooks.takeDelivery(
      sql,
      hook,
      "dependabot_alert",
      JSON.stringify({
        repository: { id, full_name: "casa/taller" },
        alert: {
          number: 3,
          state,
          updated_at: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
          dependency: { package: { name: "lib" } },
          security_advisory: { cve_id: "CVE-9", severity: "high" },
        },
      }),
    );
  // Nobody asked for them yet.
  assert.deepEqual(await alert("open", 1), []);
  const listed = await list(at);
  assert.deepEqual(
    listed.repos.map((each: any) => each.id),
    [repo],
  );
  ok(await fn.sourceSave!({ as: "ana", data: { ...at.input, name: "GitHub", repoId: repo } }));
  refused(await fn.sourceSave!({ as: "ana", data: { ...at.input, repoId: repo } }), /ya tiene uno/);
  const [made] = await alert("open", 2);
  assert.ok(made);
  assert.deepEqual(await alert("open", 3, 8), []);
  assert.deepEqual(await alert("fixed", 4), [made]);
  // The one from before, sent again.
  assert.deepEqual(await alert("open", 2), []);
  const found = (await list(at)).findings[0];
  assert.equal(found.goneWhy, "fixed");
  ok(await code.repoChange!({ as: "ana", data: { id: repo, change: { what: "remove" } } }));
  assert.equal((await list(at)).findings.length, 0);
});

test("an archived project takes nothing; what is long gone and had no package is swept", async () => {
  const at = await place({ least: "critical" });
  await send(at, [one("1"), one("2", "critical")]);
  await send(at, []);
  await door.sweepFindings(sql, Date.now() + 200 * 86_400_000);
  const left = (await list(at)).findings;
  assert.deepEqual(
    left.map((each: any) => each.detail.id),
    ["CVE-2"],
  );
  await sql`update project set archived_at = 1 where id = ${at.id}`;
  assert.equal(await door.openSource(sql, at.source, at.token), null);
});

test("a type that the project stopped using is said, and what was found is kept", async () => {
  const at = await place();
  await sql`delete from project_type where project_id = ${at.id} and type_id = 'bug'`;
  assert.equal((await send(at, [one("1")])).made, 0);
  const now = await list(at);
  assert.equal(now.findings.length, 1);
  assert.match(now.sources[0].problem, /no se usa/);
});
