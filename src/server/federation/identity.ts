import type { Sql } from "@/lib/db";
import { recordFederationEvent } from "./events.ts";
import { createInstanceKey, type InstanceKey, readInstanceKey } from "./instance-key.ts";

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

function matched(row: Row, key: InstanceKey | null): Identity {
  const known = { instanceId: row.instance_id, name: row.name };
  return key?.id === row.key_id
    ? { state: "ready", ...known, key }
    : { state: "unlinked", ...known };
}

/** Never makes an identity: null when there is none yet. */
export async function readIdentity(sql: Sql, dir?: string): Promise<Identity | null> {
  const row = await readSelf(sql);
  return row ? matched(row, readInstanceKey(dir)) : null;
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
  return matched((await readSelf(sql))!, key);
}
