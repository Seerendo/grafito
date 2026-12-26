import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { AGENT_KEY_PREFIX, AGENT_KEYS, AGENT_VISIT_DAYS } from "../../domain/federation/agents.ts";
import { recordFederationEvent } from "./events.ts";
import type { Outcome } from "./hub.ts";
import { inTouch, type PeerRow, peopleOn } from "./peers.ts";

/**
 * The keys with which somebody of another instance reads here through an assistant
 * (docs/FEDERATION-MCP-DESIGN.md). What they may read is not decided here.
 */

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

type Guest = {
  id: string;
  user_id: string;
  name: string;
  instance_id: string;
  token_at: number | string;
  ended_at: number | string;
  second_factor: boolean;
};

/**
 * The instance of that person, when they may use an assistant here now. The same that is looked
 * at when they come in, and besides, that they came not long ago: it is their instance who says
 * that they are still of it.
 */
async function letIn(sql: Sql, guest: Guest, now: number): Promise<PeerRow | null> {
  const [peer] = await sql<PeerRow>`
    select * from federation_peer
    where instance_id = ${guest.instance_id} and incoming and agents
  `;
  if (!peer || !inTouch(peer, now) || !(await peopleOn(sql))) return null;
  const visited = Number(guest.token_at) * 1000;
  if (now - visited > AGENT_VISIT_DAYS * 86_400_000) return null;
  return peer.second_factor && !guest.second_factor ? null : peer;
}

async function guestOf(sql: Sql, userId: string): Promise<Guest | undefined> {
  const [guest] = await sql<Guest>`
    select * from federation_guest where user_id = ${userId} and state = 'admitted'
  `;
  return guest;
}

/** Whether that person, here on a visit, may make keys. */
export async function agentsFor(sql: Sql, userId: string, now = Date.now()): Promise<boolean> {
  const guest = await guestOf(sql, userId);
  return guest !== undefined && (await letIn(sql, guest, now)) !== null;
}

export type ShownKey = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
};

export async function agentKeys(sql: Sql, userId: string): Promise<ShownKey[]> {
  const rows = await sql<{
    id: string;
    name: string;
    prefix: string;
    created_at: Date | string;
    expires_at: Date | string;
    last_used_at: Date | string | null;
  }>`
    select k.* from federation_agent_key k join federation_guest g on g.id = k.guest_id
    where g.user_id = ${userId} and k.expires_at > now() order by k.created_at desc, k.id
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: +new Date(row.created_at),
    expiresAt: +new Date(row.expires_at),
    usedAt: row.last_used_at ? +new Date(row.last_used_at) : null,
  }));
}

/** The key is shown this once: only its hash is kept. */
export async function makeAgentKey(
  sql: Sql,
  userId: string,
  { name, days }: { name: string; days: number },
): Promise<Outcome<{ key: string }>> {
  const guest = await guestOf(sql, userId);
  if (!guest || !(await letIn(sql, guest, Date.now())))
    return { ok: false, error: "Esta instancia no deja leer con un asistente desde la tuya." };
  const key = `${AGENT_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  const made = await sql.transaction(async (tx) => {
    // One at a time for each person, for the limit.
    await tx`select 1 from federation_guest where id = ${guest.id} for update`;
    await tx`delete from federation_agent_key where guest_id = ${guest.id} and expires_at <= now()`;
    const rows = await tx`
      insert into federation_agent_key (id, guest_id, name, prefix, key_hash, expires_at)
      select ${randomUUID()}, ${guest.id}, ${name.trim().slice(0, 60) || "Asistente"},
        ${key.slice(0, 10)}, ${hash(key)}, now() + make_interval(days => ${days}::int)
      where (select count(*) from federation_agent_key where guest_id = ${guest.id}) < ${AGENT_KEYS}
      returning id
    `;
    return rows.length > 0;
  });
  if (!made) return { ok: false, error: "Ya tienes 5 claves. Revoca una antes de crear otra." };
  await note(sql, guest, "agents.key");
  return { ok: true, key };
}

export async function revokeAgentKey(sql: Sql, userId: string, id: string): Promise<void> {
  const gone = await sql`
    delete from federation_agent_key k using federation_guest g
    where k.id = ${id} and g.id = k.guest_id and g.user_id = ${userId} returning k.id
  `;
  const guest = gone.length ? await guestOf(sql, userId) : undefined;
  if (guest) await note(sql, guest, "agents.revoke");
}

const note = (sql: Sql, guest: Guest, operation: string) =>
  recordFederationEvent(sql, {
    sourceId: guest.instance_id,
    actor: guest.name,
    operation,
    outcome: "ok",
  });

export type AgentCaller = {
  guestId: string;
  userId: string;
  name: string;
  instanceId: string;
  key: string;
};

/** Who asks, by a key; null when it is not good now. It is looked at on every call. */
export async function readAgentKey(
  sql: Sql,
  key: string,
  now = Date.now(),
): Promise<AgentCaller | null> {
  if (!key.startsWith(AGENT_KEY_PREFIX)) return null;
  const at = new Date(now).toISOString();
  const [row] = await sql<Guest & { key_id: string; key_name: string; stale: boolean }>`
    select g.*, k.id as key_id, k.name as key_name,
      k.last_used_at is null or k.last_used_at < ${at}::timestamptz - interval '1 minute' as stale
    from federation_agent_key k
      join federation_guest g on g.id = k.guest_id
      join federation_peer p on p.instance_id = g.instance_id
    where k.key_hash = ${hash(key)} and k.expires_at > ${at}::timestamptz
      and g.state = 'admitted' and g.user_id is not null
      -- Made before their visits, or those of everybody there, were ended.
      and floor(extract(epoch from k.created_at)) > greatest(g.ended_at, p.ended_at)
  `;
  if (!row || !(await letIn(sql, row, now))) return null;
  if (row.stale)
    await sql`update federation_agent_key set last_used_at = now() where id = ${row.key_id}`;
  return {
    guestId: row.id,
    userId: row.user_id,
    name: row.name,
    instanceId: row.instance_id,
    key: row.key_name,
  };
}
