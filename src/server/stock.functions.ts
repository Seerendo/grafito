import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MOVE_KINDS, readQuantity } from "@/domain/stock";
import { authMiddleware } from "@/lib/auth/middleware";
import { stockDoor, stockOrgs } from "@/server/stock/door";
import { readItem, readItems, readPlaces, saveItem, savePlace } from "@/server/stock/items";
import { readMoves, recordMove } from "@/server/stock/moves";

/** The stock (server/stock): what each organization keeps, where, and what moved it. */

const id = z.string().min(1).max(80);
const quantity = z
  .string()
  .max(20)
  .refine((text) => readQuantity(text) !== null)
  .transform((text) => readQuantity(text)!);

const nothing = z.object({});
export const stockReach = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(
    stockDoor(nothing, async (context) => ({
      orgs: await stockOrgs(context),
      may: { move: context.actor.moves, manage: context.actor.manages },
    })),
  );

const orgShape = z.object({ orgId: id });
export const stockPlaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => orgShape.parse(input))
  .handler(
    stockDoor(orgShape, async (context, { orgId }) => ({
      places: await readPlaces(context, orgId),
    })),
  );

const itemsShape = z.object({
  orgId: id,
  query: z.string().trim().max(120).default(""),
  placeId: id.optional(),
  low: z.boolean().default(false),
  archived: z.boolean().default(false),
  page: z.number().int().min(0).max(10_000).default(0),
});
export const stockItems = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => itemsShape.parse(input))
  .handler(stockDoor(itemsShape, readItems));

const oneShape = z.object({ id });
export const stockItem = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(stockDoor(oneShape, (context, ask) => readItem(context, ask.id)));

const movesShape = z.object({
  orgId: id,
  itemId: id.optional(),
  placeId: id.optional(),
  before: z.number().int().positive().optional(),
});
export const stockMoves = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => movesShape.parse(input))
  .handler(stockDoor(movesShape, readMoves));

const placeShape = z.object({
  id: id.optional(),
  orgId: id,
  name: z.string().trim().min(1).max(80),
  archived: z.boolean().default(false),
});
export const saveStockPlace = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => placeShape.parse(input))
  .handler(stockDoor(placeShape, savePlace));

const itemShape = z.object({
  id: id.optional(),
  version: z.number().int().positive().optional(),
  orgId: id,
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  unit: z.string().trim().max(20).default(""),
  minimum: quantity
    .nullable()
    .default(null)
    .transform((text) => (Number(text) > 0 ? text : null)),
  archived: z.boolean().default(false),
});
export const saveStockItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => itemShape.parse(input))
  .handler(stockDoor(itemShape, saveItem));

const moveShape = z.object({
  id: z.uuid(),
  itemId: id,
  kind: z.enum(MOVE_KINDS),
  fromId: id.optional(),
  toId: id.optional(),
  quantity,
  reason: z.string().trim().max(300).default(""),
});
export const recordStockMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(stockDoor(moveShape, recordMove));
