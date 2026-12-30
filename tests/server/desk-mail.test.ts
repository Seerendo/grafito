import assert from "node:assert/strict";
import net from "node:net";
import { after, before, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Mail in and out of the service desk: what becomes of each message, and what is told to whom. */

process.env.GRAFITO_ENCRYPTION_KEY = "only-for-this-test-of-the-service-desk";
process.env.BETTER_AUTH_URL = "https://grafito.test";

let work: any;
let desk: any;
let intake: any;
let out: any;
let outbox: any;
let portal: any;
let project = "";
let queueId = "";
let refuses = false;
const letters: { to: string; text: string }[] = [];

const ok = (answer: any): any => {
  assert.equal(answer.ok, true, answer.error ?? "");
  return answer;
};

/** A mail server that keeps what it is given. */
const post = net.createServer((socket) => {
  let [to, left, data] = ["", "", null as string | null];
  socket.on("error", () => {});
  socket.write("220 post\r\n");
  socket.on("data", (chunk) => {
    left += chunk.toString("latin1");
    for (let at = left.indexOf("\r\n"); at >= 0; at = left.indexOf("\r\n")) {
      const line = left.slice(0, at);
      left = left.slice(at + 2);
      if (data !== null) {
        if (line === ".") {
          const text = data
            .replace(/=\r\n/g, "")
            .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
          letters.push({ to, text: Buffer.from(text, "latin1").toString("utf8") });
          data = null;
          socket.write("250 kept\r\n");
        } else data += `${line}\r\n`;
      } else if (/^RCPT/i.test(line)) {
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
  const projects = await loadFunctions("projects.functions.ts");
  work = await loadFunctions("packages.functions.ts");
  desk = await loadFunctions("desk.functions.ts");
  intake = await loadFunctions("desk/intake.ts");
  out = await loadFunctions("desk/mail-out.ts");
  outbox = await loadFunctions("desk/outbox.ts");
  portal = await loadFunctions("desk/portal.ts");
  await sql`insert into app_role (id, name) values ('jefe', 'Jefe')`;
  await sql`insert into app_role_permission (role_id, permission_key)
    values ('jefe', 'projects.use'), ('jefe', 'projects.create')`;
  await person("ana", "jefe");
  await sql`insert into app_org (id, name) values ('o1', 'Central')`;
  await sql`insert into app_org_member (org_id, user_id) values ('o1', 'ana')`;
  await sql`update app_plugin set enabled = true where id = 'proyectos'`;
  ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice();
  await new Promise<void>((done) => post.listen(0, "127.0.0.1", done));
  const { port } = post.address() as net.AddressInfo;
  for (const [key, value] of [
    ["mail_host", "127.0.0.1"],
    ["mail_port", String(port)],
    ["mail_security", "none"],
    ["mail_from", "grafito@casa.test"],
  ])
    await sql`insert into app_setting (key, value) values (${key}, ${value})
      on conflict (key) do update set value = excluded.value`;
  project = ok(
    await projects.projectCreate!({
      as: "ana",
      data: {
        name: "Soporte",
        code: "SOP",
        kind: "project",
        orgId: "o1",
        parentId: null,
        templateId: null,
      },
    }),
  ).id;
  queueId = ok(await saveQueue()).id;
});
after(async () => {
  post.close();
  await closeDatabase();
});

const saveQueue = (more = {}) =>
  desk.deskQueueSave({
    as: "ana",
    data: {
      projectId: project,
      name: "Mesa",
      typeId: "incident",
      teamId: null,
      mailAccountId: null,
      authserv: "mx.casa.test",
      portal: false,
      slug: "",
      intro: "",
      portalFields: [],
      ...more,
    },
  });

let sent = 0;
/** What the mail service would bring. */
async function arrives(
  {
    from = "rosa@fuera.test",
    subject = "No imprime",
    body = "Desde ayer",
    head = "",
    good = true,
    id = "",
  } = {},
  parts = "",
) {
  id ||= `<m${(sent += 1)}@fuera.test>`;
  const domain = from.split("@")[1];
  const type = parts ? 'multipart/mixed; boundary="b"' : "text/plain; charset=utf-8";
  const text = parts
    ? `--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n${parts}--b--\r\n`
    : `${body}\r\n`;
  const raw = [
    ...(good ? [`Authentication-Results: mx.casa.test; dmarc=pass header.from=${domain}`] : []),
    `From: Rosa <${from}>`,
    "To: soporte@casa.test",
    `Subject: ${subject}`,
    `Message-ID: ${id}`,
    ...(head ? [head] : []),
    "MIME-Version: 1.0",
    `Content-Type: ${type}`,
    "",
    text,
  ].join("\r\n");
  const queue = {
    id: queueId,
    account_id: "buzon",
    project_id: project,
    intake_by: "ana",
    authserv_id: "mx.casa.test",
    email: "soporte@casa.test",
    since: 0,
    locale: null,
  };
  const outcome = await intake.takeMail(sql, queue, id, new Uint8Array(Buffer.from(raw)));
  const [row] = await sql<any>`select * from desk_mail where internet_message_id = ${id}
    and direction = 'in'`;
  return { outcome, id, row };
}
const count = async () => Number((await sql<any>`select count(*) as n from desk_ticket`)[0].n);
const send = async () => {
  letters.length = 0;
  await out.sendDesk(sql, Date.now() + 1000);
  return [...letters];
};
const comment = (id: string, body: string, isPublic: boolean) =>
  work.packageComment({ as: "ana", data: { id, body, replyTo: null, public: isPublic } });
const commentsOf = (id: string) => sql<any>`
  select body, public, requester_id is not null as theirs from work_comment
  where package_id = ${id} order by created_at, id`;

test("a mail opens a ticket, once, and is acknowledged only to an address that was checked", async () => {
  const first = await arrives({ subject: "Re: No imprime" });
  assert.equal(first.outcome, "ticket");
  assert.equal(await count(), 1);
  const [ticket] = await sql<any>`select w.title, w.author_id, t.verified, t.channel
    from work_package w join desk_ticket t on t.package_id = w.id`;
  assert.deepEqual(ticket, {
    title: "No imprime",
    author_id: null,
    verified: true,
    channel: "mail",
  });
  // The same message again, as a server that fell halfway would give it.
  assert.equal((await arrives({ id: first.id })).outcome, "ignored");
  assert.equal(await count(), 1);
  const [ack, ...none] = await send();
  assert.equal(none.length, 0);
  assert.equal(ack!.to, "rosa@fuera.test");
  assert.match(ack!.text, /Subject: \[SOP-0001\] No imprime/);
  assert.match(ack!.text, /Auto-Submitted: auto-generated/i);
  assert.match(ack!.text, /https:\/\/grafito\.test\/desk\/t\/[\w-]{20,}/);
  assert.ok(ack!.text.includes(`In-Reply-To: ${first.id}`));

  // Who only says to be somebody gets nothing back: it could be sent to anybody's name.
  const forged = await arrives({ from: "eva@fuera.test", good: false });
  assert.equal(forged.outcome, "ticket");
  assert.equal((await send()).length, 0);
});

test("one acknowledgement in a while, however many tickets", async () => {
  await arrives({ from: "iris@fuera.test" });
  await arrives({ from: "iris@fuera.test", subject: "Otra cosa" });
  assert.equal((await send()).length, 1);
});

test("a null character in a mail does not keep it out", async () => {
  const nul = String.fromCharCode(0);
  const { outcome, row } = await arrives({
    from: "nulo@fuera.test",
    subject: "Con un nulo",
    body: `Antes${nul}y después`,
  });
  assert.equal(outcome, "ticket", row?.reason);
  const [saved] = await sql<any>`
    select description from work_package where id = ${row.package_id}`;
  assert.match(saved.description, /Antesy después/);
});

test("a mail whose ticket was deleted for good is not taken again", async () => {
  const first = await arrives({ from: "ivo@fuera.test" });
  await sql`delete from work_package where id = ${first.row.package_id}`;
  assert.equal((await arrives({ from: "ivo@fuera.test", id: first.id })).outcome, "ignored");
  await send();
  const left = await sql`select 1 from desk_mail where outcome = 'waiting'`;
  assert.equal(left.length, 0);
});

test("what a machine wrote makes nothing", async () => {
  const before = await count();
  for (const head of ["Auto-Submitted: auto-replied", "Precedence: bulk", "List-Id: <a.b>"])
    assert.equal((await arrives({ head })).outcome, "ignored", head);
  assert.equal(
    (await arrives({ from: "soporte@casa.test" })).outcome,
    "ignored",
    "our own address",
  );
  assert.equal(await count(), before);
});

test("an answer goes to its ticket only from who asked", async () => {
  const { row } = await arrives({ from: "leo@fuera.test", subject: "Sin red" });
  const id = row.package_id;
  await send();
  const [ours] = await sql<any>`select internet_message_id as id from desk_mail
    where package_id = ${id} and direction = 'out'`;
  const before = await count();

  // It names a mail of ours, even if its sender could not be checked.
  const reply = await arrives({
    from: "leo@fuera.test",
    good: false,
    subject: "Re: cualquier cosa",
    head: `In-Reply-To: ${ours.id}`,
    body: "Sigue igual\r\n\r\nEl lun, 5 ene 2027 a las 10:00, Mesa escribió:\r\n> Hola",
  });
  assert.equal(reply.outcome, "comment");
  assert.deepEqual(await commentsOf(id), [{ body: "Sigue igual", public: true, theirs: true }]);

  // By its reference, which anybody may write, only if the sender was checked.
  const [{ number }] = (await sql<any>`select number from work_package where id = ${id}`) as any;
  const subject = `Re: [SOP-${number}] Sin red`;
  assert.equal((await arrives({ from: "leo@fuera.test", subject })).outcome, "comment");
  assert.equal(await count(), before);
  assert.equal((await arrives({ from: "leo@fuera.test", subject, good: false })).outcome, "ticket");

  // Somebody else with the mail in hand opens a ticket of their own.
  for (const from of ["mal@fuera.test", "leo@malo.test"]) {
    const other = await arrives({ from, subject, head: `In-Reply-To: ${ours.id}` });
    assert.equal(other.outcome, "ticket");
    assert.notEqual(other.row.package_id, id);
  }
  assert.equal((await commentsOf(id)).length, 2);

  // What is in the trash is not written in.
  await sql`update work_package set deleted_at = 1 where id = ${id}`;
  const late = await arrives({ from: "leo@fuera.test", head: `In-Reply-To: ${ours.id}` });
  assert.equal(late.outcome, "ticket");
});

test("a public comment goes to who asked, and an internal one to nobody", async () => {
  const { row } = await arrives({ from: "mar@fuera.test", subject: "Teclado" });
  const id = row.package_id;
  await send();
  ok(await comment(id, "SECRETO entre nosotros", false));
  assert.equal((await send()).length, 0);
  ok(await comment(id, "Prueba <b>otro</b> cable", true));
  const [mail, ...none] = await send();
  assert.equal(none.length, 0);
  assert.equal(mail!.to, "mar@fuera.test");
  assert.match(mail!.text, /Prueba <b>otro<\/b> cable/);
  assert.match(mail!.text, /Prueba &lt;b&gt;otro/);
  assert.doesNotMatch(mail!.text, /SECRETO/);
  assert.equal((await send()).length, 0, "once");

  // Taken back before it went.
  ok(await comment(id, "Me equivoqué", true));
  await sql`update work_comment set deleted_at = 1 where body = 'Me equivoqué'`;
  assert.equal((await send()).length, 0);
  const [failed] = await sql<any>`select outcome, reason from desk_mail where package_id = ${id}
    order by at desc, outcome limit 1`;
  assert.equal(failed.outcome, "failed");
});

test("a server that does not answer is tried again, and given up in the end", async () => {
  const { row } = await arrives({ from: "nil@fuera.test", subject: "Ratón" });
  refuses = true;
  await send();
  const state = async () =>
    (
      await sql<any>`select outcome, tries, next_at::float8 as next from desk_mail
        where package_id = ${row.package_id} and direction = 'out'`
    )[0];
  let now = await state();
  assert.deepEqual([now.outcome, now.tries], ["waiting", 1]);
  assert.ok(now.next > Date.now());
  for (let i = 0; i < 6; i++) {
    await sql`update desk_mail set next_at = 0 where package_id = ${row.package_id} and outcome = 'waiting'`;
    await send();
  }
  now = await state();
  assert.deepEqual([now.outcome, now.tries], ["failed", 6]);
  refuses = false;
  assert.equal((await send()).length, 0);
});

test("what is attached is kept, except what could do harm", async () => {
  const part = (name: string) =>
    `--b\r\nContent-Type: application/octet-stream; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\nSG9sYQ==\r\n`;
  const parts = part("../foto.txt") + part("virus.exe");
  const mail = { from: "sol@fuera.test", subject: "Con adjuntos" };
  // With the antivirus down nothing is lost: it waits.
  await sql`insert into app_setting (key, value) values ('clamav_enabled', '1'),
    ('clamav_host', '127.0.0.1'), ('clamav_port', '9')`;
  const held = await arrives(mail, parts);
  assert.equal(held.outcome, "held");
  assert.ok(Number(held.row.next_at) > Date.now());
  await sql`update app_setting set value = '0' where key = 'clamav_enabled'`;
  const { row } = await arrives({ ...mail, id: held.id }, parts);
  const files =
    await sql<any>`select name, uploader_id from work_file where package_id = ${row.package_id}`;
  assert.equal(files.length, 1);
  assert.doesNotMatch(files[0].name, /[/\\]/);
  assert.equal(files[0].uploader_id, null);
  const [{ description }] = (await sql<any>`select description from work_package
    where id = ${row.package_id}`) as any;
  assert.match(description, /virus\.exe/);
});

test("past a number in an hour, and with nobody who answers for the queue, mail is held", async () => {
  for (let i = 0; i < 20; i++)
    assert.equal((await arrives({ from: "mil@fuera.test" })).outcome, "ticket");
  const over = await arrives({ from: "mil@fuera.test" });
  assert.equal(over.outcome, "held");
  assert.ok(Number(over.row.next_at) > Date.now());

  await sql`update project_member set role_id = 'integrante' where project_id = ${project}`;
  await sql`update project set lead_id = null where id = ${project}`;
  const orphan = await arrives({ from: "fin@fuera.test" });
  assert.equal(orphan.outcome, "held");
  assert.equal(orphan.row.next_at, null);
  const [queue] = await sql<any>`select problem from desk_queue where id = ${queueId}`;
  assert.match(queue.problem, /ya no dirige/);
  // Saving it again lets what was held be looked at.
  await sql`update project_member set role_id = 'direccion' where project_id = ${project}`;
  ok(await saveQueue({ id: queueId }));
  assert.equal((await arrives({ from: "fin@fuera.test", id: orphan.id })).outcome, "ticket");
});

test("how it went is asked once, to who was checked, of what was finished", async () => {
  const { row } = await arrives({ from: "gil@fuera.test", subject: "Terminado" });
  await send();
  const done = Date.now() - 3_600_000;
  await sql`update work_package set closed_at = ${done}::bigint,
    status_id = (select id from work_choice where category = 'done' limit 1)
    where id = ${row.package_id}`;
  await outbox.askHowItWent(sql);
  await outbox.askHowItWent(sql);
  const mails = await send();
  assert.deepEqual(
    mails.map((one) => one.to),
    ["gil@fuera.test"],
  );
});

/** The mails that go at once, without waiting for them. */
async function letter(): Promise<{ to: string; text: string } | undefined> {
  for (let i = 0; i < 40 && !letters.length; i++) await new Promise((next) => setTimeout(next, 25));
  return letters.shift();
}
const gone = (run: Promise<unknown>) => assert.rejects(run, { code: "missing" });
const asked = (more = {}) => ({
  name: "Rosa",
  email: "eli@fuera.test",
  title: "Una silla",
  description: "Rota",
  fields: {},
  ...more,
});

test("a request of the portal is a ticket once its address confirms it, and only once", async () => {
  ok(await saveQueue({ id: queueId, portal: true, slug: "ayuda", intro: "Hola" }));
  assert.deepEqual(await portal.openPortal(sql, "AYUDA"), {
    name: "Mesa",
    intro: "Hola",
    form: [],
  });
  await gone(portal.openPortal(sql, "otra"));
  await assert.rejects(portal.askPortal(sql, "ayuda", asked({ email: "a@b.test, c@d.test" })));
  await assert.rejects(portal.askPortal(sql, "ayuda", asked({ fields: { nada: 1 } })));

  const before = await count();
  letters.length = 0;
  await portal.askPortal(sql, "ayuda", asked());
  const mail = await letter();
  assert.equal(mail!.to, "eli@fuera.test");
  const token = /\/desk\/c\/([\w-]+)/.exec(mail!.text)![1]!;
  const [kept] = await sql<any>`select token_hash from desk_confirm`;
  assert.notEqual(kept.token_hash, token);
  assert.deepEqual(await portal.openConfirm(sql, token), { queue: "Mesa", title: "Una silla" });
  assert.equal(await count(), before, "opening the link makes nothing");
  const tried = await Promise.allSettled([
    portal.confirmPortal(sql, token),
    portal.confirmPortal(sql, token),
  ]);
  assert.deepEqual(tried.map((one) => one.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(await count(), before + 1);
  await gone(portal.openConfirm(sql, token));

  // Three in a day for one address, with the same answer.
  for (let i = 0; i < 4; i++) await portal.askPortal(sql, "ayuda", asked());
  const [{ n }] = (await sql<any>`select count(*)::int as n from desk_confirm
    where email = 'eli@fuera.test'`) as any;
  assert.equal(n, 3);
  // Written another way it is the same mailbox.
  await portal.askPortal(sql, "ayuda", asked({ email: "eli+otra@fuera.test" }));
  const [{ all }] = (await sql<any>`select count(*)::int as all from desk_confirm`) as any;
  assert.equal(all, 3);
});

test("the portal asks only what was chosen, and says nothing of the rest", async () => {
  const [{ type_id }] =
    (await sql<any>`select type_id from desk_queue where id = ${queueId}`) as any;
  const options = {
    choices: [
      { id: "a", name: "Una" },
      { id: "b", name: "Retirada", archived: true },
    ],
  };
  await sql`insert into work_field (id, name, type, options)
    values ('f-in', 'Zona', 'select', ${JSON.stringify(options)}::jsonb), ('f-out', 'Interno', 'text', '{}'::jsonb)`;
  const when = JSON.stringify([{ field: "f-out", filled: true }]);
  await sql`insert into work_type_field (id, type_id, field_id, position, required, shown_when)
    values ('t-in', ${type_id}, 'f-in', 1, true, ${when}::jsonb), ('t-out', ${type_id}, 'f-out', 2, true, null)`;
  ok(await saveQueue({ id: queueId, portal: true, slug: "ayuda", portalFields: ["f-in"] }));
  const { form } = await portal.openPortal(sql, "ayuda");
  assert.deepEqual(
    form.map((one: any) => one.field.id),
    ["f-in"],
  );
  assert.equal(/Retirada|f-out|Interno/.test(JSON.stringify(form)), false);
  assert.equal(form[0]!.required, false);
  await sql`delete from work_type_field where id in ('t-in', 't-out')`;
  await sql`delete from work_field where id in ('f-in', 'f-out')`;
  ok(await saveQueue({ id: queueId, portal: true, slug: "ayuda", intro: "Hola" }));
});

test("what goes out waits when nobody answers for the queue, and keeps the subject as asked", async () => {
  await send();
  const { row } = await arrives({ from: "olga@fuera.test", subject: "Mi asunto" });
  await sql`update work_package set title = 'Posible fraude' where id = ${row.package_id}`;
  await sql`update project_member set role_id = 'integrante' where project_id = ${project}`;
  assert.deepEqual(await send(), []);
  const waits = async () =>
    (
      (await sql<any>`select outcome, tries, next_at from desk_mail
      where package_id = ${row.package_id} and direction = 'out'`) as any
    )[0];
  assert.deepEqual([(await waits()).outcome, (await waits()).tries], ["waiting", 0]);
  await sql`update project_member set role_id = 'direccion' where project_id = ${project}`;
  await sql`update desk_mail set next_at = 0 where package_id = ${row.package_id} and direction = 'out'`;
  const [mail] = await send();
  assert.equal(mail!.to, "olga@fuera.test");
  assert.match(mail!.text, /Mi asunto/);
  assert.doesNotMatch(mail!.text, /fraude/);
});

test("by its link, who asked reads what is for them, answers and rates, and nothing else", async () => {
  const { row } = await arrives({ from: "ada@fuera.test", subject: "Pantalla" });
  const id = row.package_id;
  letters.length = 0;
  await out.sendDesk(sql, Date.now() + 1000);
  const mine = letters.find((one) => one.to === "ada@fuera.test")!;
  const token = /\/desk\/t\/([\w-]+)/.exec(mine.text)![1]!;
  ok(await comment(id, "SECRETO", false));
  ok(await comment(id, "Vamos mañana", true));
  await portal.answerByLink(sql, token, "Gracias");
  const seen = await portal.openByLink(sql, token);
  assert.deepEqual(
    seen.comments.map((one: any) => [one.body, one.theirs]),
    [
      ["Vamos mañana", false],
      ["Gracias", true],
    ],
  );
  assert.doesNotMatch(JSON.stringify(seen), /SECRETO|Desde ayer|ada@/);

  await assert.rejects(portal.rateByLink(sql, token, { rating: 5, note: "" }), "still open");
  await sql`update work_package set closed_at = ${Date.now()}::bigint where id = ${id}`;
  await portal.rateByLink(sql, token, { rating: 4, note: "Bien" });
  await assert.rejects(portal.rateByLink(sql, token, { rating: 1, note: "" }));
  assert.equal((await portal.openByLink(sql, token)).rated, true);

  // Whatever closes it gives the same answer as a link that never was.
  await gone(portal.openByLink(sql, "x".repeat(32)));
  const day = 86_400_000;
  const closes = async (shut: () => Promise<unknown>, back: () => Promise<unknown>) => {
    await shut();
    await gone(portal.openByLink(sql, token));
    await back();
    await portal.openByLink(sql, token);
  };
  await closes(
    () =>
      sql`update work_package set closed_at = ${Date.now() - 91 * day}::bigint where id = ${id}`,
    () => sql`update work_package set closed_at = ${Date.now()}::bigint where id = ${id}`,
  );
  await closes(
    () => sql`update work_package set deleted_at = 1 where id = ${id}`,
    () => sql`update work_package set deleted_at = null where id = ${id}`,
  );
  await closes(
    () => sql`update project set archived_at = 1 where id = ${project}`,
    () => sql`update project set archived_at = null where id = ${project}`,
  );
  await closes(
    () => sql`update desk_queue set intake_by = null where id = ${queueId}`,
    () => sql`update desk_queue set intake_by = 'ana' where id = ${queueId}`,
  );
  // An off queue is still read, and takes nothing.
  await sql`update desk_queue set state = 'off' where id = ${queueId}`;
  assert.equal((await portal.openByLink(sql, token)).open, false);
  await gone(portal.answerByLink(sql, token, "¿Hola?"));
  await gone(portal.openPortal(sql, "ayuda"));
});
