import type { Sql } from "@/lib/db";
import { isLightHub } from "@/domain/federation/light";
import { STARTS, type StartId } from "@/domain/modules/starts";
import { forgetExtensionChoice } from "./switches";

/** Nobody has ever had an account: neither one that updates nor a restored copy is like that. */
async function isNew(sql: Sql): Promise<boolean> {
  return !(await sql`select 1 from "user" limit 1`).length;
}

export type StartOffer = { id: StartId; name: string; modules: string[] };

/** What a new installation may start with, by the names of the modules. */
export async function startOffers(sql: Sql): Promise<StartOffer[]> {
  if (isLightHub(process.env) || !(await isNew(sql))) return [];
  const plugins = await sql<{ id: string; name: string }>`select id, name from app_plugin`;
  const names = new Map(plugins.map((plugin) => [plugin.id, plugin.name]));
  return STARTS.map(({ id, name, modules }) => ({
    id,
    name,
    modules: (modules ?? [...names.keys()]).flatMap((one) => names.get(one) ?? []),
  }));
}

/** Leaves on only what it starts with. Asked before its first account is made; later, nothing. */
export async function startWith(sql: Sql, id: StartId): Promise<boolean> {
  if (isLightHub(process.env) || !(await isNew(sql))) return false;
  const { modules } = STARTS.find((start) => start.id === id)!;
  if (modules)
    await sql`update app_plugin set enabled = (id = any(string_to_array(${modules.join()}, ',')))`;
  else await sql`update app_plugin set enabled = true`;
  forgetExtensionChoice();
  return true;
}
