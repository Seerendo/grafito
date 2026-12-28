import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The service desk: queues, tickets, who asks, and what is told to them. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let desk: Functions;
let tickets: any;

const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  desk = await loadFunctions("desk.functions.ts");
  tickets = await loadFunctions("desk/tickets.ts");
  const forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  for (const who of ["ana", "blas", "lea"]) await person(who, "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`insert into mail_account (id, user_id, provider, email, created_at, updated_at)
    values ('buzon', 'ana', 'imap', 'soporte@x.test', 0, 0), ('ajeno', 'lea', 'imap', 'lea@x.test', 0, 0)`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  forget();
});
after(closeDatabase);

process.env.GRAFITO_ENCRYPTION_KEY = "only-for-this-test-of-the-service-desk";

let codes = 0;
async function project() {
  const { id } = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Soporte",
        code: `S${(codes += 1)}`,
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
const input = (projectId: string, more = {}) => ({
  projectId,
  name: "Mesa de ayuda",
  typeId: "incident",
  teamId: null,
  mailAccountId: null,
  authserv: "",
  portal: false,
  slug: "",
  intro: "",
  portalFields: [],
  ...more,
});
const save = (projectId: string, more = {}, as = "ana"): any =>
  desk.deskQueueSave!({ as, data: input(projectId, more) });
const open = (queueId: string, more = {}, as = "blas"): any =>
  desk.deskTicketOpen!({
    as,
    data: {
      queueId,
      email: "Rosa@Fuera.test ",
      name: "Rosa",
      title: "No imprime",
      description: "Desde ayer",
      ...more,
    },
  });
const packageOf = async (ref: string) =>
  ok(await work.packageState!({ as: "ana", data: { ref } })).package;

test("a queue is of who manages, with a mailbox of theirs, and one mailbox serves one", async () => {
  const id = await project();
  assert.equal((await save(id, {}, "blas")).ok, false);
  assert.equal((await save(id, {}, "lea")).ok, false);
  assert.equal((await save(id, { mailAccountId: "ajeno" })).ok, false);
  assert.equal((await save(id, { typeId: "nada" })).ok, false);
  assert.equal((await save(id, { portal: true, slug: "a b" })).ok, false);
  const first = ok(await save(id, { mailAccountId: "buzon", portal: true, slug: "ayuda" }));
  assert.equal((await save(id, { mailAccountId: "buzon" })).ok, false);
  assert.equal((await save(id, { portal: true, slug: "ayuda" })).ok, false);
  ok(await save(id, { id: first.id, name: "Ayuda", mailAccountId: "buzon", slug: "ayuda" }));
  const seen = ok(await desk.deskQueues!({ as: "blas", data: { projectId: id } }));
  assert.deepEqual(
    [seen.queues.map((one: any) => [one.name, one.address]), seen.mailboxes, seen.may.manage],
    [[["Ayuda", "soporte@x.test"]], [], false],
  );
});

test("a ticket is a package, with who asked aside", async () => {
  const id = await project();
  const queue = ok(await save(id)).id;
  assert.equal((await open(queue, {}, "lea")).ok, false);
  assert.equal((await open(queue, { email: "a@b.test, c@d.test" })).ok, false);
  const { ref } = ok(await open(queue));
  const pkg = await packageOf(ref);
  const { ticket } = ok(await desk.deskTicket!({ as: "blas", data: { packageId: pkg.id } }));
  assert.deepEqual(
    [ticket.email, ticket.requester, ticket.channel, ticket.firstReplyAt],
    ["rosa@fuera.test", "Rosa", "agent", null],
  );
  assert.equal(
    ((await desk.deskTicket!({ as: "lea", data: { packageId: pkg.id } })) as any).ok,
    false,
  );
  ok(await open(queue, { title: "Otra", name: "Otro nombre" }));
  const people = await sql`select name from desk_requester where project_id = ${id}`;
  assert.deepEqual(people, [{ name: "Rosa" }]);
  const list = (query: string, as = "blas"): any =>
    desk.deskTickets!({ as, data: { projectId: id, queueId: null, closed: false, query } });
  assert.equal(ok(await list("rosa")).tickets.length, 2);
  assert.equal(ok(await list(ref)).tickets.length, 1);
  assert.equal((await list("", "lea")).ok, false);
  // One that is reserved is in no list of who may not see it.
  await sql`update work_package set reserved = true, author_id = 'ana' where id = ${pkg.id}`;
  assert.equal(ok(await list("")).tickets.length, 1);
  ok(await desk.deskQueueSwitch!({ as: "ana", data: { id: queue, state: "off" } }));
  assert.equal((await open(queue)).ok, false);
});

test("an answer is of the team unless it is for who asked, and that stays", async () => {
  const id = await project();
  const { ref } = ok(await open(ok(await save(id)).id));
  const pkg = await packageOf(ref);
  const say = (packageId: string, body: string, more = {}): any =>
    work.packageComment!({ as: "blas", data: { id: packageId, body, ...more } });
  ok(await say(pkg.id, "Es la impresora vieja"));
  const at = () => sql`select first_reply_at from desk_ticket where package_id = ${pkg.id}`;
  assert.equal((await at())[0]!.first_reply_at, null);
  ok(await say(pkg.id, "¿Qué error le sale?", { public: true }));
  const first = (await at())[0]!.first_reply_at;
  assert.ok(first);
  ok(await say(pkg.id, "¿Sigue igual?", { public: true }));
  assert.equal((await at())[0]!.first_reply_at, first);
  assert.deepEqual(
    (await packageOf(ref)).comments.map((one: any) => one.public),
    [false, true, true],
  );
  const plain = ok(
    await work.packageCreate!({
      as: "ana",
      data: { projectId: id, typeId: "task", title: "Sin nadie fuera" },
    }),
  );
  assert.equal((await say(plain.id, "Hola", { public: true })).ok, false);
});

test("what comes in is of nobody here, with the access of who saved the queue", async () => {
  const id = await project();
  const queueId = ok(await save(id)).id;
  const come = () =>
    tickets.openTicket(sql, tickets.intakeActor("ana"), {
      queueId,
      email: "rosa@fuera.test",
      name: "Rosa",
      title: "Desde el correo",
      description: "",
      channel: "mail",
      verified: true,
    });
  const made = await come();
  const [row] = await sql`select author_id, author_name from work_package where id = ${made.id}`;
  assert.deepEqual(row, { author_id: null, author_name: "Solicitante" });
  const [change] = await sql`select actor_id, via from work_change where package_id = ${made.id}`;
  assert.deepEqual(change, { actor_id: null, via: "desk" });
  await sql`update project_member set role_id = 'lectura' where project_id = ${id} and user_id = 'ana'`;
  await assert.rejects(come());
});

test("a ticket is not taken to another project", async () => {
  const [from, to] = [await project(), await project()];
  const { ref } = ok(await open(ok(await save(from)).id));
  const pkg = await packageOf(ref);
  const moved: any = await work.packageMove!({ as: "ana", data: { id: pkg.id, projectId: to } });
  assert.equal(moved.ok, false);
});

test("who asked can be forgotten, and the work stays", async () => {
  const id = await project();
  const { ref } = ok(await open(ok(await save(id)).id));
  const pkg = await packageOf(ref);
  const { ticket } = ok(await desk.deskTicket!({ as: "ana", data: { packageId: pkg.id } }));
  const erase = (as: string): any =>
    desk.deskRequesterErase!({ as, data: { projectId: id, requesterId: ticket.requesterId } });
  await sql`insert into desk_confirm (token_hash, queue_id, email, payload, created_at)
    select 'por-confirmar', queue_id, 'rosa@fuera.test', '{"name":"Rosa"}'::jsonb, 0
    from desk_ticket where package_id = ${pkg.id}`;
  await sql`update desk_mail set reason = '550 <rosa@fuera.test>' where package_id = ${pkg.id}`;
  assert.equal((await erase("blas")).ok, false);
  ok(await erase("ana"));
  assert.equal((await erase("ana")).ok, false);
  const after = ok(await desk.deskTicket!({ as: "ana", data: { packageId: pkg.id } })).ticket;
  assert.deepEqual([after.erased, after.email, after.requester], [true, "", ""]);
  for (const table of [
    "desk_requester",
    "desk_confirm",
    "desk_mail",
    "desk_ticket",
    "work_comment",
    "work_change",
  ]) {
    const rows = await sql.query(`select * from ${table}`, []);
    const own = rows.filter(
      (row: any) => JSON.stringify(row).includes(id) || row.package_id === pkg.id,
    );
    assert.equal(/rosa/i.test(JSON.stringify(own)), false, table);
  }
  assert.equal((await packageOf(ref)).title, "No imprime");
});
