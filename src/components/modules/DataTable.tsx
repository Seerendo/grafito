import { ArrowDown, ArrowUp, Columns3 } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { PLAIN } from "./text";
import type { Column, useColumns } from "./use-columns";

/** The button that opens the choice of columns. */
export function ColumnsButton<Row>({
  columns,
  chosen,
}: {
  columns: readonly Column<Row>[];
  chosen: ReturnType<typeof useColumns<Row>>;
}) {
  const [open, setOpen] = useState(false);
  const { ids, choose, reset } = chosen;
  const rest = columns.filter((one) => !ids.includes(one.id)).map((one) => one.id);
  const move = (at: number, by: number) => {
    const next = [...ids];
    [next[at], next[at + by]] = [next[at + by]!, next[at]!];
    choose(next);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={PLAIN}>
        <Columns3 className="size-4" aria-hidden="true" />
        {t("Columnas")}
      </button>
      {open ? (
        <Modal title={t("Columnas")} onClose={() => setOpen(false)}>
          <ul data-ui="table-columns">
            {[...ids, ...rest].map((id, at) => {
              const name = t(columns.find((one) => one.id === id)!.name);
              const on = at < ids.length;
              return (
                <li key={id} className="flex min-h-11 items-center gap-1 text-sm">
                  <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
                    <input
                      type="checkbox"
                      checked={on}
                      // One stays: a table with none says nothing.
                      disabled={on && ids.length === 1}
                      onChange={() => choose(on ? ids.filter((one) => one !== id) : [...ids, id])}
                    />
                    <span className="truncate">{name}</span>
                  </label>
                  {on
                    ? (
                        [
                          [t("Subir {0}", { 0: name }), -1, at === 0, ArrowUp],
                          [t("Bajar {0}", { 0: name }), 1, at === ids.length - 1, ArrowDown],
                        ] as const
                      ).map(([label, by, last, Icon]) => (
                        <button
                          key={by}
                          type="button"
                          aria-label={label}
                          title={label}
                          disabled={last}
                          onClick={() => move(at, by)}
                          className="grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30"
                        >
                          <Icon className="size-4" aria-hidden="true" />
                        </button>
                      ))
                    : null}
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex justify-between gap-2">
            <button type="button" onClick={reset} className={PLAIN}>
              {t("Restablecer")}
            </button>
            <button type="button" onClick={() => setOpen(false)} className={PLAIN}>
              {t("Listo")}
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

/**
 * Rows of a module. A click chooses one, and what is done with it is in a bar outside: there are no
 * buttons in the table. A double click or Enter opens it, the arrows go from one to the next, and
 * Escape lets it go.
 */
export function DataTable<Row>({
  name,
  label,
  columns,
  rows,
  keyOf,
  chosen,
  onChoose,
  onOpen,
  closed,
  order,
  onOrder,
}: {
  name: string;
  label: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  keyOf: (row: Row) => string;
  /** The key of the one that is chosen, or "": what is done with it is outside the table. */
  chosen: string;
  onChoose: (key: string) => void;
  onOpen: (row: Row) => void;
  /** One that whoever looks may not open. */
  closed?: (row: Row) => boolean;
  order?: string;
  onOrder?: (order: string) => void;
}) {
  const keys = (event: KeyboardEvent<HTMLTableRowElement>, row: Row) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter") onOpen(row);
    else if (event.key === "Escape" && chosen) onChoose("");
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const { nextElementSibling, previousElementSibling } = event.currentTarget;
      const next = event.key === "ArrowDown" ? nextElementSibling : previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    } else return;
    event.preventDefault();
  };
  const cell = "border-b border-line px-4 py-2 text-left align-middle";
  return (
    <div className="h-full overflow-auto">
      <table
        data-ui={name}
        aria-label={label}
        className="w-full border-separate border-spacing-0 text-sm"
      >
        <thead>
          <tr>
            {columns.map(({ id, name, sorts }) => {
              const at = sorts && order ? sorts.indexOf(order) : -1;
              const up = at >= 0 && !sorts![at]!.startsWith("-");
              return (
                <th
                  key={id}
                  scope="col"
                  aria-sort={at < 0 ? undefined : up ? "ascending" : "descending"}
                  className={`${cell} sticky top-0 z-10 bg-surface text-xs font-medium whitespace-nowrap text-muted`}
                >
                  {sorts && onOrder ? (
                    <button
                      type="button"
                      onClick={() => onOrder(sorts[at === 0 ? 1 : 0])}
                      className="inline-flex min-h-8 items-center gap-1 hover:text-fg"
                    >
                      {t(name)}
                      {at < 0 ? null : up ? (
                        <ArrowUp className="size-3" aria-hidden="true" />
                      ) : (
                        <ArrowDown className="size-3" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    t(name)
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = keyOf(row);
            return (
              <tr
                key={key}
                tabIndex={0}
                data-row={key}
                data-closed={closed?.(row) ? "" : undefined}
                aria-selected={chosen === key}
                onFocus={(event) => {
                  // Coming back to it from outside does not choose again what was let go.
                  if (event.currentTarget.matches(":focus-visible")) onChoose(key);
                }}
                onClick={() => onChoose(key)}
                onDoubleClick={() => {
                  window.getSelection()?.removeAllRanges();
                  onOpen(row);
                }}
                onKeyDown={(event) => keys(event, row)}
                className="cursor-default outline-none hover:bg-elevated/60 focus-visible:shadow-[inset_2px_0_0_var(--color-accent)] aria-selected:bg-accent/10"
              >
                {columns.map(({ id, cell: draw, long }) => {
                  const value = draw(row);
                  return (
                    <td
                      key={id}
                      title={long && typeof value === "string" ? value : undefined}
                      className={`${cell} ${long ? "max-w-80 truncate" : "whitespace-nowrap"}`}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
