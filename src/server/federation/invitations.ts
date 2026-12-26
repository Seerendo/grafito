import type { Sql } from "@/lib/db";
import { guestRole } from "../../domain/federation/guests.ts";
import {
  OFFER_DAYS,
  offerLogin,
  offerName,
  type OfferState,
  type SealedOffer,
} from "../../domain/federation/offers.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { tooManyWait } from "./offers.ts";
import { inTouch, type PeerRow, type PeopleEffects, peopleOn } from "./peers.ts";
import { seal, sealMark } from "./sealing.ts";

/**
 * Inviting somebody of another instance to talk (docs/FEDERATION-TOGETHER-DESIGN.md, 5.1). It
 * goes as an offer does (offers.ts), and says who invites and no more. The conversation is made
 * when they come: until then there is nobody to encrypt for. Whether that user exists is never
 * known here.
 */

const nowSeconds = () => Math.floor(Date.now() / 1000);
const soon = (sql: Sql) => sql`update federation_link set next_at = now()`;

export type InvitePlace = {
  id: string;
  name: string;
  /** `update`: that instance is of before. `role`: its people may not use the chat here. */
  state: "ready" | "update" | "role";
};

export async function invitePlaces(sql: Sql): Promise<InvitePlace[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow>`
    select * from federation_peer where incoming order by lower(name), instance_id
  `;
  const talk = await sql<{ role_id: string }>`
    select role_id from app_role_permission where permission_key = 'chat.use'
  `;
  const roles = new Set(talk.map((row) => row.role_id));
  return peers
    .filter((peer) => inTouch(peer))
    .map((peer) => ({
      id: peer.instance_id,
      name: peer.name,
      state:
        !peer.news || peer.seal_key === null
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
  input: { instanceId: string; login: string },
): Promise<Outcome> {
  const login = offerLogin(input.login);
  if (!login) return { ok: false, error: "Escribe el usuario que tiene en su instancia." };
  const place = (await invitePlaces(sql)).find((one) => one.id === input.instanceId);
  if (!place) return { ok: false, error: "Esta instancia no recibe ahora a personas de esa otra." };
  if (place.state !== "ready")
    return {
      ok: false,
      error:
        place.state === "update"
          ? "Esa instancia tiene que actualizar Grafito para recibirlo."
          : "Las personas de esa instancia no pueden usar el chat aquí. Lo decide quien administra.",
    };
  const many = await tooManyWait(sql, sender.id, 1);
  if (many) return { ok: false, error: many };
  const [made] = await sql<{ id: string }>`
    with made as (
      insert into federation_invitation (id, instance_id, sent_by, login, state)
      values (gen_random_uuid(), ${place.id}, ${sender.id}, ${login}, 'sent')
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
      operation: "invite.send",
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

/** Those of one person that nobody took. */
export const shownInvitations = (sql: Sql, userId: string): Promise<ShownInvitation[]> =>
  sql<ShownInvitation>`
    select i.id, i.login, coalesce(p.name, left(i.instance_id::text, 8)) as instance, i.state
    from federation_invitation i left join federation_peer p on p.instance_id = i.instance_id
    where i.sent_by = ${userId} and i.state in ('sent', 'ended') and i.guest_id is null
    order by i.created_at desc, i.id
  `;

/** Take back one that nobody took. One that ended only goes from the list. */
export async function withdrawInvitation(sql: Sql, sender: Actor, id: string): Promise<Outcome> {
  const gone = await sql`
    delete from federation_invitation
    where id = ${id} and sent_by = ${sender.id} and state = 'ended' returning id
  `;
  if (gone.length) return { ok: true };
  const [mine] = await sql`
    select 1 from federation_invitation where id = ${id} and sent_by = ${sender.id}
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
  const [closed] = await sql<{ instance_id: string }>`
    with closed as (
      update federation_invitation set state = ${to}, changed_at = now()
      where id = ${id} and state = ${from} returning id, instance_id
    ), unsent as (
      delete from federation_letter where kind = 'offer' and offer_id in (select id from closed)
    ), told as (
      insert into federation_letter (id, to_id, kind, offer_id, at)
      select gen_random_uuid(), instance_id, 'withdrawal', id, ${nowSeconds()} from closed
    ) select instance_id from closed
  `;
  if (!closed) return false;
  await recordFederationEvent(sql, {
    correlationId: id,
    targetId: closed.instance_id,
    actor,
    operation: "invite.withdraw",
    outcome: "ok",
    reason: to === "ended" ? "not taken" : "",
  });
  return true;
}

type Row = { id: string; state: OfferState; instance_id: string; sent_by: string; good: boolean };

/** Those that wait or were taken, and whether they still stand: whoever sent it may still do it. */
const rowsOf = (sql: Sql, only: readonly string[] | null) =>
  sql<Row>`
    select i.id, i.state, i.instance_id, i.sent_by,
      i.changed_at > now() - ${`${OFFER_DAYS} days`}::interval
      and (i.state = 'taken' or exists (select 1 from app_admin a where a.user_id = i.sent_by)
        or exists (select 1 from app_user_role r where r.user_id = i.sent_by and (
          r.role_id = 'admin' or (select count(*) from app_role_permission p
            where p.role_id = r.role_id
              and p.permission_key in ('chat.use', 'federation.share')) = 2))) as good
    from federation_invitation i
    where i.state in ('sent', 'taken') and (${only === null}
      or i.id::text = any(string_to_array(${(only ?? []).join("\n")}, E'\\n')))
  `;

/** Before each contact: those that ended are told. One that was taken served its purpose. */
export async function tendInvitations(sql: Sql): Promise<void> {
  for (const { id, state, good } of await rowsOf(sql, null))
    if (!good) await close(sql, id, state, state === "sent" ? "ended" : "withdrawn");
}

/** What goes sealed in its letter, or null when it cannot go now. */
export async function sealInvitation(sql: Sql, from: string, id: string): Promise<string | null> {
  const [one] = await sql<{ seal_key: string; by: string; login: string }>`
    select p.seal_key, u.name as by, i.login from federation_invitation i
    join "user" u on u.id = i.sent_by
    join federation_peer p on p.instance_id = i.instance_id and p.public_key = p.card_key
    where i.id = ${id} and i.state = 'sent' and p.seal_key is not null and p.news
  `;
  if (!one) return null;
  const inside: SealedOffer = {
    mark: sealMark(from, id),
    kind: "chat",
    title: "",
    by: offerName(one.by),
    login: one.login,
  };
  return seal(one.seal_key, JSON.stringify(inside));
}

/** Somebody came in with what their instance has for them: the conversations are made now. */
export async function takeInvitations(
  sql: Sql,
  guest: { id: string; userId: string; name: string; instanceId: string },
  brought: readonly string[],
  effects: PeopleEffects,
): Promise<void> {
  if (!brought.length) return;
  for (const one of await rowsOf(sql, brought)) {
    if (one.state !== "sent" || !one.good || one.instance_id !== guest.instanceId) continue;
    // First, because it gives the same one twice. Without the chat in their role it goes on waiting.
    const talk = await effects.talk(sql, one.sent_by, guest.userId);
    if (!talk) continue;
    const taken = await sql`
      update federation_invitation set state = 'taken', guest_id = ${guest.id}, login = '',
        conversation_id = ${talk}, changed_at = now()
      where id = ${one.id} and state = 'sent' returning id
    `;
    if (!taken.length) continue;
    await sql`delete from federation_letter where kind = 'offer' and offer_id = ${one.id}`;
    await recordFederationEvent(sql, {
      correlationId: one.id,
      sourceId: guest.instanceId,
      actor: guest.name,
      operation: "invite.take",
      outcome: "ok",
    });
    await effects.tell(sql, {
      kind: "joined",
      userId: one.sent_by,
      actor: guest.name,
      title: "",
      target: { view: { kind: "chat", conversation: talk } },
    });
  }
}

/** The conversation of an invitation, for whoever took it and while they are in it. */
export async function openInvitation(
  sql: Sql,
  userId: string,
  id: string,
  effects: PeopleEffects,
): Promise<string | null> {
  const [one] = await sql<{ conversation_id: string | null }>`
    select i.conversation_id from federation_invitation i
    join federation_guest g on g.id = i.guest_id and g.user_id = ${userId}
    where i.id = ${id} and i.state = 'taken'
  `;
  const talk = one?.conversation_id;
  return talk && (await effects.talks(sql, userId, talk)) ? talk : null;
}

export const sweepInvitations = (sql: Sql) =>
  sql`
    delete from federation_invitation where state in ('withdrawn', 'ended')
      and changed_at < now() - ${`${OFFER_DAYS} days`}::interval
  `;
