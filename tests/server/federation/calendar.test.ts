import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asksFor,
  calendarAnswer,
  calendarAnswerOf,
  calendarQuestion,
  outsideId,
  readOutsideId,
} from "../../../src/domain/federation/calendars.ts";
import { guestRole } from "../../../src/domain/federation/guests.ts";
import {
  calendarsOf,
  createCalendar,
  deleteCalendar,
  setCalendarShare,
} from "../../../src/server/calendar.ts";
import { createEvent, readEvents, updateEvent } from "../../../src/server/calendar-events.ts";
import { calendarDoor, type CalendarParts } from "../../../src/server/federation/calendar-door.ts";
import { readIdentity } from "../../../src/server/federation/identity.ts";
import {
  invite,
  invitePlaces,
  shownInvitations,
  withdrawInvitation,
} from "../../../src/server/federation/invitations.ts";
import { listenPlaces, setListening } from "../../../src/server/federation/listening.ts";
import { openReference, remoteShares } from "../../../src/server/federation/references.ts";
import { giveSearchPass, type PassKind } from "../../../src/server/federation/search.ts";
import { decideGuest } from "../../../src/server/federation/visits.ts";
import { actor, effects, heard, rung } from "./bench.ts";
import { comes, journey, pair, person, type Place, told, visit, type Who } from "./people-bench.ts";

/** Calendars between instances (docs/FEDERATION-TOGETHER-DESIGN.md, 6), without screens. */

process.env.FEDERATION_MODE = "node";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Beatriz, of the host, with a calendar; and the calendar for the people of the other one. */
async function owner(host: Place, home: Place) {
  const { sql } = host.at;
  await sql`insert into app_role (id, name) values ('plans', 'Agenda') on conflict do nothing`;
  for (const key of ["calendar.use", "federation.share"])
    await sql`
      insert into app_permission (key, label, description, area) values (${key}, 'x', 'x', 'x')
      on conflict do nothing
    `;
  await sql`
    insert into app_role (id, name) values (${guestRole(home.id)}, 'x') on conflict do nothing
  `;
  for (const [role, key] of [
    [guestRole(home.id), "calendar.use"],
    ["plans", "calendar.use"],
    ["plans", "federation.share"],
  ])
    await sql`
      insert into app_role_permission (role_id, permission_key) values (${role}, ${key})
      on conflict do nothing
    `;
  const id = `host-${crypto.randomUUID().slice(0, 8)}`;
  await sql`
    insert into "user" (id, name, email, "emailVerified")
    values (${id}, 'Beatriz Soler', ${`${id}@x.test`}, true)
  `;
  await sql`insert into app_user_role (user_id, role_id, login_name) values (${id}, 'plans', ${id})`;
  const calendar = await createCalendar(sql, id, { name: "Guardias", color: "#3b82f6" });
  return { id, name: "Beatriz Soler", calendar };
}
const write = (host: Place, who: { id: string; name: string; calendar: string }, more: object) =>
  createEvent(host.at.sql, who, {
    calendarId: who.calendar,
    kind: "event",
    title: "Guardia",
    description: "marca-de-la-descripcion",
    location: "Planta 2",
    allDay: false,
    start: Date.UTC(2027, 0, 11, 9),
    end: Date.UTC(2027, 0, 11, 10),
    startDate: "2027-01-11",
    endDate: "2027-01-12",
    timeZone: "America/Lima",
    rule: null,
    alertMinutes: null,
    alertMail: false,
    ...more,
  });
/** The same as server/visits.ts, that looks at the permission too. */
const parts: CalendarParts = {
  count: async () => null,
  look: async (sql, userId, { from, to }) => {
    const found = await calendarsOf(sql, userId);
    const ids = found.map((one) => one.id);
    const { events, more } = await readEvents(sql, ids, from, to);
    return calendarAnswerOf(found, events, more);
  },
};
async function pass(home: Place, host: Place, who: Who, kind: PassKind = "calendar") {
  const self = (await readIdentity(home.at.sql, home.at.dir)) as never;
  return giveSearchPass(home.at.sql, self, who, host.id, Date.now(), kind);
}
async function look(home: Place, host: Place, token: string, body: object = {}) {
  const answer = await calendarDoor(
    new Request(`${host.url}/api/federation/calendar`, {
      method: "POST",
      headers: { origin: home.url, authorization: `Bearer ${token}` },
      body: JSON.stringify({ from: Date.UTC(2027, 0, 1), to: Date.UTC(2027, 1, 1), ...body }),
    }),
    crypto.randomUUID(),
    async () => host.at.sql,
    { ...parts, dir: host.at.dir },
  );
  const text = await answer.text();
  return { status: answer.status, text, body: JSON.parse(text) };
}
const items = async (home: Place, who: Who) =>
  (await remoteShares(home.at.sql, who.id)).flatMap((one) => one.items);
const deliver = async (home: Place, host: Place) => {
  for (const place of [host, home, host]) await told(place);
};
const grants = (host: Place) =>
  host.at.sql<{ user_id: string; access: string }>`
    select user_id, access from calendar_user_grant
  `;

test("lo que se cuenta de un evento cabe, y no lleva su descripción", () => {
  const events = Array.from({ length: 600 }, (_, n) => ({
    id: `e-${n}`,
    occurrence: null,
    calendarId: n === 0 ? "otro" : "c",
    kind: "event" as const,
    title: "ñ".repeat(500),
    description: "marca",
    location: "",
    allDay: false,
    start: n,
    end: n + 1,
    startDate: "2027-01-01",
    endDate: "2027-01-02",
    rule: null,
    changed: false,
    done: false,
  }));
  const calendars = [{ id: "c", name: "x".repeat(300), ownerName: "", color: "" }];
  const answer = calendarAnswerOf(calendars, events, false);
  const text = JSON.stringify(calendarAnswer.parse(answer));
  assert.ok(new TextEncoder().encode(text).length <= 64 * 1024);
  assert.equal(answer.more, true);
  assert.equal(text.includes("marca"), false);
  assert.equal(answer.events[0]!.id, "e-1", "of a calendar that is not told, nothing");
  const short = events.map((one) => ({ ...one, title: "a" }));
  assert.equal(calendarAnswerOf(calendars, short.slice(0, 9), false).more, false);

  const year = asksFor(0, 366 * DAY);
  assert.equal(year.length, 6);
  assert.ok(year.every((one) => calendarQuestion.safeParse(one).success));
  assert.deepEqual([year[0]!.from, year.at(-1)!.to], [0, 366 * DAY]);
  assert.equal(calendarQuestion.safeParse({ from: 0, to: 70 * DAY }).success, false);
  assert.equal(calendarQuestion.safeParse({ from: 5, to: 5 }).success, false);

  const instance = crypto.randomUUID();
  const kept = { instanceId: instance, calendarId: "own-ab:c" };
  assert.deepEqual(readOutsideId(outsideId(instance, "own-ab:c")), kept);
  assert.equal(readOutsideId("own-x"), null);
});

test("se ven en casa cuando se elige, cambian con los de allí y nada se queda", async () => {
  const { home, host } = await pair("ca");
  const beatriz = await owner(host, home);
  const who = await person(home);
  const guest = await visit(home, host, who);
  await setCalendarShare(host.at.sql, beatriz.id, beatriz.calendar, {
    kind: "user",
    id: guest,
    access: "read",
  });
  const id = await write(host, beatriz, {});
  await write(host, beatriz, {
    title: "Festivo",
    allDay: true,
    startDate: "2027-01-20",
    endDate: "2027-01-21",
  });
  await write(host, beatriz, { title: "Reunión", rule: "FREQ=WEEKLY;BYDAY=MO" });

  const [place] = await listenPlaces(home.at.sql, who.id, "calendar");
  assert.equal(place!.on, false, "off at first");
  assert.equal((await pass(home, host, who)).ok, false);
  assert.deepEqual(await setListening(home.at.sql, who.id, host.id, true, "calendar"), {
    ok: true,
  });
  assert.equal((await pass(home, host, who, "news")).ok, false, "hearing is chosen apart");
  const given = await pass(home, host, who);
  assert.ok(given.ok);
  const first = await look(home, host, given.pass);
  assert.equal(first.status, 200);
  const answer = calendarAnswer.parse(first.body);
  assert.deepEqual(
    answer.calendars.map(({ name, owner }) => [name, owner]),
    [["Guardias", "Beatriz Soler"]],
    "none is made there for whoever only looks",
  );
  const named = (title: string) => answer.events.filter((one) => one.title === title);
  assert.deepEqual(
    [named("Guardia").length, named("Festivo").length, named("Reunión").length],
    [1, 1, 3],
  );
  const [day] = named("Festivo");
  assert.deepEqual([day!.allDay, day!.startDate, day!.endDate], [true, "2027-01-20", "2027-01-21"]);
  assert.ok(named("Reunión").every((one) => one.repeats));
  assert.equal(first.text.includes("marca-de-la-descripcion"), false);

  // Another kind of pass does not serve, nor too many days.
  const search = await pass(home, host, who, "search");
  assert.ok(search.ok);
  assert.equal((await look(home, host, search.pass)).status, 403);
  assert.equal((await look(home, host, given.pass, { to: Date.UTC(2028, 0, 1) })).status, 400);

  const [row] = await host.at.sql<{ version: number }>`
    select version from calendar_event where id = ${id}
  `;
  await updateEvent(
    host.at.sql,
    beatriz,
    { id, occurrence: null, scope: "all", version: Number(row!.version) },
    {
      calendarId: beatriz.calendar,
      kind: "event",
      title: "Guardia cambiada",
      description: "",
      location: "",
      allDay: false,
      start: Date.UTC(2027, 0, 12, 9),
      end: Date.UTC(2027, 0, 12, 10),
      startDate: "2027-01-12",
      endDate: "2027-01-13",
      timeZone: "America/Lima",
      rule: null,
      alertMinutes: null,
      alertMail: false,
    },
  );
  assert.ok((await look(home, host, given.pass)).text.includes("Guardia cambiada"));

  await setCalendarShare(host.at.sql, beatriz.id, beatriz.calendar, {
    kind: "user",
    id: guest,
    access: null,
  });
  assert.deepEqual((await look(home, host, given.pass)).body, {
    calendars: [],
    events: [],
    more: false,
  });

  // Written down once a day at each side, and never what was seen.
  for (const [at, operation] of [
    [home, "calendar.pass"],
    [host, "calendar.answer"],
  ] as const) {
    const rows = await at.at.sql`select * from federation_event where operation = ${operation}`;
    assert.equal(rows.length, 1, operation);
    assert.equal(/Guardia|Festivo/.test(JSON.stringify(rows)), false);
  }
  await decideGuest(host.at.sql, actor, (await guestId(host))!, "closed", effects);
  assert.equal((await look(home, host, given.pass)).status, 403);
  await setListening(home.at.sql, who.id, host.id, false, "calendar");
  assert.equal((await pass(home, host, who)).ok, false);
});
const guestId = async (host: Place) =>
  (await host.at.sql<{ id: string }>`select id from federation_guest`)[0]?.id;

test("a quien nunca vino se le comparte, lo recoge al entrar y se le retira", async () => {
  const { home, host } = await pair("cb");
  const beatriz = await owner(host, home);
  const who = await person(home);
  const share = (login: string, access: "read" | "edit" = "read") =>
    invite(host.at.sql, beatriz, {
      instanceId: home.id,
      login,
      calendar: { id: beatriz.calendar, access },
    });
  assert.equal((await invitePlaces(host.at.sql, "calendar"))[0]!.state, "ready");
  assert.deepEqual(await share(who.login, "edit"), await share("nadie"));
  // An invitation to talk to the same person is another thing.
  await host.at.sql`
    insert into app_role_permission (role_id, permission_key)
    select r, 'chat.use' from unnest(array['plans', ${guestRole(home.id)}::text]) r
  `;
  assert.deepEqual(await invite(host.at.sql, beatriz, { instanceId: home.id, login: who.login }), {
    ok: true,
  });
  const of = { calendarId: beatriz.calendar };
  assert.equal((await shownInvitations(host.at.sql, of)).length, 2);
  assert.equal((await shownInvitations(host.at.sql, { userId: beatriz.id })).length, 1);

  heard.length = 0;
  await deliver(home, host);
  assert.equal(heard.join().includes("Guardias"), false, "the Hub does not read its name");
  const mine = await items(home, who);
  assert.deepEqual(mine.map((one) => [one.kind, one.title]).sort(), [
    ["calendar", "Guardias"],
    ["chat", ""],
  ]);
  assert.ok(rung.some((one) => one.kind === "calendar" && one.userId === who.id));
  const offer = mine.find((one) => one.kind === "calendar")!.id;
  const left = await openReference(home.at.sql, { instanceId: home.id }, who.id, host.id, offer);
  assert.ok(left.ok);
  assert.deepEqual(await grants(host), [], "nothing before they come");

  const arrival = (await comes(host, await journey(home, host, who, undefined, { offer }))) as {
    userId: string;
    open: unknown;
  };
  assert.deepEqual(arrival.open, { calendar: beatriz.calendar });
  assert.deepEqual(await grants(host), [{ user_id: arrival.userId, access: "edit" }]);
  const day = { id: beatriz.calendar, day: "2027-01-11" };
  const again = (await comes(
    host,
    await journey(home, host, who, undefined, { calendar: day }),
  )) as { open: unknown };
  assert.deepEqual(again.open, { calendar: day.id, day: day.day });
  await deliver(home, host);
  assert.equal((await items(home, who)).filter((one) => one.kind === "calendar").length, 1);

  // Taken away as always, and their instance hears it.
  await setCalendarShare(host.at.sql, beatriz.id, beatriz.calendar, {
    kind: "user",
    id: arrival.userId,
    access: null,
  });
  await deliver(home, host);
  assert.deepEqual(
    (await items(home, who)).map((one) => one.kind),
    ["chat"],
  );
  const lost = (await comes(
    host,
    await journey(home, host, who, undefined, { calendar: day }),
  )) as { open: unknown };
  assert.equal(lost.open, null);

  // Whoever manages the calendar takes back what another one sent, and nobody else.
  const [waits] = await shownInvitations(host.at.sql, of);
  const other = { id: "x", name: "x" };
  assert.equal((await withdrawInvitation(host.at.sql, other, waits!.id)).ok, false);
  assert.deepEqual(await withdrawInvitation(host.at.sql, other, waits!.id, beatriz.calendar), {
    ok: true,
  });
});

test("lo dado a quien ya venía se le cuenta en casa, mientras pueda usarlo", async () => {
  const { home, host } = await pair("cc");
  const beatriz = await owner(host, home);
  const who = await person(home);
  const guest = await visit(home, host, who);
  const { sql } = host.at;
  await setCalendarShare(sql, beatriz.id, beatriz.calendar, {
    kind: "user",
    id: guest,
    access: "read",
  });
  await deliver(home, host);
  await deliver(home, host);
  const [one, ...rest] = await items(home, who);
  assert.deepEqual([one!.kind, one!.title, rest.length], ["calendar", "Guardias", 0]);

  // An invitation to who has it already does not make two of it, nor gives less.
  await setCalendarShare(sql, beatriz.id, beatriz.calendar, {
    kind: "user",
    id: guest,
    access: "edit",
  });
  await invite(sql, beatriz, {
    instanceId: home.id,
    login: who.login,
    calendar: { id: beatriz.calendar, access: "read" },
  });
  await deliver(home, host);
  await comes(host, await journey(home, host, who));
  await deliver(home, host);
  assert.equal((await items(home, who)).length, 1);
  assert.equal((await grants(host))[0]!.access, "edit");

  const role = guestRole(home.id);
  await sql`delete from app_role_permission where role_id = ${role} and permission_key = 'calendar.use'`;
  await deliver(home, host);
  assert.deepEqual(await items(home, who), []);
  assert.equal((await invitePlaces(sql, "calendar"))[0]!.state, "role");
  await sql`insert into app_role_permission (role_id, permission_key) values (${role}, 'calendar.use')`;
  await deliver(home, host);
  assert.equal((await items(home, who)).length, 1);

  await createCalendar(sql, beatriz.id, { name: "Otro", color: "" });
  await deleteCalendar(sql, beatriz.id, beatriz.calendar);
  await deliver(home, host);
  assert.deepEqual(await items(home, who), []);
});

test("sin el permiso, o con una instancia de antes, no sale nada", async () => {
  const { home, host } = await pair("cd");
  const beatriz = await owner(host, home);
  const who = await person(home);
  const { sql } = host.at;
  const share = () =>
    invite(sql, beatriz, {
      instanceId: home.id,
      login: who.login,
      calendar: { id: beatriz.calendar, access: "read" },
    });
  await share();
  await deliver(home, host);
  assert.equal((await items(home, who)).length, 1);
  await sql`
    delete from app_role_permission where role_id = 'plans' and permission_key = 'federation.share'
  `;
  await comes(host, await journey(home, host, who));
  assert.deepEqual(await grants(host), []);
  await deliver(home, host);
  assert.deepEqual(await items(home, who), []);
  assert.equal((await shownInvitations(sql, { calendarId: beatriz.calendar }))[0]!.state, "ended");

  await sql`update federation_peer set calendars = false`;
  await home.at.sql`update federation_peer set calendars = false`;
  assert.equal((await invitePlaces(sql, "calendar"))[0]!.state, "update");
  assert.equal((await invitePlaces(sql))[0]!.state, "role", "the chat goes on by itself");
  assert.equal((await share()).ok, false);
  assert.deepEqual(await listenPlaces(home.at.sql, who.id, "calendar"), []);
});
