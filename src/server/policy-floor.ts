import type { Sql } from "@/lib/db";
import { federationMode } from "../domain/federation/mode.ts";
import { type Floor, floorSchema } from "../domain/federation/policies.ts";

/**
 * What the accepted policies of the Hub ask for, on top of the local settings, which are not
 * touched: whoever reads one of them (lease.ts, audit.ts, classification.ts, clamav.ts) takes the
 * stricter of both. Only a node has it: in any other mode it is not even asked for.
 */

const KEY = "policy_floor";
const NONE: Floor = {};

export async function policyFloor(sql: Sql): Promise<Floor> {
  if (federationMode(process.env.FEDERATION_MODE) !== "node") return NONE;
  const [row] = await sql<{ value: string }>`select value from app_setting where key = ${KEY}`;
  if (!row) return NONE;
  try {
    // Without what is missing: it is compared as a whole.
    return JSON.parse(JSON.stringify(floorSchema.parse(JSON.parse(row.value)))) as Floor;
  } catch {
    return NONE;
  }
}

export async function writeFloor(sql: Sql, floor: Floor): Promise<void> {
  if (!Object.keys(floor).length) {
    await sql`delete from app_setting where key = ${KEY}`;
    return;
  }
  await sql`
    insert into app_setting (key, value) values (${KEY}, ${JSON.stringify(floor)})
    on conflict (key) do update set value = excluded.value
  `;
}

/** The answer to whoever wants less than that. */
export const limitedByHub = {
  ok: false as const,
  error: "Una política del Hub no lo permite. Se decide en Administración → Federación.",
};
