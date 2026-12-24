import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { unpackRows } from "@/domain/vault/app";
import { computeFormulas, type FormulaRun } from "@/domain/vault/formula";
import {
  cellRefs,
  refKey,
  type TableField,
  type TableRow,
  type VaultRef,
} from "@/domain/vault/table";
import { publicAppTable } from "@/server/app-link.functions";
import { appRows } from "@/server/app.functions";
import { refText } from "@/app/table-refs";
import type { Reader } from "./TableDashboard";

/**
 * The rows an application shows. A table is asked for once, when the first page that uses it is
 * opened, with only the columns that page needs; nothing is asked for again until someone
 * presses the button to refresh.
 */

export type AppRows = {
  title: string;
  fields: TableField[];
  rows: TableRow[];
  /** The columns that came, or null for all. */
  columns: string[] | null;
  read: Reader;
  /** When an event starts, to put them in order. */
  startOf: (field: TableField, row: TableRow) => string;
  at: number;
};
export type AppRowsState = AppRows | { error: string };

/** `token`: the link of a published one, which gives only what its pages show, already read. */
export type AppWhere = { docId: string; shareId?: string; token?: string };
export type Wanted = { tableId: string; ownerId?: string; columns: string[] | null };

const ask = ({ token, ...where }: AppWhere, { tableId, ownerId, columns }: Wanted) =>
  token
    ? publicAppTable({ data: { token, tableId } })
    : appRows({ data: { ...where, tableId, ...(ownerId ? { ownerId } : {}), columns } });

const covers = (had: string[] | null, wanted: string[] | null) =>
  had === null || (wanted !== null && wanted.every((id) => had.includes(id)));

export function useAppTables(
  where: AppWhere,
  wanted: Wanted[],
  titleOf: (ref: VaultRef) => string,
) {
  const [tables, setTables] = useState<Record<string, AppRowsState>>({});
  const [loading, setLoading] = useState(false);
  const [turn, setTurn] = useState(0);
  const now = useRef(tables);
  now.current = tables;
  const names = useRef(titleOf);
  names.current = titleOf;
  const key = JSON.stringify(wanted);

  useEffect(() => {
    let alive = true;
    const missing = (JSON.parse(key) as Wanted[]).filter(({ tableId, columns }) => {
      const had = now.current[tableId];
      return !had || "error" in had || !covers(had.columns, columns);
    });
    if (!missing.length) return;
    setLoading(true);
    void (async () => {
      // One after another: several large tables at once would hold up everything else.
      for (const { tableId, ownerId, columns } of missing) {
        const had = now.current[tableId];
        const both =
          columns && had && "columns" in had && had.columns
            ? [...new Set([...had.columns, ...columns])]
            : columns;
        const result = await ask(where, { tableId, ownerId, columns: both }).catch(() => ({
          ok: false as const,
          error: t("No se pudo abrir la tabla."),
        }));
        if (!alive) return;
        const next: AppRowsState = result.ok
          ? {
              title: result.title,
              fields: result.fields,
              at: result.at,
              rows: unpackRows(result.packed),
              columns: where.token ? null : both,
              ...(result.events ? readerOf(result, names) : PLAIN),
            }
          : { error: t(result.error) };
        now.current = { ...now.current, [tableId]: next };
        setTables(now.current);
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, turn, where.docId, where.shareId, where.token]);

  const refresh = useCallback(() => {
    now.current = {};
    setTurn((value) => value + 1);
  }, []);
  return { tables, loading, refresh };
}

/** Everything came said already: formulas worked out, and names instead of references. */
const PLAIN: Pick<AppRows, "read" | "startOf"> = {
  read: {
    cellOf: (row, field) => row.cells[field.id] ?? null,
    refTextOf: () => () => "",
    labelOf: () => "",
  },
  startOf: () => "",
};

function readerOf(
  data: Extract<Awaited<ReturnType<typeof appRows>>, { ok: true }>,
  names: { current: (ref: VaultRef) => string },
): Pick<AppRows, "read" | "startOf"> {
  const { fields } = data;
  const refs = { labels: data.labels, events: data.events };
  const runs = new Map<string, FormulaRun>();
  return {
    read: {
      cellOf: (row, field) => {
        if (field.type !== "formula") return row.cells[field.id] ?? null;
        let run = runs.get(row.id);
        if (!run) runs.set(row.id, (run = computeFormulas(fields, row.cells)));
        return run.values[field.id] ?? null;
      },
      refTextOf: (field) => (ref) => refText(field.id, ref, refs),
      labelOf: (ref) => names.current(ref),
    },
    startOf: (field, row) =>
      String(
        cellRefs(row.cells[field.id] ?? null)
          .map((ref) => refs.events[refKey(field.id, ref)]?.start)
          .find((start) => start !== undefined) ?? "",
      ),
  };
}
