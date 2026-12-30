import type { Sql } from "@/lib/db";
import { isLightHub } from "../domain/federation/light.ts";
import { MODULES } from "../domain/modules/catalog.ts";

/**
 * What an administrator turned on and off (the app_plugin table), and nothing else: whether the
 * service of an extension answers is in extensions.ts, and what is refused in modules.ts.
 */

export const flag = (value: unknown): boolean =>
  value === true || value === "t" || value === "true" || value === 1;

/** Asked on every request of its module: kept this long. */
const CHOSEN_MS = 5_000;
const chosen = new Map<string, { at: number; on: boolean }>();

/** Whether an extension is switched on. One without a row is. */
export async function extensionChosen(sql: Sql, id: string): Promise<boolean> {
  if (isLightHub(process.env)) return false;
  const hit = chosen.get(id);
  if (hit && Date.now() - hit.at < CHOSEN_MS) return hit.on;
  const rows = await sql<{ enabled: unknown }>`
    select enabled from app_plugin where id = ${id} limit 1
  `;
  const on = !rows[0] || flag(rows[0].enabled);
  chosen.set(id, { at: Date.now(), on });
  return on;
}

/** After an extension is switched, the next request asks again. */
export function forgetExtensionChoice(id?: string): void {
  if (id) chosen.delete(id);
  else chosen.clear();
}

/** Whether a module is on, and those it needs. */
export async function moduleOn(sql: Sql, id: string): Promise<boolean> {
  const module = MODULES.find((one) => one.id === id);
  if (!module || module.fixed) return true;
  if (!(await extensionChosen(sql, id))) return false;
  for (const need of module.needs ?? []) if (!(await moduleOn(sql, need))) return false;
  return true;
}

/** The permissions nobody has now, because they open a module that is off. */
export async function closedKeys(sql: Sql): Promise<string[]> {
  // It has none of them, and its own list says what there is.
  if (isLightHub(process.env)) return [];
  const keys: string[] = [];
  for (const { id, opens } of MODULES) if (opens && !(await moduleOn(sql, id))) keys.push(opens);
  return keys;
}

/** The kinds of notices of the modules that are off: one that ends in `*`, all that start like it. */
export async function silentKinds(sql: Sql): Promise<string[]> {
  if (isLightHub(process.env)) return [];
  const kinds: string[] = [];
  for (const { id, notices } of MODULES)
    if (notices && !(await moduleOn(sql, id))) kinds.push(...notices);
  return kinds;
}

export const MODULE_OFF = "Esta parte de Grafito está desactivada.";
