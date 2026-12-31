import { useState, type ReactNode } from "react";

export type Column<Row> = {
  id: string;
  name: string;
  cell: (row: Row) => ReactNode;
  /** Not among the ones a person starts with. */
  extra?: boolean;
  /** What it sorts by, first one way and then the other; `-` in front, downwards. */
  sorts?: readonly [string, string];
  /** A long text: cut in the table, whole when the pointer is on it. */
  long?: boolean;
};

const storeOf = (id: string) => `grafito.table.${id}`;
const startOf = <Row>(columns: readonly Column<Row>[]) =>
  columns.filter((one) => !one.extra).map((one) => one.id);

/** The columns of a table this person sees, and in what order; kept in this browser. */
export function useColumns<Row>(id: string, columns: readonly Column<Row>[]) {
  const [ids, setIds] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storeOf(id)) ?? "null");
      const order: unknown[] = Array.isArray(saved) ? saved : [];
      const known = columns.filter((one) => order.includes(one.id)).map((one) => one.id);
      if (known.length) return known.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    } catch {
      // Those it starts with.
    }
    return startOf(columns);
  });
  const choose = (next: string[]) => {
    setIds(next);
    try {
      localStorage.setItem(storeOf(id), JSON.stringify(next));
    } catch {
      // They stay for as long as the window.
    }
  };
  return {
    shown: ids.flatMap((one) => columns.find((column) => column.id === one) ?? []),
    ids,
    choose,
    reset: () => choose(startOf(columns)),
  };
}
