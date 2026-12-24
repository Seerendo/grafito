import type { Sql } from "@/lib/db";
import { recordFederationEvent } from "./events.ts";
import {
  createInstanceKey,
  findInstanceKey,
  type InstanceKey,
  settleNextKey,
} from "./instance-key.ts";

/**
 * Who this installation is for the others. It is made once, when a federation mode is first
 * turned on, and it is not the name of the server nor its address.
 */

export type Identity =
  | { state: "ready"; instanceId: string; name: string; key: InstanceKey }
  /** The database says who it is but the key is not here: a restored copy, or a lost volume. */
  | { state: "unlinked"; instanceId: string; name: string };

type Row = { instance_id: string; name: string; key_id: string };

const readSelf = async (sql: Sql): Promise<Row | undefined> =>
  (await sql<Row>`select instance_id, name, key_id from federation_self limit 1`)[0];

function matched(row: Row, dir?: string): Identity {
  const known = { instanceId: row.instance_id, name: row.name };
  const key = findInstanceKey(row.key_id, dir);
  return key ? { state: "ready", ...known, key } : { state: "unlinked", ...known };
}

/** Never makes an identity: null when there is none yet. */
export async function readIdentity(sql: Sql, dir?: string): Promise<Identity | null> {
  const row = await readSelf(sql);
  return row ? matched(row, dir) : null;
}

/**
 * The identity, made if there is none. An existing one whose key is missing is never given
 * another key here: that would let any copy of the database pass for this instance.
 */
export async function ensureIdentity(sql: Sql, dir?: string): Promise<Identity> {
  const known = await readIdentity(sql, dir);
  if (known) return known;
  const key = createInstanceKey(dir);
  const made = await sql.transaction(async (tx) => {
    // Replicas starting at once: one row, and the others read it.
    const rows = await tx<{ instance_id: string }>`
      insert into federation_self (instance_id, key_id, public_key)
      values (${crypto.randomUUID()}, ${key.id}, ${key.publicKey})
      on conflict do nothing
      returning instance_id
    `;
    const instanceId = rows[0]?.instance_id;
    if (instanceId)
      await tx`
        insert into federation_key (key_id, instance_id, public_key, state)
        values (${key.id}, ${instanceId}, ${key.publicKey}, 'active')
      `;
    return instanceId;
  });
  if (made)
    await recordFederationEvent(sql, {
      sourceId: made,
      operation: "identity.create",
      resource: key.id,
      outcome: "ok",
    });
  return matched((await readSelf(sql))!, dir);
}

/**
 * Puts a new key in the place of the old one, here and in the database. `certificate`: what the
 * old one signed about it, for whoever only knows the old one.
 */
export async function adoptKey(
  sql: Sql,
  instanceId: string,
  key: InstanceKey,
  options: { dir?: string; certificate?: string; reason: string },
): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx`
      update federation_key set state = 'revoked', revoked_at = now(), reason = ${options.reason}
      where instance_id = ${instanceId} and state <> 'revoked'
    `;
    await tx`
      insert into federation_key (key_id, instance_id, public_key, state, certificate)
      values (${key.id}, ${instanceId}, ${key.publicKey}, 'active', ${options.certificate ?? null})
    `;
    await tx`
      update federation_self set key_id = ${key.id}, public_key = ${key.publicKey}
      where instance_id = ${instanceId}
    `;
  });
  // If it stops here the key is still found by its id (findInstanceKey).
  settleNextKey(key.id, options.dir);
  await recordFederationEvent(sql, {
    sourceId: instanceId,
    operation: "identity.key",
    resource: key.id,
    outcome: "ok",
    reason: options.reason,
  });
}

export async function renameSelf(sql: Sql, name: string): Promise<void> {
  await sql`update federation_self set name = ${name}`;
}
