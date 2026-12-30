import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** Calendario, Chat, API REST, Asistentes and WebDAV off, and on again (docs/MODULES-DESIGN.md). */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";

let door: typeof import("../../src/server/modules.ts");
let profiles: typeof import("../../src/server/profile.ts");
let notices: typeof import("../../src/server/notices.ts");
let forget: () => void;

const turn = async (id: string, on: boolean) => {
  await sql`update app_plugin set enabled = ${on} where id = ${id}`;
  forget();
};
const KEYS: Record<string, string> = {
  calendario: "calendar.use",
  chat: "chat.use",
  api: "api.use",
  asistentes: "mcp.use",
  webdav: "webdav.use",
};

before(async () => {
  door = (await loadFunctions("modules.ts")) as never;
  profiles = (await loadFunctions("profile.ts")) as never;
  notices = (await loadFunctions("notices.ts")) as never;
  forget = ((await loadFunctions("extensions.ts")) as any).forgetExtensionChoice;
  await person("root", "admin");
  await sql`insert into app_admin (user_id, login_name) values ('root', 'root')`;
  await person("ana", "miembro");
});
beforeEach(async () => {
  await sql`update app_plugin set enabled = true`;
  forget();
});
after(() => closeDatabase());

test("off is off for everybody, the owner of the installation too, and comes back", async () => {
  const { readUserProfile, readPermissionGrants, allows } = profiles;
  const both = async (who: string) => [
    await readUserProfile(sql, who),
    await readPermissionGrants(sql, who),
  ];
  for (const [id, key] of Object.entries(KEYS)) {
    for (const who of ["root", "ana"])
      for (const one of await both(who)) assert.ok(allows(one, key));
    await turn(id, false);
    for (const who of ["root", "ana"])
      for (const one of await both(who)) {
        assert.equal(allows(one, key), false, `${who} ${key}`);
        assert.ok(!one.permissions.includes(key));
        assert.deepEqual(one.off, [key]);
        // Only that one.
        assert.ok(allows(one, "notes.read"));
      }
    await turn(id, true);
  }
  // The role is as it was: nothing was written.
  const [{ n }] = (await sql`select count(*)::int as n from app_role_permission
    where role_id = 'miembro' and permission_key = any(string_to_array(${Object.values(KEYS).join()}, ','))`) as any;
  assert.equal(n, 5);
});

test("what a role never had is not said to be off", async () => {
  await sql`insert into app_role (id, name) values ('lee', 'Lee')`;
  await sql`insert into app_role_permission values ('lee', 'notes.read')`;
  await person("eva", "lee");
  await turn("chat", false);
  assert.deepEqual((await profiles.readUserProfile(sql, "eva")).off, []);
});

test("API off closes all of /api/v1, also what is of other modules; the rest goes on", async () => {
  await turn("api", false);
  for (const path of ["/api/v1/me", "/api/v1/tables/x", "/api/v1/projects/P", "/api/v1/nothing"])
    assert.equal((await door.pathRefusal(path))?.status, 403, path);
  for (const path of ["/api/mcp", "/dav/Personal", "/api/projects/files/x", "/api/live"])
    assert.equal(await door.pathRefusal(path), null, path);
});

test("Asistentes off closes those of here and those of other instances", async () => {
  await turn("asistentes", false);
  for (const path of ["/api/mcp", "/api/federation/mcp"])
    assert.equal((await door.pathRefusal(path))?.status, 403, path);
  for (const path of ["/api/federation/news", "/api/v1/me"])
    assert.equal(await door.pathRefusal(path), null, path);
});

test("the chat off: its connection stays, for the bell, and its files are not opened", async () => {
  await turn("chat", false);
  for (const path of ["/api/live", "/api/chat/stream"])
    assert.equal(await door.pathRefusal(path), null, path);
  assert.equal((await door.pathRefusal("/api/chat/files/x"))?.status, 403);
});

test("tokens: only for what is on, seen and revoked always, and no role gains them", async () => {
  const tokens = await loadFunctions("api-tokens.functions.ts");
  const make = (as: string, surfaces?: string[]) =>
    tokens.createApiToken!({ as, data: { name: "t", ...(surfaces ? { surfaces } : {}) } });
  assert.deepEqual((await make("ana")).row.surfaces, ["rest", "mcp", "webdav"]);
  await turn("api", false);
  const less = await make("ana");
  assert.deepEqual(less.row.surfaces, ["mcp", "webdav"]);
  assert.equal((await make("ana", ["rest"])).ok, false);
  await turn("asistentes", false);
  await turn("webdav", false);
  assert.equal((await make("ana")).ok, false);
  assert.equal((await tokens.myApiTokens!({ as: "ana" })).tokens.length, 2);
  assert.equal((await tokens.revokeApiToken!({ as: "ana", data: { id: less.row.id } })).ok, true);
  assert.equal((await tokens.myApiTokens!({ as: "ana" })).tokens.length, 1);
  // WebDAV alone in the role does not make tokens: a second factor would be got round.
  await sql`update app_plugin set enabled = true`;
  forget();
  await sql`insert into app_role_permission values ('lee', 'webdav.use')`;
  profiles.forgetRoleGrants();
  assert.equal((await make("eva")).ok, false);
});

test("WebDAV: a token gets in with it on, not with it off nor with a role without it", async () => {
  const { davCaller } = (await loadFunctions("dav/auth.ts")) as any;
  const { createToken } = (await loadFunctions("api-tokens.ts")) as any;
  const enter = async (who: string) => {
    const { token } = await createToken(sql, who, "disco", {
      days: 0,
      readOnly: false,
      surfaces: ["webdav"],
    });
    const statuses: number[] = [];
    for (const authorization of [`Basic ${btoa(`${who}:${token}`)}`, `Bearer ${token}`]) {
      const answer = await davCaller(
        new Request("http://x.test/dav/", { method: "PROPFIND", headers: { authorization } }),
      );
      statuses.push(answer instanceof Response ? answer.status : 200);
    }
    return statuses;
  };
  assert.deepEqual(await enter("ana"), [200, 200]);
  await turn("webdav", false);
  assert.deepEqual(await enter("ana"), [403, 403]);
  await turn("webdav", true);
  await sql`delete from app_role_permission where role_id = 'lee' and permission_key = 'webdav.use'`;
  profiles.forgetRoleGrants();
  assert.deepEqual(await enter("eva"), [403, 403]);
});

test("the bell: what is of a module that is off is not shown, counted, made nor lost", async () => {
  const say = (kind: string, title: string) =>
    notices.notice(sql, {
      kind: kind as never,
      actorId: "",
      actor: "Luis",
      title,
      people: ["ana"],
      target: { href: "/" },
    });
  await say("mention", "antes");
  await say("work-due", "tarea");
  await say("comment", "nota");
  const seen = async () => (await notices.listNotices(sql, "ana")).map((one) => one.title).sort();
  assert.equal(await notices.unreadNotices(sql, "ana"), 3);
  await turn("chat", false);
  assert.equal(await notices.unreadNotices(sql, "ana"), 2);
  await say("group", "mientras");
  assert.deepEqual(await seen(), ["nota", "tarea"]);
  await turn("proyectos", false);
  assert.deepEqual(await seen(), ["nota"]);
  // Reading and clearing what is seen leaves the others as they were.
  await notices.readNotices(sql, "ana");
  await notices.clearNotices(sql, "ana");
  assert.deepEqual(await seen(), []);
  await turn("chat", true);
  await turn("proyectos", true);
  assert.deepEqual(await seen(), ["antes", "tarea"]);
  assert.equal(await notices.unreadNotices(sql, "ana"), 2);
});

test("the calendar off: no alert is given, and those that went by are not sent later", async () => {
  const calendars = await loadFunctions("calendar.functions.ts");
  const { createCalendar } = (await loadFunctions("calendar.ts")) as any;
  const { createEvent } = (await loadFunctions("calendar-events.ts")) as any;
  const { mailAlerts } = (await loadFunctions("notify.ts")) as any;
  const calendarId = await createCalendar(sql, "ana", { name: "Mío", color: "" });
  const start = Date.now() + 5 * 60_000;
  const event = await createEvent(
    sql,
    { id: "ana", name: "Ana" },
    {
      calendarId,
      kind: "event",
      title: "Cita",
      description: "",
      location: "",
      allDay: false,
      start,
      end: start + 3_600_000,
      startDate: "",
      endDate: "",
      timeZone: "UTC",
      rule: null,
      alertMinutes: 1,
      alertMail: true,
    },
  );
  const ask = () => calendars.calendarAlerts!({ as: "ana", data: { from: Date.now() } });
  assert.equal((await ask()).alerts.length, 1);
  await turn("calendario", false);
  assert.deepEqual(await ask(), { alerts: [], failures: [] });

  // Its hour comes with the calendar off. The mail has somewhere to go, and nobody there: sending
  // it would be said in the log.
  await sql`insert into app_setting (key, value) values
    ('mail_host', '127.0.0.1'), ('mail_port', '1'), ('mail_from', 'grafito@x.test')
    on conflict (key) do update set value = excluded.value`;
  await sql`update app_profile set contact_email = 'ana@x.test' where user_id = 'ana'`;
  await sql`update calendar_event set next_alert_at = ${Date.now() - 1000}`;
  const said = console.error;
  const failed: unknown[] = [];
  console.error = (part: unknown) => void failed.push(part);
  try {
    await mailAlerts(sql);
    await turn("calendario", true);
    await sql`delete from app_setting where key = 'job:calendar-alerts'`;
    await mailAlerts(sql);
  } finally {
    console.error = said;
  }
  assert.deepEqual(failed, []);
  const [kept] = await sql<{ title: string; next_alert_at: unknown }>`
    select title, next_alert_at from calendar_event where id = ${event}`;
  // It went on to the next one, which is the real one.
  assert.equal(kept!.title, "Cita");
  assert.equal(Number(kept!.next_alert_at), start - 60_000);
  assert.equal((await ask()).alerts.length, 1);
});

test("another instance is told that the calendar is unavailable, not that it was taken", async () => {
  const visits = (await loadFunctions("visits.ts")) as any;
  await turn("calendario", false);
  assert.equal(await visits.calendarsForGuest(sql, "ana", { from: 0, to: 1 }), "unavailable");
  await turn("chat", false);
  assert.deepEqual(await visits.newsForGuest(sql, "ana"), []);
  assert.equal(await visits.peopleEffects.talk(sql, "ana", "root"), null);
});
