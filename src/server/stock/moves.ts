import type { MoveKind, StockMove } from "@/domain/stock";
import type { Sql } from "@/lib/db";
import { notice } from "@/server/notices";
import { requireOrg, StockError, type StockContext } from "./door";

const PAGE = 50;

export type MoveInput = {
  /** Made by who sends it: the same one twice is one movement. */
  id: string;
  itemId: string;
  kind: MoveKind;
  fromId?: string;
  toId?: string;
  /** In a count, what there is. */
  quantity: string;
  reason: string;
};

type Told = { orgId: string; name: string; low: boolean };

/** One movement: what there is changes with it, or neither does. */
export async function recordMove(context: StockContext, input: MoveInput) {
  const { sql, actor } = context;
  if (!actor.moves) throw new StockError("No tienes permiso para registrar movimientos.");
  const [owner] = await sql<{ org_id: string }>`
    select org_id from stock_item where id = ${input.itemId}`;
  if (!owner) throw new StockError("Ese artículo ya no está.");
  await requireOrg(context, owner.org_id);
  const told = await sql.transaction((tx) => apply(tx, context, input, owner.org_id));
  if (told?.low)
    await notice(sql, {
      kind: "stock-low",
      actorId: actor.id,
      actor: actor.name,
      title: told.name,
      people: await keepers(sql, told.orgId),
      target: { view: { kind: "module", id: "stock", place: input.itemId } },
      once: true,
    });
  return { id: input.id };
}

async function apply(
  tx: Sql,
  { actor }: StockContext,
  input: MoveInput,
  orgId: string,
): Promise<Told | null> {
  // The movements of an item go one after another: two at once never take the same.
  const [item] = await tx<{ name: string; archived: boolean; minimum: unknown }>`
    select name, archived, minimum from stock_item where id = ${input.itemId} for update`;
  if (!item) throw new StockError("Ese artículo ya no está.");
  const done = await tx<{ item_id: string }>`select item_id from stock_move where id = ${input.id}`;
  if (done[0]) {
    if (done[0].item_id !== input.itemId) throw new StockError("No se pudo completar.");
    return null;
  }
  if (item.archived) throw new StockError("Ese artículo está archivado.");
  const total = async () =>
    Number(
      (
        await tx<{ total: unknown }>`
          select coalesce(sum(quantity), 0) as total from stock_level where item_id = ${input.itemId}`
      )[0]?.total,
    );
  const before = await total();

  const usable = async (id: string | undefined) => {
    // Held, so that nobody archives it meanwhile.
    const [place] = id
      ? await tx<{ archived: boolean }>`
          select archived from stock_place where id = ${id} and org_id = ${orgId} for share`
      : [];
    if (!id || !place || place.archived) throw new StockError("Elige un almacén que esté en uso.");
    return id;
  };
  let from: string | null = null;
  let to: string | null = null;
  let quantity = input.quantity;
  if (input.kind === "count") {
    const place = await usable(input.toId);
    const [found] = await tx<{ more: boolean; less: boolean; by: string }>`
      select ${input.quantity}::numeric > had.quantity as more,
        ${input.quantity}::numeric < had.quantity as less,
        abs(${input.quantity}::numeric - had.quantity)::text as by
      from (select coalesce((select quantity from stock_level
        where item_id = ${input.itemId} and place_id = ${place}), 0) as quantity) had`;
    quantity = found!.by;
    // One that finds what there was is written too: somebody went and looked.
    if (found!.less) from = place;
    else to = place;
  } else {
    if (Number(quantity) <= 0) throw new StockError("La cantidad tiene que ser mayor que cero.");
    if (input.kind !== "in") from = await usable(input.fromId);
    if (input.kind !== "out") to = await usable(input.toId);
    if (from && from === to) throw new StockError("Elige dos almacenes distintos.");
  }
  if (from) {
    const left = await tx`
      update stock_level set quantity = quantity - ${quantity}::numeric
      where item_id = ${input.itemId} and place_id = ${from} and quantity >= ${quantity}::numeric
      returning quantity`;
    if (!left.length) throw new StockError("No hay tantas existencias en ese almacén.");
  }
  if (to)
    await tx`
      insert into stock_level (item_id, place_id, quantity)
      values (${input.itemId}, ${to}, ${quantity}::numeric)
      on conflict (item_id, place_id) do update set
        quantity = stock_level.quantity + excluded.quantity`;
  await tx`
    insert into stock_move (id, org_id, item_id, kind, from_id, to_id, quantity, reason, actor_id,
      actor_name, created_at)
    values (${input.id}, ${orgId}, ${input.itemId}, ${input.kind}, ${from}, ${to},
      ${quantity}::numeric, ${input.reason}, ${actor.id}, ${actor.name}, ${Date.now()}::bigint)`;
  const minimum = item.minimum === null ? null : Number(item.minimum);
  const after = await total();
  return {
    orgId,
    name: item.name,
    low: minimum !== null && before >= minimum && after < minimum,
  };
}

/** Who keeps the stock of an organization: its people whose role sets it up. */
async function keepers(sql: Sql, orgId: string): Promise<string[]> {
  const rows = await sql<{ id: string }>`
    select m.user_id as id from app_org_member m join app_user_role r on r.user_id = m.user_id
    where m.org_id = ${orgId} and (r.role_id = 'admin' or (
      exists (select 1 from app_role_permission p
        where p.role_id = r.role_id and p.permission_key = 'stock.manage')
      and exists (select 1 from app_role_permission p
        where p.role_id = r.role_id and p.permission_key = 'stock.use')))`;
  return rows.map((row) => row.id);
}

export type MovesAsk = { orgId: string; itemId?: string; placeId?: string; before?: number };

export async function readMoves(context: StockContext, ask: MovesAsk) {
  await requireOrg(context, ask.orgId);
  const rows = await context.sql<
    Omit<StockMove, "quantity" | "at" | "seq"> & { quantity: unknown; at: unknown; seq: unknown }
  >`
    select m.id, m.seq, m.kind, m.item_id as "itemId", i.code, i.name as item, i.unit,
      f.name as "from", t.name as "to", m.quantity, m.reason, m.actor_name as actor,
      m.created_at as at
    from stock_move m join stock_item i on i.id = m.item_id
      left join stock_place f on f.id = m.from_id left join stock_place t on t.id = m.to_id
    where m.org_id = ${ask.orgId}
      and (${ask.itemId ?? null}::text is null or m.item_id = ${ask.itemId ?? null})
      and (${ask.placeId ?? null}::text is null
        or m.from_id = ${ask.placeId ?? null} or m.to_id = ${ask.placeId ?? null})
      and (${ask.before ?? null}::bigint is null or m.seq < ${ask.before ?? null}::bigint)
    order by m.seq desc limit ${PAGE + 1}`;
  return {
    moves: rows.slice(0, PAGE).map((row): StockMove => ({
      ...row,
      seq: Number(row.seq),
      quantity: Number(row.quantity),
      at: Number(row.at),
    })),
    more: rows.length > PAGE,
  };
}
