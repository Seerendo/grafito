import type { Sql } from "@/lib/db";
import { isLightHub } from "../domain/federation/light.ts";
import { MODULES } from "../domain/modules/catalog.ts";
import { holders } from "../domain/modules/module.ts";

/**
 * What an administrator turned on and off (the app_plugin table), and nothing else: whether the
 * service of an extension answers is in extensions.ts, and what is refused in modules.ts.
 */

export const flag = (value: unknown): boolean =>
  value === true || value === "t" || value === "true" || value === 1;

/** Asked on every request, of all at once: one question however many modules there are. */
const CHOSEN_MS = 5_000;
type Choice = { on: boolean; some: boolean };
let chosen: { at: number; all: Promise<Map<string, Choice>> } | null = null;
/** Of whoever is asked about, which of the modules chosen for some organizations are for them. */
const places = new Map<string, { at: number; open: Promise<Map<string, boolean>> }>();
const MOST_PLACES = 20_000;

async function choiceOf(sql: Sql, id: string): Promise<Choice> {
  if (!chosen || Date.now() - chosen.at >= CHOSEN_MS) {
    const all = sql<{ id: string; enabled: unknown; scope?: string }>`
      select * from app_plugin`.then(
      (rows) =>
        new Map(
          rows.map((row) => [row.id, { on: flag(row.enabled), some: row.scope === "chosen" }]),
        ),
    );
    const mine = { at: Date.now(), all };
    chosen = mine;
    // What could not be read is asked again.
    all.catch(() => {
      if (chosen === mine) chosen = null;
    });
  }
  return (await chosen.all).get(id) ?? { on: true, some: false };
}

/** Whether an extension is switched on. One without a row is. */
export async function extensionChosen(sql: Sql, id: string): Promise<boolean> {
  return !isLightHub(process.env) && (await choiceOf(sql, id)).on;
}

/** After an extension is switched, the next request asks again. */
export function forgetExtensionChoice(): void {
  chosen = null;
  places.clear();
}

/** Whether a module is on, and those it needs. */
export async function moduleOn(sql: Sql, id: string): Promise<boolean> {
  const module = MODULES.find((one) => one.id === id);
  if (!module || module.fixed) return true;
  if (!(await extensionChosen(sql, id))) return false;
  for (const need of module.needs ?? []) if (!(await moduleOn(sql, need))) return false;
  return true;
}

/**
 * Whether a module is on for a vault: that of a person, by the organizations they are in, or that
 * of a workspace, by its own. It is also what a person may use that is of no place.
 */
export async function moduleOnFor(sql: Sql, id: string, owner: string): Promise<boolean> {
  const module = MODULES.find((one) => one.id === id);
  if (!module || module.fixed) return true;
  if (isLightHub(process.env)) return false;
  const { on, some } = await choiceOf(sql, id);
  if (!on || (some && !(await openTo(sql, id, owner)))) return false;
  for (const need of module.needs ?? []) if (!(await moduleOnFor(sql, need, owner))) return false;
  return true;
}

async function openTo(sql: Sql, id: string, owner: string): Promise<boolean> {
  const hit = places.get(owner);
  if (hit && Date.now() - hit.at < CHOSEN_MS) {
    const on = (await hit.open).get(id);
    // Whoever is put in their first project hears of it at once.
    if (on || (on === false && id !== "proyectos")) return on;
  }
  const open = sql<{ id: string; open: unknown }>`
    select id, module_open(id, ${owner}) as open from app_plugin where scope = 'chosen'
  `.then((rows) => new Map(rows.map((row) => [row.id, flag(row.open)])));
  if (places.size > MOST_PLACES) places.clear();
  const mine = { at: Date.now(), open };
  places.set(owner, mine);
  open.catch(() => {
    if (places.get(owner) === mine) places.delete(owner);
  });
  return (await open).get(id) ?? false;
}

/** The same for what is of an organization by itself, as a project. */
export async function moduleOnOrg(sql: Sql, id: string, orgId: string): Promise<boolean> {
  if (!(await moduleOn(sql, id))) return false;
  if (!(await choiceOf(sql, id)).some) return true;
  const [row] = await sql<{ open: unknown }>`select module_open_org(${id}, ${orgId}) as open`;
  return flag(row?.open);
}

/** The permissions a person goes without now, because they open a module that is off for them. */
export async function closedKeys(sql: Sql, owner: string): Promise<string[]> {
  // It has none of them, and its own list says what there is.
  if (isLightHub(process.env)) return [];
  const keys: string[] = [];
  for (const { id, opens, key } of MODULES) {
    // Off for all, those without `opens` say it by themselves.
    if (opens ? !(await moduleOnFor(sql, id, owner)) : key && (await notTheirs(sql, id, owner)))
      keys.push(opens ?? key!);
  }
  return keys;
}

const notTheirs = async (sql: Sql, id: string, owner: string): Promise<boolean> =>
  (await moduleOn(sql, id)) && !(await moduleOnFor(sql, id, owner));

/** The permissions that go by the place of a document. */
const PLACED = MODULES.flatMap(({ id, opens, key, placed }) => {
  const goes = opens ?? key;
  return placed && goes ? [{ id, opens: goes }] : [];
});

/** Whether it goes by where something is, and not by who looks. */
export const isPlaced = (id: string): boolean =>
  MODULES.some((module) => module.id === id && module.placed);

/** Of those, which nobody has in that vault now. */
export async function closedAt(
  sql: Sql,
  owner: string,
): Promise<{ placed: string[]; closed: string[] }> {
  const closed: string[] = [];
  for (const { id, opens } of PLACED) if (!(await moduleOnFor(sql, id, owner))) closed.push(opens);
  return { placed: PLACED.map(({ opens }) => opens), closed };
}

/** The kinds of notices of the modules that are off for them: one that ends in `*`, all that start like it. */
export async function silentKinds(sql: Sql, owner: string): Promise<string[]> {
  if (isLightHub(process.env)) return [];
  const kinds: string[] = [];
  // What is told of a document is of where it is, and not of who hears it.
  for (const { id, notices, placed } of MODULES)
    if (notices && !(placed ? await moduleOn(sql, id) : await moduleOnFor(sql, id, owner)))
      kinds.push(...notices);
  return kinds;
}

/** Of some people, those who are told of something: they have what it is about. */
export async function listeners(
  sql: Sql,
  kind: string,
  people: readonly string[],
): Promise<readonly string[]> {
  const id = holders(MODULES, "notices", kind)[0];
  const module = MODULES.find((one) => one.id === id);
  if (!module || module.fixed || !people.length) return people;
  if (!(await moduleOn(sql, module.id))) return [];
  if (module.placed || !(await choiceOf(sql, module.id)).some) return people;
  const rows = await sql<{ id: string }>`
    select id from "user" where id = any(string_to_array(${people.join("\n")}, E'\\n'))
      and module_open(${module.id}, id)
  `;
  return rows.map((row) => row.id);
}

export const MODULE_OFF = "Esta parte de Grafito está desactivada.";
