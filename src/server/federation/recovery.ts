import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "@/lib/db";
import { readCode, recoveryCode } from "../file-crypto/master-key-file.ts";
import { secretsDir } from "../install-secrets.ts";
import { recordFederationEvent } from "./events.ts";
import type { Actor, Outcome } from "./hub.ts";
import { adoptKey, readIdentity } from "./identity.ts";
import {
  createInstanceKey,
  KEY_FILE,
  keepCertificate,
  keptCertificates,
  keyFromSeed,
  keyIdOf,
  prepareNextKey,
} from "./instance-key.ts";
import { certifyRecovery, followKeys } from "./signing.ts";

/**
 * A Hub that comes back from a copy of its database. What the copy does not know:
 *
 * - The last value it gave each node (hub.ts, heartbeat), without which all of them would look like
 *   copies. The first heartbeat of each one is taken as it comes; the next ones are compared again.
 * - The keys that changed after it: those of the nodes, which show how one led to the other, and
 *   its own, which it follows by what is kept beside the key.
 * - Its key, if the copy came without it: the recovery code, which the nodes know by its public
 *   half, gives it another one. It serves also when the key was stolen.
 */

const PREFIX = "grafito-hr1";

/**
 * Where the database lives: which server, and which table in it. A restored dump makes the table
 * anew, so it is noticed whoever restored it and however. A copy of the disk is not: for that there
 * is a button (declareRestored).
 */
const homeOf = async (sql: Sql): Promise<string> =>
  (
    await sql<{ home: string }>`
      select (select system_identifier from pg_control_system())::text || ':' ||
        'federation_self'::regclass::oid::text as home
    `
  )[0]!.home;

/** What was true when the copy was made and may not be now. `all`: those already taken for copies. */
async function reopen(tx: Sql, all: boolean): Promise<void> {
  if (all)
    await tx`
      update federation_node set trust = case when approved_at is null then 'enrolling' else 'active' end,
        suspended_by = null, trust_reason = '', updated_at = now()
      where trust = 'suspended' and trust_reason = 'duplicate'
    `;
  await tx`
    update federation_node set continuity_hash = null, continuity_previous = null
    where trust not in ('revoked', 'disconnected') and trust_reason <> 'duplicate'
  `;
  // Cancelled since, perhaps, or done: it is not asked again.
  await tx`
    update federation_operation set
      state = case when state = 'pending' then 'cancelled' else 'unknown' end,
      ended_at = now(), input = null, cancelling = false
    where ended_at is null
  `;
  await tx`
    update federation_invite set cancelled_at = now() where used_at is null and cancelled_at is null
  `;
  await tx`
    update federation_self set restored_at = now(),
      restored_from = (select max(at) from federation_event)
  `;
}

/** The key beside the database may be later than it: taken if it follows from the one it names. */
async function followOwnKey(sql: Sql, dir?: string): Promise<void> {
  const identity = await readIdentity(sql, dir);
  if (identity?.state !== "unlinked" || !existsSync(join(dir ?? secretsDir(), KEY_FILE))) return;
  const key = createInstanceKey(dir);
  const [known] = await sql<{ public_key: string }>`select public_key from federation_self`;
  const steps = await followKeys(
    identity.instanceId,
    { publicKey: known!.public_key },
    keptCertificates(dir),
  );
  const end = steps.findIndex((step) => step.publicKey === key.publicKey);
  for (const { publicKey, certificate } of steps.slice(0, end + 1)) {
    // Only the last one signs: of those between, what matters is what they signed.
    const next = publicKey === key.publicKey ? key : { ...key, ...publicOnly(publicKey) };
    await adoptKey(sql, identity.instanceId, next, { dir, certificate, reason: "restored" });
  }
}
const publicOnly = (publicKey: string) => ({ id: keyIdOf(publicKey), publicKey });

async function restored(sql: Sql, actor: string, dir?: string): Promise<void> {
  // Its own key first: the record says who it is.
  await followOwnKey(sql, dir);
  await recordFederationEvent(sql, { actor, operation: "hub.restored", outcome: "ok" });
}

/** Whether this database was restored since it was last looked at; if so, it is made ready. */
export async function noticeRestore(sql: Sql, dir?: string): Promise<boolean> {
  const home = await homeOf(sql);
  const found = await sql.transaction(async (tx) => {
    const [self] = await tx<{ home: string | null }>`select home from federation_self for update`;
    if (!self || self.home === home) return false;
    if (self.home) await reopen(tx, false);
    await tx`update federation_self set home = ${home}`;
    return !!self.home;
  });
  if (found) await restored(sql, "", dir);
  return found;
}

const looked = new WeakMap<Sql, Promise<unknown>>();
/** The first time this process uses the database, before it answers any node. */
export async function lookOnce(sql: Sql, dir?: string): Promise<void> {
  let look = looked.get(sql);
  if (!look) {
    // Again also without news: it may have stopped half way.
    look = noticeRestore(sql, dir).then(() => followOwnKey(sql, dir));
    looked.set(sql, look);
    look.catch(() => looked.delete(sql));
  }
  await look;
}

/** Somebody says so: the disk was restored, and the database cannot tell. */
export async function declareRestored(sql: Sql, actor: Actor, dir?: string): Promise<Outcome> {
  await sql.transaction((tx) => reopen(tx, true));
  await restored(sql, actor.name, dir);
  return { ok: true };
}

/** What had to be looked at was looked at. */
export async function closeRestored(sql: Sql): Promise<Outcome> {
  await sql`update federation_self set restored_at = null, restored_from = null`;
  return { ok: true };
}

// The recovery code -----------------------------------------------------------------------------

/** It is nowhere until whoever sees it says that they keep it (keepRecovery). */
export const newRecovery = (): string => recoveryCode(randomBytes(32), PREFIX);

function keyOf(code: string) {
  try {
    return keyFromSeed(readCode(code, PREFIX));
  } catch {
    return null;
  }
}
const WRONG = { ok: false as const, error: "El código de recuperación no es válido." };

/** Only its public half is written down. There is one, for good: the nodes take no other. */
export async function keepRecovery(sql: Sql, actor: Actor, code: string): Promise<Outcome> {
  const key = keyOf(code);
  if (!key) return WRONG;
  const rows = await sql`
    update federation_self set recovery_public_key = ${key.publicKey}
    where recovery_public_key is null returning 1 as done
  `;
  if (!rows.length) return { ok: false, error: "Este Hub ya tiene un código de recuperación." };
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: "hub.recovery",
    outcome: "ok",
  });
  return { ok: true };
}

/** A new key, signed by the code: the nodes take it although they never heard of it. */
export async function recover(
  sql: Sql,
  actor: Actor,
  code: string,
  dir?: string,
): Promise<Outcome> {
  const key = keyOf(code);
  const [self] = await sql<{
    instance_id: string;
    recovery_public_key: string | null;
    recovered_at: number | string;
  }>`select instance_id, recovery_public_key, recovered_at from federation_self`;
  if (!key) return WRONG;
  if (!self || self.recovery_public_key !== key.publicKey)
    return { ok: false, error: "Ese código no es el de este Hub." };
  const next = prepareNextKey(dir, true);
  const at = Math.max(Date.now(), Number(self.recovered_at) + 1);
  const certificate = await certifyRecovery(self.instance_id, key, next, at);
  keepCertificate(certificate, dir);
  await sql`update federation_self set recovered_at = ${at}`;
  await adoptKey(sql, self.instance_id, next, {
    dir,
    certificate,
    reason: `recovered by ${actor.name}`,
  });
  await recordFederationEvent(sql, {
    actor: actor.name,
    operation: "hub.recover",
    resource: next.id,
    outcome: "ok",
  });
  return { ok: true };
}

// What the screen shows -------------------------------------------------------------------------

export type RecoveryState = {
  /** Whether there is a code. */
  code: boolean;
  /** Since when this Hub runs on a copy, and until when the copy goes; null if it does not. */
  restored: { at: number; from: number | null; back: number; nodes: number } | null;
};

export async function recoveryState(sql: Sql): Promise<RecoveryState> {
  const [self] = await sql<{
    recovery_public_key: string | null;
    restored_at: Date | null;
    restored_from: Date | null;
    nodes: number;
    back: number;
  }>`
    select recovery_public_key, restored_at, restored_from,
      (select count(*)::int from federation_node
        where trust not in ('revoked', 'disconnected')) as nodes,
      (select count(continuity_hash)::int from federation_node
        where trust not in ('revoked', 'disconnected')) as back
    from federation_self
  `;
  return {
    code: !!self?.recovery_public_key,
    restored: self?.restored_at
      ? {
          at: +new Date(self.restored_at),
          from: self.restored_from && +new Date(self.restored_from),
          back: Number(self.back),
          nodes: Number(self.nodes),
        }
      : null,
  };
}
