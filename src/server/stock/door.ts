import type { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import type { StockOrg } from "@/domain/stock";
import type { Sql } from "@/lib/db";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { MODULE_OFF, moduleOn } from "@/server/switches";

/** The way in of every server function of the stock. */
export class StockError extends Error {}

export type StockActor = {
  id: string;
  name: string;
  /** An administrator of the system sees that of every organization. */
  passes: boolean;
  moves: boolean;
  manages: boolean;
};
export type StockContext = { sql: Sql; actor: StockActor };

/** The organizations whose stock a person sees: theirs, of those that have the module. */
export async function stockOrgs({ sql, actor }: StockContext): Promise<StockOrg[]> {
  return sql<StockOrg>`
    select o.id, o.name from app_org o
    where (${actor.passes}::boolean or exists (
        select 1 from app_org_member m where m.org_id = o.id and m.user_id = ${actor.id}))
      and module_open_org('inventario', o.id)
    order by lower(o.name)`;
}

/** Not there and not allowed are the same answer. */
export async function requireOrg(context: StockContext, orgId: string): Promise<void> {
  const { sql, actor } = context;
  const found = await sql`
    select 1 from app_org o where o.id = ${orgId}
      and (${actor.passes}::boolean or exists (
        select 1 from app_org_member m where m.org_id = o.id and m.user_id = ${actor.id}))
      and module_open_org('inventario', o.id)`;
  if (!found.length) throw new StockError("No tienes acceso al inventario de esa organización.");
}

export async function openStock(userId: string): Promise<StockContext> {
  const sql = await requireLease(userId);
  if (!(await moduleOn(sql, "inventario"))) throw new StockError(MODULE_OFF);
  const profile = await readUserProfile(sql, userId);
  if (!allows(profile, PERMISSION.stockUse))
    throw new StockError("No tienes permiso para ver el inventario.");
  return {
    sql,
    actor: {
      id: userId,
      name: profile.displayName || profile.loginName || "Alguien",
      passes: profile.roleId === "admin",
      moves: allows(profile, PERMISSION.stockMove),
      manages: allows(profile, PERMISSION.stockManage),
    },
  };
}

/** The shape is that of its validator, which has read the data already: here it gives the type. */
export function stockDoor<Input, Output extends object>(
  _shape: z.ZodType<Input>,
  run: (context: StockContext, input: Input) => Promise<Output>,
) {
  return async ({ context, data }: { context: { userId: string }; data: Input }) => {
    try {
      return { ok: true as const, ...(await run(await openStock(context.userId), data)) };
    } catch (error) {
      if (error instanceof StockError) return { ok: false as const, error: error.message };
      console.error("[stock]", error);
      return { ok: false as const, error: "No se pudo completar." };
    }
  };
}
