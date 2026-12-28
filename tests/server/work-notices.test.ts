import assert from "node:assert/strict";
import net from "node:net";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** What each one is told of their work: their choices, the dates, the mail and what it says. */

type Functions = Awaited<ReturnType<typeof loadFunctions>>;
let projects: Functions;
let work: Functions;
let fn: Functions;
let loop: {
  flushWorkMail: (on: typeof sql, now?: number) => Promise<number>;
  tellDates: (on: typeof sql, now?: number) => Promise<void>;
};

/** A mail server that keeps what it is given. */
const letters: { to: string; text: string }[] = [];
let refuses = false;
const post = net.createServer((socket) => {
  let to = "";
  let data: string | null = null;
  let left = "";
  socket.on("error", () => {});
  socket.write("220 post\r\n");
  socket.on("data", (chunk) => {
    left += chunk.toString("latin1");
    for (;;) {
      const at = left.indexOf("\r\n");
      if (at < 0) return;
      const line = left.slice(0, at);
      left = left.slice(at + 2);
      if (data !== null) {
        if (line === ".") {
          const plain = Buffer.from(
            data
              .replace(/=\r\n/g, "")
              .replace(/=([0-9A-F]{2})/g, (_, hex: string) =>
                String.fromCharCode(parseInt(hex, 16)),
              ),
            "latin1",
          ).toString("utf8");
          letters.push({ to, text: plain });
          data = null;
          socket.write("250 kept\r\n");
        } else data += `${line}\r\n`;
        continue;
      }
      if (/^RCPT/i.test(line)) {
        to = /<(.*)>/.exec(line)![1]!;
        socket.write(refuses ? "451 later\r\n" : "250 ok\r\n");
      } else if (/^DATA/i.test(line)) {
        data = "";
        socket.write("354 go on\r\n");
      } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
      else socket.write("250 ok\r\n");
    }
  });
});

before(async () => {
  projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  fn = await loadFunctions("work-notices.functions.ts");
  loop = (await loadFunctions("projects/work-notices.ts")) as never;
  const extensions = (await loadFunctions("extensions.ts")) as never as {
    forgetExtensionChoice: () => void;
  };
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  for (const id of ["blas", "carla"]) await person(id, "miembro");
  for (const id of ["ana", "blas", "carla"])
    await sql`insert into app_profile (user_id, contact_email) values (${id}, ${`${id}@casa.test`})
      on conflict (user_id) do update set contact_email = excluded.contact_email`;
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  extensions.forgetExtensionChoice();
  await new Promise<void>((resolve) => post.listen(0, "127.0.0.1", resolve));
  const { port } = post.address() as net.AddressInfo;
  for (const [key, value] of [
    ["mail_host", "127.0.0.1"],
    ["mail_port", String(port)],
    ["mail_security", "none"],
    ["mail_from", "grafito@casa.test"],
    ["mail_public_url", "https://grafito.test"],
  ])
    await sql`insert into app_setting (key, value) values (${key}, ${value})
      on conflict (key) do update set value = excluded.value`;
});
after(async () => {
  post.close();
  await closeDatabase();
});

type Answer = Awaited<ReturnType<Functions[string]>>;
const ok = (answer: Answer): any => {
  assert.equal(answer.ok, true, `${answer.error ?? ""} ${JSON.stringify(answer.fields ?? [])}`);
  return answer;
};
let codes = 0;
async function project(more: Record<string, unknown> = {}): Promise<string> {
  const code = `N${(codes += 1)}`;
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
        ...more,
      },
    }),
  );
  for (const subjectId of ["blas", "carla"])
    ok(
      await projects.projectMemberAdd!({
        as: "ana",
        data: { id, kind: "user", subjectId, roleId: "integrante" },
      }),
    );
  return id;
}
const make = async (projectId: string, more: Record<string, unknown> = {}) =>
  ok(
    await work.packageCreate!({
      as: "ana",
      data: { projectId, typeId: "task", title: "Algo", ...more },
    }),
  ).id as string;
const change = async (id: string, patch: Record<string, unknown>) => {
  const [row] = await sql<{ version: number }>`select version from work_package where id = ${id}`;
  return ok(
    await work.packageUpdate!({ as: "ana", data: { id, version: Number(row!.version), patch } }),
  );
};
const choose = async (as: string, choices: Record<string, unknown>) =>
  ok(await fn.noticeChoicesSave!({ as, data: { choices } }));
const bells = async (userId: string) =>
  (
    await sql<{ kind: string; title: string }>`
      select kind, title from notice where user_id = ${userId} order by created_at, kind`
  ).map((row) => ({ ...row }));
const clean = async () => {
  await sql`delete from notice`;
  await sql`delete from work_mail`;
  // The clock of these tests goes back and forth.
  await sql`delete from app_setting where key like 'job:work-%'`;
  letters.length = 0;
};
/** Half past nine in the morning, some days from now; every pass is a new minute. */
let minutes = 0;
const morning = (days = 0) => {
  const day = new Date();
  day.setUTCHours(9, 30 + (minutes += 2), 0, 0);
  return day.getTime() + days * 86_400_000;
};
const later = () => Date.now() + 3 * 60_000 * (minutes += 1);
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("each one chooses for themselves; the bell can be off and the mail on", async () => {
  const id = await project();
  await clean();
  const at = ok(await fn.noticeChoices!({ as: "blas", data: {} }));
  assert.deepEqual(at.choices.assigned, { bell: true, mail: "none" });
  assert.equal(at.mail, "ready");
  await choose("blas", { assigned: { bell: false, mail: "now" } });
  const one = await make(id, { assigneeId: "blas" });
  await make(id, { assigneeId: "carla" });
  assert.deepEqual(await bells("blas"), []);
  assert.equal((await bells("carla"))[0]!.kind, "work-assigned");
  assert.equal(await loop.flushWorkMail(sql, later()), 1);
  assert.equal(letters.length, 1);
  assert.equal(letters[0]!.to, "blas@casa.test");
  assert.match(letters[0]!.text, /ana te asignó «N1-0001 Algo»/);
  assert.match(letters[0]!.text, /https:\/\/grafito\.test\/projects\?work=N1-0001/);
  assert.equal(await loop.flushWorkMail(sql, later()), 0, "sent once");
  assert.ok(one);
});

test("the mail of a reserved or confidential one has only its reference", async () => {
  await choose("blas", { assigned: { bell: true, mail: "now" } });
  const id = await project();
  const closed = await project();
  await sql`update project set level = 'confidential' where id = ${closed}`;
  await clean();
  await make(id, { assigneeId: "blas", title: "Despidos", reserved: true });
  await make(closed, { assigneeId: "blas", title: "Compra" });
  await loop.flushWorkMail(sql, later());
  assert.equal(letters.length, 1);
  assert.doesNotMatch(letters[0]!.text, /Despidos|Compra/);
  assert.match(letters[0]!.text, /N2-0001/);
  assert.match(letters[0]!.text, /N3-0001/);
});

test("who lost the access meanwhile is sent nothing of it", async () => {
  const id = await project();
  await clean();
  await make(id, { assigneeId: "blas" });
  await sql`delete from project_member where project_id = ${id} and user_id = 'blas'`;
  assert.equal(await loop.flushWorkMail(sql, later()), 0);
  assert.equal(letters.length, 0);
  assert.equal((await sql`select 1 from work_mail`).length, 0);
});

test("a server that does not take it is asked again, and two days later no more", async () => {
  const id = await project();
  await clean();
  await make(id, { assigneeId: "blas" });
  refuses = true;
  const said = console.error;
  console.error = () => {};
  assert.equal(await loop.flushWorkMail(sql, later()), 0);
  console.error = said;
  refuses = false;
  assert.equal((await sql`select 1 from work_mail`).length, 1);
  assert.equal(await loop.flushWorkMail(sql, later()), 1);
  await make(id, { assigneeId: "blas" });
  assert.equal(await loop.flushWorkMail(sql, morning(3)), 0);
  assert.equal((await sql`select 1 from work_mail`).length, 0);
});

test("the summary goes once a day, in the morning, with all of it", async () => {
  await choose("carla", {
    assigned: { bell: false, mail: "daily" },
    dates: { bell: false, mail: "daily" },
  });
  const id = await project();
  await clean();
  const one = await make(id, { assigneeId: "carla", title: "Uno" });
  await make(id, { assigneeId: "carla", title: "Dos" });
  await change(one, { deadline: day(20) });
  const early = new Date(morning(1));
  early.setUTCHours(5, 0, 0, 0);
  assert.equal(await loop.flushWorkMail(sql, early.getTime()), 0);
  assert.equal(await loop.flushWorkMail(sql, morning(1)), 1);
  assert.match(letters[0]!.text, /Resumen de tus proyectos/);
  assert.match(letters[0]!.text, /Uno[\s\S]*Dos/);
  assert.match(letters[0]!.text, /cambió las fechas de/);
  await make(id, { assigneeId: "carla", title: "Tres" });
  // As written that day: what waits for more than two is dropped.
  await sql`update work_mail set at = ${morning(1)}::bigint`;
  assert.equal(await loop.flushWorkMail(sql, morning(1)), 0);
  assert.equal(await loop.flushWorkMail(sql, morning(1) + 86_400_000), 1);
});

test("tomorrow it is due, and yesterday it was: told once, and many are one", async () => {
  await choose("blas", {
    assigned: { bell: false, mail: "none" },
    due: { bell: true, mail: "none" },
  });
  const id = await project();
  await clean();
  await make(id, { assigneeId: "blas", title: "Uno", deadline: day(1) });
  await make(id, { assigneeId: "blas", title: "Dos", deadline: day(1) });
  await make(id, { assigneeId: "blas", title: "Tres", deadline: day(-1) });
  await make(id, { assigneeId: "blas", title: "Viejo", deadline: day(-9) });
  await make(id, { assigneeId: "blas", title: "Hoy", deadline: day(0) });
  await loop.tellDates(sql, Date.now());
  await loop.tellDates(sql, Date.now() + 3_600_000);
  const told = (await bells("blas")).filter((one) => /due|late/.test(one.kind));
  assert.deepEqual(
    told.sort((a, b) => a.kind.localeCompare(b.kind)),
    [
      { kind: "work-due-many", title: "2" },
      { kind: "work-late", title: told.find((one) => one.kind === "work-late")!.title },
    ],
  );
  assert.match(told[1]!.title, /Tres/);
});

test("one that has to wait, and one that no longer has to", async () => {
  const id = await project();
  const first = await make(id, { title: "Primero" });
  const second = await make(id, { title: "Segundo", assigneeId: "blas" });
  const third = await make(id, { title: "Tercero", assigneeId: "carla" });
  const hidden = await make(id, { title: "Reservado", reserved: true });
  await clean();
  const relate = async (from: string, to: string) =>
    ok(
      await work.packageRelate!({
        as: "ana",
        data: { id: from, kind: "blocks", back: false, otherId: to },
      }),
    );
  await relate(first, second);
  await relate(hidden, third);
  assert.equal((await bells("blas"))[0]!.kind, "work-blocked");
  assert.deepEqual(
    (await bells("carla")).filter((one) => one.kind === "work-blocked"),
    [],
    "what they cannot see is not told",
  );
  await clean();
  const [row] = await sql<{
    version: number;
  }>`select version from work_package where id = ${first}`;
  ok(
    await work.packageStep!({
      as: "ana",
      data: { id: first, version: Number(row!.version), transition: "start" },
    }),
  );
  const state = ok(
    await work.packageState!({
      as: "ana",
      data: {
        ref: (
          await sql<{ code: string; number: number }>`
        select c.code, w.number from work_package w join project_code c
          on c.project_id = w.project_id and c.current where w.id = ${first}`
        ).map((one) => `${one.code}-${String(one.number).padStart(4, "0")}`)[0],
      },
    }),
  );
  assert.ok(state);
  await sql`update work_package set status_id = 'status-review' where id = ${first}`;
  const steps = (
    await sql<{ definition: { transitions: { id: string; to: string }[] } }>`
      select f.definition from project_type u join work_flow_version f
        on f.flow_id = u.flow_id and f.number = u.flow_number
      where u.project_id = ${id} and u.type_id = 'task'`
  )[0]!.definition.transitions.filter((step) => step.to === "status-done");
  const [now] = await sql<{
    version: number;
  }>`select version from work_package where id = ${first}`;
  ok(
    await work.packageStep!({
      as: "ana",
      data: { id: first, version: Number(now!.version), transition: steps[0]!.id },
    }),
  );
  assert.deepEqual(
    (await bells("blas")).map((one) => one.kind),
    ["work-free"],
  );
});

test("the same thing twice in a row, not read yet, is told once", async () => {
  const id = await project();
  const one = await make(id, { assigneeId: "carla" });
  await choose("carla", { comments: { bell: true, mail: "now" } });
  await clean();
  for (const body of ["Una", "Dos", "Tres"])
    ok(await work.packageComment!({ as: "ana", data: { id: one, body, replyTo: null } }));
  assert.equal((await bells("carla")).length, 1);
  assert.equal((await sql`select 1 from work_mail`).length, 1);
});
