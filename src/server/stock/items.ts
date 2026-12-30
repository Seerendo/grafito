import { randomUUID } from "node:crypto";
import type { StockItem, StockPlace } from "@/domain/stock";
import { likePattern } from "@/domain/log-filter";
import { logActivity } from "@/server/audit";
import { requireOrg, StockError, type StockContext } from "./door";

const PAGE = 50;

const requireManager = ({ actor }: StockContext) => {
  if (!actor.manages) throw new StockError("No tienes permiso para configurar el inventario.");
};
const note = ({ sql, actor }: StockContext, message: string) =>
  logActivity(sql, { actorId: actor.id, actorName: actor.name, area: "Inventario", message });

type Row = Omit<StockItem, "minimum" | "total" | "levels"> & {
  minimum: unknown;
  total: unknown;
  levels: { placeId: string; quantity: unknown }[] | string | null;
};
const itemOf = (row: Row): StockItem => {
  const levels = typeof row.levels === "string" ? JSON.parse(row.levels) : (row.levels ?? []);
  return {
    id: row.id,
    orgId: row.orgId,
    code: row.code,
    name: row.name,
    unit: row.unit,
    minimum: row.minimum === null ? null : Number(row.minimum),
    archived: row.archived,
    version: Number(row.version),
    total: Number(row.total),
    levels: levels.map((level: { placeId: string; quantity: unknown }) => ({
      placeId: level.placeId,
      quantity: Number(level.quantity),
    })),
  };
};

export type ItemsAsk = {
  orgId: string;
  query: string;
  placeId?: string;
  low: boolean;
  archived: boolean;
  page: number;
};

export async function readItems(context: StockContext, ask: ItemsAsk, only?: string) {
  const { sql } = context;
  await requireOrg(context, ask.orgId);
  const like = likePattern(ask.query);
  const rows = await sql<Row>`
    select i.id, i.org_id as "orgId", i.code, i.name, i.unit, i.minimum, i.archived, i.version,
      coalesce(l.total, 0) as total, l.levels
    from stock_item i left join lateral (
      select sum(s.quantity) as total,
        json_agg(json_build_object('placeId', s.place_id, 'quantity', s.quantity))
          filter (where s.quantity > 0) as levels
      from stock_level s where s.item_id = i.id
    ) l on true
    where i.org_id = ${ask.orgId}
      and (${only ?? null}::text is null or i.id = ${only ?? null})
      and (${only ?? null}::text is not null or i.archived = ${ask.archived}::boolean)
      and (${ask.query} = '' or i.name ilike ${like} or i.code ilike ${like})
      and (${ask.placeId ?? null}::text is null or exists (select 1 from stock_level s
        where s.item_id = i.id and s.place_id = ${ask.placeId ?? null} and s.quantity > 0))
      and (not ${ask.low}::boolean or (i.minimum is not null and coalesce(l.total, 0) < i.minimum))
    order by lower(i.name), i.id
    limit ${PAGE + 1} offset ${ask.page * PAGE}`;
  return { items: rows.slice(0, PAGE).map(itemOf), more: rows.length > PAGE };
}

/** One item, wherever it is: also what a notice opens. */
export async function readItem(context: StockContext, id: string) {
  const [row] = await context.sql<{ org_id: string }>`
    select org_id from stock_item where id = ${id}`;
  if (!row) throw new StockError("Ese artículo ya no está.");
  const ask = { orgId: row.org_id, query: "", low: false, archived: false, page: 0 };
  const { items } = await readItems(context, ask, id);
  return { item: items[0]! };
}

export async function readPlaces(context: StockContext, orgId: string): Promise<StockPlace[]> {
  await requireOrg(context, orgId);
  return context.sql<StockPlace>`
    select id, name, archived from stock_place where org_id = ${orgId}
    order by archived, lower(name)`;
}

const taken = (error: unknown) => (error as { code?: string }).code === "23505";

export type PlaceInput = { id?: string; orgId: string; name: string; archived: boolean };

export async function savePlace(context: StockContext, input: PlaceInput) {
  requireManager(context);
  await requireOrg(context, input.orgId);
  const { sql } = context;
  const id = input.id ?? randomUUID();
  try {
    await sql.transaction(async (tx) => {
      if (!input.id) {
        await tx`insert into stock_place (id, org_id, name, created_at)
          values (${id}, ${input.orgId}, ${input.name}, ${Date.now()}::bigint)`;
        return;
      }
      const [place] = await tx`
        select 1 from stock_place where id = ${id} and org_id = ${input.orgId} for update`;
      if (!place) throw new StockError("Ese almacén ya no está.");
      if (input.archived) {
        const held = await tx`
          select 1 from stock_level where place_id = ${id} and quantity > 0 limit 1`;
        if (held.length) throw new StockError("Ese almacén todavía tiene existencias.");
      }
      await tx`update stock_place set name = ${input.name}, archived = ${input.archived}
        where id = ${id}`;
    });
  } catch (error) {
    if (taken(error)) throw new StockError("Ya hay un almacén con ese nombre.");
    throw error;
  }
  await note(context, `Guardó el almacén ${input.name}`);
  return { id };
}

export type ItemInput = {
  id?: string;
  version?: number;
  orgId: string;
  code: string;
  name: string;
  unit: string;
  minimum: string | null;
  archived: boolean;
};

export async function saveItem(context: StockContext, input: ItemInput) {
  requireManager(context);
  await requireOrg(context, input.orgId);
  const { sql } = context;
  const id = input.id ?? randomUUID();
  const now = Date.now();
  try {
    await sql.transaction(async (tx) => {
      if (!input.id) {
        await tx`
          insert into stock_item (id, org_id, code, name, unit, minimum, created_at, updated_at)
          values (${id}, ${input.orgId}, ${input.code}, ${input.name}, ${input.unit},
            ${input.minimum}::numeric, ${now}::bigint, ${now}::bigint)`;
        return;
      }
      const [item] = await tx<{ version: number }>`
        select version from stock_item where id = ${id} and org_id = ${input.orgId} for update`;
      if (!item) throw new StockError("Ese artículo ya no está.");
      if (Number(item.version) !== input.version)
        throw new StockError("Otra persona cambió este artículo. Ábrelo de nuevo.");
      if (input.archived) {
        const held = await tx`
          select 1 from stock_level where item_id = ${id} and quantity > 0 limit 1`;
        if (held.length) throw new StockError("Ese artículo todavía tiene existencias.");
      }
      await tx`
        update stock_item set code = ${input.code}, name = ${input.name}, unit = ${input.unit},
          minimum = ${input.minimum}::numeric, archived = ${input.archived},
          version = version + 1, updated_at = ${now}::bigint
        where id = ${id}`;
    });
  } catch (error) {
    if (taken(error)) throw new StockError("Ya hay un artículo con ese código.");
    throw error;
  }
  await note(context, `Guardó el artículo ${input.code}`);
  return { id };
}
