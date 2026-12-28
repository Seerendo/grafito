import type { Sql } from "@/lib/db";
import { SKEW_SECONDS } from "../../domain/federation/people.ts";
import {
  PASS_SECONDS,
  passSchema,
  type SearchAnswer,
  type SearchPass,
} from "../../domain/federation/search.ts";
import { recordFederationEvent } from "./events.ts";
import type { Outcome, Ready } from "./hub.ts";
import { keyIdOf } from "./instance-key.ts";
import { firstToday, type Followed, guestFirstToday, listensTo } from "./listening.ts";
import { inTouch, type PeerRow, peopleOn, readPeer } from "./peers.ts";
import { openStatement, signStatement } from "./signing.ts";

/**
 * Searching at another instance, and letting its people search here
 * (docs/FEDERATION-SEARCH-DESIGN.md). What they may read is not decided here. The passes to hear
 * what is new there (news.ts), and to see the calendars (calendar-door.ts), are the same, but none
 * serves for another.
 */

export type PassKind = "search" | "work" | Followed;

const inSeconds = (ms: number) => Math.floor(ms / 1000);

// At home ---------------------------------------------------------------------------------------

const answers = (peer: PeerRow) => peer.outgoing && peer.search && inTouch(peer);

export type SearchPlace = { id: string; name: string; url: string };

/** Where somebody of here may search: the instances where they were and still go. */
export async function searchPlaces(sql: Sql, userId: string): Promise<SearchPlace[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow>`
    select p.* from federation_peer p join federation_subject s on s.instance_id = p.instance_id
    where s.user_id = ${userId} and s.ended_at is null and p.outgoing and p.search
    order by lower(p.name), p.instance_id
  `;
  return peers.filter(answers).map(({ instance_id: id, name, url }) => ({ id, name, url }));
}

/** Those of them that say how the packages of their projects go. */
export async function workPlaces(sql: Sql, userId: string): Promise<SearchPlace[]> {
  if (!(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow>`
    select p.* from federation_peer p join federation_subject s on s.instance_id = p.instance_id
    where s.user_id = ${userId} and s.ended_at is null and p.outgoing and p.projects
    order by lower(p.name), p.instance_id
  `;
  return peers.filter(answers).map(({ instance_id: id, name, url }) => ({ id, name, url }));
}

/** The address the worker may talk to, or null. */
export async function searchAddress(sql: Sql, id: string): Promise<string | null> {
  const peer = await readPeer(sql, id);
  return peer && answers(peer) && (await peopleOn(sql)) ? peer.url : null;
}

/** Only to search, only there, and for some minutes. It is told neither the words nor the name. */
export async function giveSearchPass(
  sql: Sql,
  self: Ready,
  who: { id: string; login: string; secondFactor: boolean },
  to: string,
  now = Date.now(),
  kind: PassKind = "search",
): Promise<Outcome<{ pass: string; until: number }>> {
  const [subject] = await sql<{ sub: string }>`
    select sub from federation_subject
    where user_id = ${who.id} and instance_id = ${to} and ended_at is null
  `;
  if (
    !subject ||
    !(await searchAddress(sql, to)) ||
    (kind === "work" && !(await readPeer(sql, to))?.projects) ||
    (kind !== "search" && kind !== "work" && !(await listensTo(sql, who.id, to, kind)))
  )
    return { ok: false, error: "Desde aquí no se puede buscar en esa instancia." };
  const iat = inSeconds(now);
  const pass: SearchPass = {
    iss: self.instanceId,
    aud: to,
    sub: subject.sub,
    jti: crypto.randomUUID(),
    iat,
    exp: iat + PASS_SECONDS,
    amr: who.secondFactor ? ["pwd", "mfa"] : [],
  };
  // One goes for the next all day long: that is written down once.
  if (kind === "search" || kind === "work" || (await firstToday(sql, who.id, to, kind)))
    await recordFederationEvent(sql, {
      correlationId: pass.jti,
      targetId: to,
      actor: who.login,
      operation: `${kind}.pass`,
      outcome: "ok",
    });
  return {
    ok: true,
    pass: await signStatement(self.key, kind, JSON.stringify(pass)),
    until: pass.exp * 1000,
  };
}

// Here ------------------------------------------------------------------------------------------

/** The instances whose people may search from a page at that address. */
export async function searchHomes(sql: Sql, origin: string): Promise<PeerRow[]> {
  if (!origin || !(await peopleOn(sql))) return [];
  const peers = await sql<PeerRow>`
    select * from federation_peer where url = ${origin} and incoming
  `;
  return peers.filter((peer) => inTouch(peer));
}

export type SearchReply =
  | { ok: true; answer: SearchAnswer }
  /** `refused` says it all: never which check failed. */
  | { ok: false; reason: "refused" | "busy" | "unavailable" };

/**
 * Who asks, by a pass of one of those instances; null when it is not good. The same that is
 * looked at when they come in, and on every search.
 */
export async function readSearchPass(
  sql: Sql,
  self: { instanceId: string },
  homes: readonly PeerRow[],
  token: string,
  now = Date.now(),
  kind: PassKind = "search",
): Promise<{ guestId: string; userId: string; instanceId: string } | null> {
  for (const peer of homes) {
    let pass: SearchPass;
    try {
      pass = passSchema.parse(JSON.parse(await openStatement(token, kind, peer.public_key!)));
    } catch {
      continue;
    }
    const at = inSeconds(now);
    if (
      pass.iss !== peer.instance_id ||
      pass.aud !== self.instanceId ||
      pass.iat > at + SKEW_SECONDS ||
      pass.exp <= at - SKEW_SECONDS ||
      pass.exp - pass.iat > PASS_SECONDS ||
      (peer.second_factor && !pass.amr.includes("mfa")) ||
      pass.iat <= Number(peer.ended_at)
    )
      return null;
    const [guest] = await sql<{ id: string; user_id: string; name: string }>`
      select id, user_id, name from federation_guest
      where instance_id = ${pass.iss} and sub = ${pass.sub} and state = 'admitted'
        and user_id is not null and ended_at < ${pass.iat}
    `;
    if (!guest) return null;
    // Once for each pass, and not for each search.
    const first = await sql`
      insert into federation_nonce (key_id, message_id, expires_at)
      values (${keyIdOf(peer.public_key!)}, ${pass.jti},
        ${new Date((pass.exp + SKEW_SECONDS) * 1000).toISOString()})
      on conflict do nothing returning message_id
    `;
    if (
      first.length &&
      (kind === "search" || kind === "work" || (await guestFirstToday(sql, guest.id, kind)))
    )
      await recordFederationEvent(sql, {
        correlationId: pass.jti,
        sourceId: pass.iss,
        actor: guest.name,
        operation: `${kind}.answer`,
        outcome: "ok",
      });
    return { guestId: guest.id, userId: guest.user_id, instanceId: pass.iss };
  }
  return null;
}
