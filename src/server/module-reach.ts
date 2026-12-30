import type { Sql } from "@/lib/db";
import { flag, forgetExtensionChoice } from "./switches.ts";

/** Which organizations have each module (migrations/0138_modules_by_org.sql). */
export type Reach = {
  /** Only those of `orgIds`, and the ones below them. */
  some: boolean;
  orgIds: string[];
  /** Whether whoever is in none has it, when only some do. */
  withoutOrg: boolean;
};

export const EVERYONE: Reach = { some: false, orgIds: [], withoutOrg: true };

export async function readAllReach(sql: Sql): Promise<Map<string, Reach>> {
  const [plugins, orgs] = await Promise.all([
    sql<{ id: string; scope: string; without_org: unknown }>`
      select id, scope, without_org from app_plugin`,
    sql<{ module_id: string; org_id: string }>`
      select module_id, org_id from module_org order by module_id, org_id`,
  ]);
  return new Map(
    plugins.map((plugin) => [
      plugin.id,
      {
        some: plugin.scope === "chosen",
        orgIds: orgs.filter((org) => org.module_id === plugin.id).map((org) => org.org_id),
        withoutOrg: flag(plugin.without_org),
      },
    ]),
  );
}

export const readReach = async (sql: Sql, id: string): Promise<Reach> =>
  (await readAllReach(sql)).get(id) ?? EVERYONE;

/** False when there is no such module. Left for all, those that were chosen are forgotten. */
export async function saveReach(
  sql: Sql,
  id: string,
  { some, orgIds, withoutOrg }: Omit<Reach, "withoutOrg"> & { withoutOrg?: boolean },
): Promise<boolean> {
  const saved = await sql.transaction(async (tx) => {
    const [plugin] = await tx`
      update app_plugin set scope = ${some ? "chosen" : "all"},
        without_org = coalesce(${withoutOrg ?? null}::boolean, without_org)
      where id = ${id} returning id`;
    if (!plugin) return false;
    await tx`delete from module_org where module_id = ${id}`;
    if (some)
      await tx`
        insert into module_org (module_id, org_id) select ${id}, id from app_org
        where id = any(string_to_array(${orgIds.join("\n")}, E'\\n'))`;
    return true;
  });
  forgetExtensionChoice(id);
  return saved;
}
