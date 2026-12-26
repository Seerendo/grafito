import type { Sql } from "@/lib/db";
import { guestRole } from "../../domain/federation/guests.ts";
import {
  OFFER_DAYS,
  offerLogin,
  offerName,
  offerTitle,
  type OfferState,
  type SealedOffer,
} from "../../domain/federation/offers.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { tooManyWait } from "./offers.ts";
import { inTouch, type PeerRow, type PeopleEffects, peopleOn } from "./peers.ts";
import { seal, sealMark } from "./sealing.ts";

/**
 * Inviting somebody of another instance to talk, or to see a calendar
 * (docs/FEDERATION-TOGETHER-DESIGN.md, 5.1 and 6). It goes as an offer does (offers.ts), and says
 * who invites, and the name of the calendar. The conversation, or the grant of the calendar, is
 * made when they come: until then there is nobody to encrypt for nor to give it to. Whether that
 * user exists is never known here.
 */

const nowSeconds = () => Math.floor(Date.now() / 1000);
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

export type InvitePlace = {
  id: string;
  name: string;
  /** `update`: that instance is of before. `role`: its people may not use that here. */
  state: "ready" | "update" | "role";
};

type What = "chat" | "calendar";

export async function invitePlaces(sql: Sql, what: What = "chat"): Promise<InvitePlace[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow>`
    select * from federation_peer where incoming order by lower(name), instance_id
  `;
  const able = await sql<{ role_id: string }>`
    select role_id from app_role_permission where permission_key = ${`${what}.use`}
  `;
  const roles = new Set(able.map((row) => row.role_id));
  return peers
    .filter((peer) => inTouch(peer))
    .map((peer) => ({
      id: peer.instance_id,
      name: peer.name,
      state:
        !(what === "chat" ? peer.news : peer.calendars) || peer.seal_key === null
          ? "update"
          : roles.has(guestRole(peer.instance_id))
            ? "ready"
            : "role",
    }));
}

/** That whoever invites may do it is looked at before, and again when the other one comes. */
export async function invite(
  sql: Sql,
  sender: Actor,
  input: {
    instanceId: string;
    login: string;
    /** That whoever invites manages it was looked at before (server/calendar.functions.ts). */
    calendar?: { id: string; access: "read" | "edit" };
  },
): Promise<Outcome> {
  const { calendar } = input;
  const login = offerLogin(input.login);
  if (!login) return { ok: false, error: "Escribe el usuario que tiene en su instancia." };
  const place = (await invitePlaces(sql, calendar ? "calendar" : "chat")).find(
    (one) => one.id === input.instanceId,
  );
  if (!place) return { ok: false, error: "Esta instancia no recibe ahora a personas de esa otra." };
  if (place.state !== "ready")
    return {
      ok: false,
      error:
        place.state === "update"
          ? "Esa instancia tiene que actualizar Grafito para recibirlo."
          : calendar
            ? "Las personas de esa instancia no pueden usar el calendario aquí. Lo decide quien administra."
            : "Las personas de esa instancia no pueden usar el chat aquí. Lo decide quien administra.",
    };
  const many = await tooManyWait(sql, sender.id, 1);
  if (many) return { ok: false, error: many };
  const [made] = await sql<{ id: string }>`
    with made as (
      insert into federation_invitation
        (id, instance_id, sent_by, login, calendar_id, access, state)
      values (gen_random_uuid(), ${place.id}, ${sender.id}, ${login}, ${calendar?.id ?? null},
        ${calendar?.access ?? null}, 'sent')
      on conflict do nothing returning id, instance_id
    ), told as (
      insert into federation_letter (id, to_id, kind, offer_id, at)
      select gen_random_uuid(), instance_id, 'offer', id, ${nowSeconds()} from made
    ) select id from made
  `;
  if (made)
    await recordFederationEvent(sql, {
      correlationId: made.id,
      targetId: place.id,
      actor: sender.name,
      operation: calendar ? "calendar.send" : "invite.send",
      outcome: "ok",
    });
  await soon(sql);
  return { ok: true };
}

export type ShownInvitation = {
  id: string;
  login: string;
  instance: string;
  state: "sent" | "ended";
};

/** Those that nobody took: of one person, to talk; or of a calendar, of whoever manages it. */
export const shownInvitations = (
  sql: Sql,
  of: { userId: string } | { calendarId: string },
): Promise<ShownInvitation[]> =>
  sql<ShownInvitation>`
    select i.id, i.login, coalesce(p.name, left(i.instance_id::text, 8)) as instance, i.state
    from federation_invitation i left join federation_peer p on p.instance_id = i.instance_id
    where i.state in ('sent', 'ended') and i.guest_id is null
      and case when ${"calendarId" in of} then i.calendar_id = ${"calendarId" in of ? of.calendarId : ""}
        else i.calendar_id is null and i.sent_by = ${"userId" in of ? of.userId : ""} end
    order by i.created_at desc, i.id
  `;

/**
 * Take back one that nobody took. One that ended only goes from the list. `calendarId`: one that
 * this person manages, whoever invited to it.
 */
export async function withdrawInvitation(
  sql: Sql,
  sender: Actor,
  id: string,
  calendarId: string | null = null,
): Promise<Outcome> {
  const gone = await sql`
    delete from federation_invitation where id = ${id} and state = 'ended'
      and (sent_by = ${sender.id} or calendar_id = ${calendarId}) returning id
  `;
  if (gone.length) return { ok: true };
  const [mine] = await sql`
    select 1 from federation_invitation
    where id = ${id} and (sent_by = ${sender.id} or calendar_id = ${calendarId})
  `;
  if (!mine || !(await close(sql, id, "sent", "withdrawn", sender.name)))
    return { ok: false, error: "Alguien ya lo recogió o ya no está." };
  await soon(sql);
  return { ok: true };
}

/** It is of no use any more, and their instance hears it. */
async function close(
  sql: Sql,
  id: string,
  from: OfferState,
  to: OfferState,
  actor = "",
): Promise<boolean> {
  const [closed] = await sql<{ instance_id: string; calendar: boolean }>`
    with closed as (
      update federation_invitation set state = ${to}, changed_at = now()
      where id = ${id} and state = ${from} returning id, instance_id, calendar_id
    ), unsent as (
      delete from federation_letter where kind = 'offer' and offer_id in (select id from closed)
    ), told as (
      insert into federation_letter (id, to_id, kind, offer_id, at)
      select gen_random_uuid(), instance_id, 'withdrawal', id, ${nowSeconds()} from closed
    ) select instance_id, calendar_id is not null as calendar from closed
  `;
  if (!closed) return false;
  await recordFederationEvent(sql, {
    correlationId: id,
    targetId: closed.instance_id,
    actor,
    operation: closed.calendar ? "calendar.withdraw" : "invite.withdraw",
    outcome: "ok",
    reason: to === "ended" ? "not taken" : "",
  });
  return true;
}

type Row = {
  id: string;
  state: OfferState;
  instance_id: string;
  sent_by: string;
  calendar_id: string | null;
  access: "read" | "edit";
  good: boolean;
};

/**
 * Those that wait or were taken, and whether they still stand. One that waits: whoever sent it may
 * still do it. One to talk that was taken served its purpose; one of a calendar lasts what its
 * grant does, and while its people may use the calendar here.
 */
const rowsOf = (sql: Sql, only: readonly string[] | null) =>
  sql<Row>`
    select i.id, i.state, i.instance_id, i.sent_by, i.calendar_id, i.access,
      case when i.state = 'taken' and i.calendar_id is not null then exists (
        select 1 from calendar_user_grant g
        join federation_guest f on f.user_id = g.user_id and f.id = i.guest_id
        join app_user_role r on r.user_id = f.user_id
        join app_role_permission p on p.role_id = r.role_id and p.permission_key = 'calendar.use'
        where g.calendar_id = i.calendar_id)
      else i.changed_at > now() - ${`${OFFER_DAYS} days`}::interval
        and (i.calendar_id is null or exists (select 1 from calendar c
          where c.id = i.calendar_id and (c.org_id is not null or c.owner_id = i.sent_by)))
        and (i.state = 'taken' or exists (select 1 from app_admin a where a.user_id = i.sent_by)
          or exists (select 1 from app_user_role r where r.user_id = i.sent_by and (
            r.role_id = 'admin' or (select count(*) from app_role_permission p
              where p.role_id = r.role_id and p.permission_key in ('federation.share',
                case when i.calendar_id is null then 'chat.use' else 'calendar.use' end)) = 2)))
      end as good
    from federation_invitation i
    where i.state in ('sent', 'taken') and (${only === null}
      or i.id::text = any(string_to_array(${(only ?? []).join("\n")}, E'\\n')))
  `;

/**
 * Before each contact: those that ended are told; and the calendars that were given to somebody of
 * another instance who was here already, by whoever and before this too. Nobody has to remember.
 */
export async function tendInvitations(sql: Sql): Promise<void> {
  for (const { id, state, good } of await rowsOf(sql, null))
    if (!good) await close(sql, id, state, state === "sent" ? "ended" : "withdrawn");
  const given = await sql<{ id: string; instance_id: string }>`
    with made as (
      insert into federation_invitation
        (id, instance_id, sent_by, guest_id, calendar_id, access, state)
      select gen_random_uuid(), f.instance_id, c.owner_id, f.id, c.id, g.access, 'taken'
      from calendar_user_grant g join calendar c on c.id = g.calendar_id
      join federation_guest f on f.user_id = g.user_id and f.state = 'admitted'
      join federation_peer p on p.instance_id = f.instance_id and p.introduced and p.incoming
        and p.seal_key is not null and p.calendars
      join app_user_role r on r.user_id = f.user_id
      join app_role_permission may on may.role_id = r.role_id
        and may.permission_key = 'calendar.use'
      where not exists (select 1 from federation_invitation i
        where i.calendar_id = c.id and i.guest_id = f.id and i.state = 'taken')
      returning id, instance_id
    ), told as (
      insert into federation_letter (id, to_id, kind, offer_id, at)
      select gen_random_uuid(), instance_id, 'offer', id, ${nowSeconds()} from made
    ) select id, instance_id from made
  `;
  for (const { id, instance_id: targetId } of given)
    await recordFederationEvent(sql, {
      correlationId: id,
      targetId,
      operation: "calendar.send",
      outcome: "ok",
    });
}

/** What goes sealed in its letter, or null when it cannot go now. */
export async function sealInvitation(sql: Sql, from: string, id: string): Promise<string | null> {
  const [one] = await sql<{
    seal_key: string;
    by: string;
    login: string;
    sub: string | null;
    calendar: string | null;
  }>`
    select p.seal_key, coalesce(u.name, o.name, '') as by, i.login, f.sub,
      case when c.id is not null then coalesce(nullif(c.name, ''), o.name, '') end as calendar
    from federation_invitation i
    join federation_peer p on p.instance_id = i.instance_id and p.public_key = p.card_key
    left join "user" u on u.id = i.sent_by
    left join calendar c on c.id = i.calendar_id
    left join app_org o on o.id = c.org_id
    left join federation_guest f on f.id = i.guest_id
    where i.id = ${id} and p.seal_key is not null
      and case when i.calendar_id is null then i.state = 'sent' and p.news and u.id is not null
        else i.state in ('sent', 'taken') and p.calendars and c.id is not null end
  `;
  if (!one) return null;
  const inside: SealedOffer = {
    mark: sealMark(from, id),
    kind: one.calendar === null ? "chat" : "calendar",
    title: offerTitle(one.calendar ?? ""),
    by: offerName(one.by),
    ...(one.sub ? { sub: one.sub } : { login: one.login }),
  };
  return seal(one.seal_key, JSON.stringify(inside));
}

/** Somebody came in with what their instance has for them: they get it now. */
export async function takeInvitations(
  sql: Sql,
  guest: { id: string; userId: string; name: string; instanceId: string },
  brought: readonly string[],
  effects: PeopleEffects,
): Promise<void> {
  if (!brought.length) return;
  for (const one of await rowsOf(sql, brought)) {
    if (one.state !== "sent" || !one.good || one.instance_id !== guest.instanceId) continue;
    const { calendar_id: calendarId } = one;
    // First, because twice gives the same. Without the permission in their role it goes on waiting.
    const given = calendarId
      ? await effects.schedule(sql, one.sent_by, guest.userId, {
          id: calendarId,
          access: one.access,
        })
      : await effects.talk(sql, one.sent_by, guest.userId);
    if (given === null) continue;
    const taken = await sql`
      update federation_invitation set state = 'taken', guest_id = ${guest.id}, login = '',
        conversation_id = ${calendarId ? null : given}, changed_at = now()
      where id = ${one.id} and state = 'sent' returning id
    `;
    if (!taken.length) continue;
    await sql`delete from federation_letter where kind = 'offer' and offer_id = ${one.id}`;
    // The same calendar by two ways is one.
    if (calendarId)
      for (const other of await sql<{ id: string }>`
        select id from federation_invitation where calendar_id = ${calendarId}
          and guest_id = ${guest.id} and state = 'taken' and id <> ${one.id}
      `)
        await close(sql, other.id, "taken", "withdrawn");
    await recordFederationEvent(sql, {
      correlationId: one.id,
      sourceId: guest.instanceId,
      actor: guest.name,
      operation: calendarId ? "calendar.take" : "invite.take",
      outcome: "ok",
    });
    await effects.tell(sql, {
      kind: calendarId ? "taken" : "joined",
      userId: one.sent_by,
      actor: guest.name,
      title: calendarId ? given : "",
      target: {
        view: calendarId ? { kind: "calendar" } : { kind: "chat", conversation: given },
      },
    });
  }
}

/** What an invitation gave, for whoever took it and while they have it. */
export async function openInvitation(
  sql: Sql,
  userId: string,
  id: string,
  effects: PeopleEffects,
): Promise<{ conversation: string } | { calendar: string } | null> {
  const [one] = await sql<{ conversation_id: string | null; calendar_id: string | null }>`
    select i.conversation_id, i.calendar_id from federation_invitation i
    join federation_guest g on g.id = i.guest_id and g.user_id = ${userId}
    where i.id = ${id} and i.state = 'taken'
  `;
  const { conversation_id: conversation, calendar_id: calendar } = one ?? {};
  if (calendar) return (await effects.schedules(sql, userId, calendar)) ? { calendar } : null;
  return conversation && (await effects.talks(sql, userId, conversation)) ? { conversation } : null;
}

export const sweepInvitations = (sql: Sql) =>
  sql`
    delete from federation_invitation where state in ('withdrawn', 'ended')
      and changed_at < now() - ${`${OFFER_DAYS} days`}::interval
  `;
