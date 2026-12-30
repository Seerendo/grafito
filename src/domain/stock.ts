/** The words and the rules of the stock that server and browser share. */
export const MOVE_KINDS = ["in", "out", "transfer", "count"] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
export const MOVE_NAMES: Record<MoveKind, string> = {
  in: "Entrada",
  out: "Salida",
  transfer: "Traslado",
  count: "Recuento",
};

/**
 * A quantity as it is written, with a comma or a point and up to three decimals; null if it is not
 * one. It stays text, so that the database adds exactly what was written.
 */
export function readQuantity(text: string): string | null {
  const plain = text.trim().replace(",", ".");
  return /^\d{1,9}(\.\d{1,3})?$/.test(plain) ? plain : null;
}

export type StockOrg = { id: string; name: string };
export type StockPlace = { id: string; name: string; archived: boolean };
export type StockLevel = { placeId: string; quantity: number };
export type StockItem = {
  id: string;
  orgId: string;
  code: string;
  name: string;
  unit: string;
  minimum: number | null;
  archived: boolean;
  version: number;
  total: number;
  levels: StockLevel[];
};
export type StockMove = {
  id: string;
  seq: number;
  kind: MoveKind;
  itemId: string;
  code: string;
  item: string;
  unit: string;
  from: string | null;
  to: string | null;
  quantity: number;
  reason: string;
  actor: string;
  at: number;
};
