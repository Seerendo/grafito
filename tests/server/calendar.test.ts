import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../../src/lib/db.ts";
import {
  CalendarError,
  calendarFor,
  calendarShares,
  createCalendar,
  deleteCalendar,
  leaveCalendar,
  listCalendars,
  searchSubjects,
  setCalendarShare,
  setPreference,
} from "../../src/server/calendar.ts";
import { alertsBetween, flushAlerts } from "../../src/server/calendar-alerts.ts";
import {
  createEvent,
  deleteEvent,
  markDone,
  readEvent,
  readEvents,
  searchEvents,
  updateEvent,
  type CalendarEvent,
  type EventInput,
} from "../../src/server/calendar-events.ts";
import { moduleTables } from "./module-tables.ts";

const db = new PGlite();
const query = async (text: string, values: unknown[] = []) => (await db.query(text, values)).rows;
const sql = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) =>
    query(
      strings.reduce((text, part, index) => `${text}$${index}${part}`),
      values,
    ),
  { query },
) as unknown as Sql;
after(() => db.close());

await db.exec(`
  create table "user" (id text primary key, name text not null);
  create table app_admin (user_id text primary key, login_name text);
  create table app_user_role (user_id text primary key, role_id text, login_name text, source text not null default 'local');
  create table app_permission (key text primary key, label text, description text, area text, sort int);
  create table app_role_permission (role_id text, permission_key text, primary key (role_id, permission_key));
  create table app_org (id text primary key, name text not null, parent_id text);
  create table app_org_member (org_id text not null, user_id text not null);
  create table share_grant (share_id text, user_id text, access text, expires_at bigint);
  create table workspace (org_id text primary key, owner_id text, root_portfolio_id text, share_id text);
  create table app_profile (user_id text primary key, contact_email text, locale text);
  create table mail_account (id text primary key);
  insert into "user" values ('root','Root'),('jefa','Jefa'),('ana','Ana'),('luis','Luis'),
    ('eva','Eva'),('fuera','Fuera'),('ws','Cuenta interna');
  insert into app_admin values ('root','root');
  insert into app_user_role values ('jefa','miembro','jefa'),('ana','miembro','ana'),
    ('luis','miembro','luis'),('eva','miembro','eva'),('fuera','miembro','fuera');
  insert into app_org values ('org','Dirección',null),('sub','Obras','org'),('otra','Otra',null);
  insert into app_org_member values ('org','jefa'),('org','ana'),('org','luis'),('sub','eva');
  insert into share_grant values ('share','jefa','admin',null),('share','ana','edit',null);
  insert into workspace values ('org','ws','raiz','share');
`);
await db.exec(
  await readFile(new URL("../../migrations/0071_calendar.sql", import.meta.url), "utf8"),
);
await db.exec(await moduleTables());
await db.exec(`insert into workspace values ('otra','ws2','raiz2','share2')`);

const utc = (text: string) => Date.parse(`${text}Z`);
const who = (id: string) => ({ id, name: id });
const orgCalendar = async (org = "org") =>
  ((await query("select id from calendar where org_id = $1", [org]))[0] as { id: string }).id;
const input = (calendarId: string, change: Partial<EventInput> = {}): EventInput => ({
  calendarId,
  kind: "event",
  title: "Reunión",
  description: "",
  location: "",
  allDay: false,
  start: utc("2026-03-02T09:00"),
  end: utc("2026-03-02T10:00"),
  startDate: "2026-03-02",
  endDate: "2026-03-03",
  timeZone: "UTC",
  rule: null,
  alertMinutes: null,
  alertMail: false,
  ...change,
});
const read = async (calendarId: string, from: string, to: string) =>
  (await readEvents(sql, [calendarId], utc(`${from}T00:00`), utc(`${to}T00:00`))).events;
const days = (events: CalendarEvent[]) => events.map((event) => event.startDate);
const refused = (work: Promise<unknown>, text?: RegExp) =>
  assert.rejects(work, (error: Error) => {
    assert.ok(error instanceof CalendarError, String(error));
    if (text) assert.match(error.message, text);
    return true;
  });
let count = 0;
const fresh = (owner = "ana") => createCalendar(sql, owner, { name: `C${++count}`, color: "" });

test("cada persona empieza con uno suyo, también si se abre dos veces a la vez", async () => {
  const lists = await Promise.all([1, 2, 3].map(() => listCalendars(sql, "fuera")));
  for (const list of lists) assert.equal(list.length, 1);
  assert.deepEqual(
    lists[0]!.map((one) => [one.kind, one.level, one.shown]),
    [["own", "manage", true]],
  );
  await refused(deleteCalendar(sql, "fuera", lists[0]![0]!.id), /único/);
});

test("el de la organización: quién lo ve, quién agenda y quién lo administra", async () => {
  const id = await orgCalendar();
  const level = async (user: string) =>
    (await listCalendars(sql, user)).find((one) => one.id === id)?.level;
  assert.equal(await level("jefa"), "manage");
  assert.equal(await level("root"), "manage");
  // Editing the files of the workspace does not let anyone schedule.
  assert.equal(await level("ana"), "read");
  assert.equal(await level("eva"), "read", "una organización dentro también lo ve");
  assert.equal(await level("fuera"), undefined);
  await refused(createEvent(sql, who("ana"), input(id)), /Solo puedes ver/);
  await refused(createEvent(sql, who("fuera"), input(id)), /no existe/);

  await setCalendarShare(sql, "jefa", id, { kind: "user", id: "ana", access: "edit" });
  assert.equal(await level("ana"), "edit");
  assert.equal(await level("luis"), "read");
  await refused(setCalendarShare(sql, "ana", id, { kind: "user", id: "luis", access: "edit" }));
  await refused(calendarShares(sql, "ana", id));
  await setCalendarShare(sql, "jefa", id, { kind: "org", id: "sub", access: "edit" });
  assert.equal(await level("eva"), "edit");
  assert.equal(await level("luis"), "read", "la de dentro no da permiso a la de fuera");

  const event = await createEvent(sql, who("ana"), input(id, { title: "Junta" }));
  const [seen] = await read(id, "2026-03-02", "2026-03-03");
  assert.deepEqual([seen!.title, seen!.author], ["Junta", "Ana"]);
  await setCalendarShare(sql, "jefa", id, { kind: "user", id: "ana", access: null });
  await refused(
    deleteEvent(sql, who("ana"), { id: event, occurrence: null, scope: "all", version: 1 }),
    /Solo puedes ver/,
  );
  await refused(readEvent(sql, "fuera", event, null), /ya no existe/);
  await refused(deleteCalendar(sql, "jefa", id));
  await refused(leaveCalendarAndRead("jefa", id));
  await setCalendarShare(sql, "jefa", id, { kind: "org", id: "sub", access: null });
});
/** Leaving the organization's only hides it: it can still be read. */
async function leaveCalendarAndRead(user: string, id: string) {
  await leaveCalendar(sql, user, id);
  const found = (await listCalendars(sql, user)).find((one) => one.id === id);
  assert.equal(found?.shown, false);
  await setPreference(sql, user, id, { shown: true });
  throw new CalendarError("sigue ahí");
}

test("un administrador ve los de todas, apagados los que no son de su organización", async () => {
  const otra = await orgCalendar("otra");
  assert.equal((await listCalendars(sql, "root")).find((one) => one.id === otra)?.shown, false);
  assert.equal((await calendarFor(sql, "root", otra, "manage")).level, "manage");
  assert.ok(!(await listCalendars(sql, "jefa")).some((one) => one.id === otra));
});

test("un permiso de administrador del espacio caducado ya no administra", async () => {
  const id = await orgCalendar();
  await query("update share_grant set expires_at = $1 where user_id = 'jefa'", [Date.now() - 1]);
  await refused(calendarFor(sql, "jefa", id, "manage"));
  await query("update share_grant set expires_at = null where user_id = 'jefa'");
  await calendarFor(sql, "jefa", id, "manage");
});

test("compartir uno personal con personas y organizaciones, y salirse", async () => {
  const id = await fresh();
  await createEvent(sql, who("ana"), input(id));
  await refused(calendarFor(sql, "luis", id, "read"));
  await setCalendarShare(sql, "ana", id, { kind: "user", id: "luis", access: "read" });
  const shared = (await listCalendars(sql, "luis")).find((one) => one.id === id)!;
  assert.deepEqual([shared.kind, shared.ownerName, shared.level], ["shared", "Ana", "read"]);
  await refused(createEvent(sql, who("luis"), input(id)));
  await setCalendarShare(sql, "ana", id, { kind: "user", id: "luis", access: "edit" });
  await createEvent(sql, who("luis"), input(id, { title: "De Luis" }));
  assert.equal((await read(id, "2026-03-02", "2026-03-03")).length, 2);
  await refused(calendarFor(sql, "luis", id, "manage"));
  // Neither the inner account of a workspace nor somebody made up.
  for (const nobody of ["ws", "nadie"])
    await refused(setCalendarShare(sql, "ana", id, { kind: "user", id: nobody, access: "read" }));
  await setCalendarShare(sql, "ana", id, { kind: "org", id: "org", access: "read" });
  assert.equal((await calendarFor(sql, "eva", id, "read")).level, "read");
  assert.deepEqual(
    (await calendarShares(sql, "ana", id)).map((one) => [one.kind, one.name, one.access]),
    [
      ["org", "Dirección", "read"],
      ["user", "Luis", "edit"],
    ],
  );
  await leaveCalendar(sql, "luis", id);
  const left = (await listCalendars(sql, "luis")).find((one) => one.id === id)!;
  assert.deepEqual([left.level, left.shown], ["read", false], "aún lo tiene por su organización");
  await setCalendarShare(sql, "ana", id, { kind: "org", id: "org", access: null });
  await refused(calendarFor(sql, "luis", id, "read"));
});

test("buscar con quién compartir no enseña a todos", async () => {
  assert.deepEqual(await searchSubjects(sql, "ana", "l"), []);
  assert.deepEqual(await searchSubjects(sql, "ana", "%%"), []);
  assert.deepEqual(
    (await searchSubjects(sql, "ana", "lui")).map((one) => one.id),
    ["luis"],
  );
  assert.deepEqual(await searchSubjects(sql, "ana", "cuenta interna"), []);
});

test("una serie: cambiar un día, ese y los siguientes, o todos", async () => {
  const id = await fresh();
  const event = await createEvent(sql, who("ana"), input(id, { rule: "FREQ=DAILY;COUNT=10" }));
  const at = async (day: string) =>
    (
      await read(id, day, `${day.slice(0, 8)}${String(Number(day.slice(8)) + 1).padStart(2, "0")}`)
    )[0];

  // One day, moved to the evening.
  const day4 = (await at("2026-03-04"))!;
  await updateEvent(
    sql,
    who("ana"),
    { id: event, occurrence: "2026-03-04", scope: "one", version: day4.version },
    input(id, { title: "Tarde", start: utc("2026-03-04T18:00"), end: utc("2026-03-04T19:00") }),
  );
  let all = await read(id, "2026-03-01", "2026-04-01");
  assert.equal(all.length, 10);
  assert.deepEqual(
    all.filter((one) => one.title === "Tarde").map((one) => [one.startDate, one.changed]),
    [["2026-03-04", true]],
  );

  // From the 8th on, another title: the count is shared out.
  const day8 = (await at("2026-03-08"))!;
  await updateEvent(
    sql,
    who("ana"),
    { id: event, occurrence: "2026-03-08", scope: "following", version: day8.version },
    input(id, {
      title: "Nueva",
      start: utc("2026-03-08T09:00"),
      end: utc("2026-03-08T10:00"),
      rule: "FREQ=DAILY;COUNT=10",
    }),
  );
  all = await read(id, "2026-03-01", "2026-04-01");
  assert.equal(all.length, 10);
  assert.deepEqual(days(all.filter((one) => one.title === "Nueva")), [
    "2026-03-08",
    "2026-03-09",
    "2026-03-10",
    "2026-03-11",
  ]);

  // All of the first series, from its 3rd day, half an hour later: the changed day stays.
  const day3 = (await at("2026-03-03"))!;
  await updateEvent(
    sql,
    who("ana"),
    { id: event, occurrence: "2026-03-03", scope: "all", version: day3.version },
    input(id, {
      start: utc("2026-03-03T09:30"),
      end: utc("2026-03-03T10:30"),
      rule: day3.rule,
    }),
  );
  all = (await read(id, "2026-03-01", "2026-03-08")).filter((one) => one.title !== "Nueva");
  assert.equal(all.length, 6);
  assert.equal(all[0]!.start, utc("2026-03-02T09:30"));
  assert.equal(all.filter((one) => one.title === "Tarde").length, 1);

  // Deleting: one day, then the rest, then what is left.
  const remove = async (day: string, scope: "one" | "following" | "all") => {
    const seen = (await at(day))!;
    await deleteEvent(sql, who("ana"), {
      id: event,
      occurrence: day,
      scope,
      version: seen.version,
    });
  };
  await remove("2026-03-03", "one");
  await remove("2026-03-06", "following");
  assert.deepEqual(days(await read(id, "2026-03-01", "2026-03-08")), [
    "2026-03-02",
    "2026-03-04",
    "2026-03-05",
  ]);
  await remove("2026-03-05", "all");
  assert.deepEqual(days(await read(id, "2026-03-01", "2026-03-08")), []);
});

test("mover toda una serie semanal a otro día la lleva a ese día", async () => {
  const id = await fresh();
  const event = await createEvent(
    sql,
    who("ana"),
    input(id, { rule: "FREQ=WEEKLY;BYDAY=MO", startDate: "2026-03-02" }),
  );
  await updateEvent(
    sql,
    who("ana"),
    { id: event, occurrence: "2026-03-16", scope: "all", version: 1 },
    input(id, {
      rule: "FREQ=WEEKLY;BYDAY=MO",
      start: utc("2026-03-17T09:00"),
      end: utc("2026-03-17T10:00"),
    }),
  );
  assert.deepEqual(days(await read(id, "2026-03-01", "2026-03-25")), [
    "2026-03-03",
    "2026-03-10",
    "2026-03-17",
    "2026-03-24",
  ]);
});

test("la hora de una serie se mantiene cuando cambia el reloj", async () => {
  const id = await fresh();
  await createEvent(
    sql,
    who("ana"),
    input(id, {
      timeZone: "Europe/Madrid",
      start: utc("2026-03-28T08:00"),
      end: utc("2026-03-28T09:00"),
      rule: "FREQ=DAILY",
    }),
  );
  assert.deepEqual(
    (await read(id, "2026-03-28", "2026-03-30")).map((one) => new Date(one.start).toISOString()),
    ["2026-03-28T08:00:00.000Z", "2026-03-29T07:00:00.000Z"],
  );
});

test("dos cambios a la vez: solo entra uno, y el otro lo sabe", async () => {
  const id = await fresh();
  const event = await createEvent(sql, who("ana"), input(id, { rule: "FREQ=DAILY" }));
  for (const scope of ["one", "following", "all"] as const) {
    const version = (await readEvent(sql, "ana", event, null)).version;
    const results = await Promise.allSettled(
      ["A", "B", "C"].map((title) =>
        updateEvent(
          sql,
          who("ana"),
          { id: event, occurrence: "2026-03-05", scope, version },
          input(id, {
            title,
            start: utc("2026-03-05T09:00"),
            end: utc("2026-03-05T10:00"),
            rule: "FREQ=DAILY",
          }),
        ),
      ),
    );
    assert.equal(results.filter((one) => one.status === "fulfilled").length, 1, scope);
    if (scope === "one")
      await query("update calendar_event set excluded = '' where id = $1", [event]);
    if (scope === "following")
      await query("update calendar_event set rule = 'FREQ=DAILY' where id = $1", [event]);
  }
});

test("los de todo el día, los largos y los de fuera del rango", async () => {
  const id = await fresh();
  const allDay = (startDate: string, endDate: string, title: string) =>
    createEvent(sql, who("ana"), input(id, { allDay: true, startDate, endDate, title }));
  await allDay("2026-05-04", "2026-05-05", "Un día");
  await allDay("2026-01-01", "2026-12-31", "Casi un año");
  await allDay("2026-05-10", "2026-05-12", "Otro");
  assert.deepEqual((await read(id, "2026-05-04", "2026-05-05")).map((one) => one.title).sort(), [
    "Casi un año",
    "Un día",
  ]);
  assert.deepEqual((await read(id, "2026-05-11", "2026-05-12")).map((one) => one.title).sort(), [
    "Casi un año",
    "Otro",
  ]);
  assert.deepEqual((await read(id, "2027-05-11", "2027-05-12")).length, 0);
});

test("solo el asunto es obligatorio; lo imposible se rechaza", async () => {
  const id = await fresh();
  await createEvent(sql, who("ana"), input(id));
  const bad: [Partial<EventInput>, RegExp][] = [
    [{ title: "   " }, /asunto/],
    [{ end: utc("2026-03-01T10:00") }, /antes de empezar/],
    [{ start: Number.NaN }, /fechas/],
    [{ start: 9e15, end: 9e15 }, /fechas/],
    [{ allDay: true, startDate: "2026-02-30", endDate: "2026-03-03" }, /fechas/],
    [{ allDay: true, startDate: "2026-03-03", endDate: "2026-03-03" }, /fechas/],
    [{ timeZone: "Marte/Olimpo" }, /zona/],
    [{ rule: "FREQ=SECONDLY" }, /repetición/],
    [{ rule: "FREQ=DAILY;UNTIL=20200101" }, /repetición/],
    [{ end: utc("2036-03-02T10:00") }, /tres años/],
  ];
  for (const [change, text] of bad)
    await refused(createEvent(sql, who("ana"), input(id, change)), text);
  assert.equal((await read(id, "2026-01-01", "2026-12-31")).length, 1);
});

test("recordatorios: hechos de uno en uno, también los que se repiten", async () => {
  const id = await fresh();
  const event = await createEvent(
    sql,
    who("ana"),
    input(id, { kind: "reminder", rule: "FREQ=DAILY;COUNT=3", alertMinutes: 0 }),
  );
  await markDone(sql, who("ana"), { id: event, occurrence: "2026-03-03", version: 1 }, true);
  const seen = await read(id, "2026-03-01", "2026-03-10");
  assert.deepEqual(
    seen.map((one) => [one.startDate, one.done, one.start === one.end]),
    [
      ["2026-03-02", false, true],
      ["2026-03-03", true, true],
      ["2026-03-04", false, true],
    ],
  );
  const single = seen[1]!;
  await markDone(
    sql,
    who("ana"),
    { id: single.id, occurrence: null, version: single.version },
    false,
  );
  assert.ok((await read(id, "2026-03-01", "2026-03-10")).every((one) => !one.done));
  const plain = await createEvent(sql, who("ana"), input(id));
  await refused(markDone(sql, who("ana"), { id: plain, occurrence: null, version: 1 }, true));
});

test("el próximo aviso se calcula, también en una serie", async () => {
  const id = await fresh();
  const start = Math.floor(Date.now() / 60_000) * 60_000 - 3 * 86_400_000 + 3_600_000;
  const event = await createEvent(
    sql,
    who("ana"),
    input(id, { start, end: start + 1, rule: "FREQ=DAILY", alertMinutes: 10, alertMail: true }),
  );
  const next = async () =>
    Number(
      (
        (await query("select next_alert_at from calendar_event where id = $1", [event]))[0] as {
          next_alert_at: unknown;
        }
      ).next_alert_at,
    );
  assert.equal(await next(), start + 3 * 86_400_000 - 600_000);
});

test("avisos por correo: uno por día, a quien lo escribió, y nunca dos veces", async () => {
  const id = await fresh();
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const start = now + 10 * 60_000;
  const alert = { start, end: start, alertMinutes: 10, alertMail: true };
  await createEvent(
    sql,
    who("ana"),
    input(id, { ...alert, start: start + 60_000, end: start + 60_000, title: "Luego" }),
  );
  await query(
    `update calendar_event set start_at = start_at, next_alert_at = $1 where calendar_id = $2`,
    [now, id],
  );
  await query(`update calendar_event set start_at = $1, end_at = $1 where calendar_id = $2`, [
    start,
    id,
  ]);
  await query(`insert into app_profile values ('ana', 'ana@test', 'es')
    on conflict do nothing`);
  const told: string[] = [];
  const pass = () =>
    flushAlerts(sql, async (mail) => void told.push(`${mail.to} ${mail.event.title}`), now + 1000);
  const [one, two] = await Promise.all([pass(), pass()]);
  assert.equal(one! + two!, 1);
  assert.equal(await pass(), 0);
  assert.deepEqual(told, ["ana@test Luego"]);
});

test("los avisos de la ventana: solo de lo que se muestra", async () => {
  const id = await fresh();
  const now = Date.now();
  const start = now + 20 * 60_000;
  await createEvent(sql, who("ana"), input(id, { start, end: start, alertMinutes: 15 }));
  const mine = async () =>
    (await alertsBetween(sql, "ana", now, now + 10 * 60_000)).filter(
      (one) => one.event.calendarId === id,
    );
  assert.equal((await mine()).length, 1);
  await setPreference(sql, "ana", id, { shown: false });
  assert.equal((await mine()).length, 0);
});

test("buscar: solo en los calendarios dados, y sin comodines", async () => {
  const id = await fresh();
  const other = await fresh("luis");
  await createEvent(sql, who("ana"), input(id, { title: "Dentista 100%" }));
  await createEvent(sql, who("luis"), input(other, { title: "Dentista de Luis" }));
  assert.deepEqual(
    (await searchEvents(sql, [id], "dentista")).map((one) => one.title),
    ["Dentista 100%"],
  );
  assert.equal((await searchEvents(sql, [id], "%%")).length, 0);
  assert.equal((await searchEvents(sql, [id], "100%")).length, 1);
});

test("borrar a una persona borra lo suyo y deja su nombre en lo de la organización", async () => {
  const id = await orgCalendar();
  await setCalendarShare(sql, "jefa", id, { kind: "user", id: "luis", access: "edit" });
  await createEvent(sql, who("luis"), input(id, { title: "Quedó" }));
  await query(`delete from "user" where id = 'luis'`);
  const seen = (await read(id, "2026-03-02", "2026-03-03")).find((one) => one.title === "Quedó")!;
  assert.equal(seen.author, "luis");
  assert.equal((await query("select 1 from calendar where owner_id = 'luis'")).length, 0);
  assert.equal((await query("select 1 from calendar_user_grant where user_id = 'luis'")).length, 0);
});
