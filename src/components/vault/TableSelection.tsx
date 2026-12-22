import { Copy, CopyPlus, Download, Pencil, Printer, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import type { CellValue, TableField } from "@/domain/vault/table";

/** What is done with the chosen rows of a table: it takes the place of the table's own tools. */
export type RowActions = {
  /** Only for who edits the table. */
  onSet?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onCopy: () => void;
  onCsv: () => void;
  onPaper?: () => void;
  onClear: () => void;
};

export function SelectionBar({
  count,
  busy,
  onSet,
  onDuplicate,
  onDelete,
  onCopy,
  onCsv,
  onPaper,
  onClear,
}: RowActions & { count: number; busy: boolean }) {
  const tool = (icon: ReactNode, label: string, onClick: () => void) => (
    <button
      type="button"
      title={label}
      disabled={busy}
      onClick={onClick}
      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50"
    >
      {icon}
      <span className="hidden xl:inline">{label}</span>
      <span className="sr-only xl:hidden">{label}</span>
    </button>
  );
  return (
    <div
      role="toolbar"
      aria-label={t("Filas elegidas")}
      data-ui="table-selection"
      className="ml-auto flex flex-wrap items-center gap-1.5"
    >
      <button
        type="button"
        onClick={onClear}
        title={t("Quitar la selección")}
        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-accent/15 px-3 text-sm text-fg hover:bg-accent/25"
      >
        <X className="size-4" />
        <span role="status">{count === 1 ? t("1 elegida") : t("{n} elegidas", { n: count })}</span>
      </button>
      {onSet ? tool(<Pencil className="size-4" />, t("Cambiar un valor"), onSet) : null}
      {onDuplicate ? tool(<CopyPlus className="size-4" />, t("Duplicar"), onDuplicate) : null}
      {tool(<Copy className="size-4" />, t("Copiar"), onCopy)}
      {tool(<Download className="size-4" />, t("Exportar CSV"), onCsv)}
      {onPaper ? tool(<Printer className="size-4" />, t("Imprimir o exportar PDF"), onPaper) : null}
      {onDelete ? (
        <button
          type="button"
          disabled={busy}
          onClick={onDelete}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-danger/40 px-3 text-sm text-danger hover:bg-danger/10 disabled:opacity-50"
        >
          <Trash2 className="size-4" />
          {count === 1 ? t("Borrar 1 fila") : t("Borrar {n} filas", { n: count })}
        </button>
      ) : null}
    </div>
  );
}

/** One value for a column of all the chosen rows. `cell` draws the cell of the table itself. */
export function SetValueDialog({
  fields,
  count,
  cell,
  onSave,
  onClose,
}: {
  /** The columns that can be given one: not formulas, nor what is different in each row. */
  fields: TableField[];
  count: number;
  cell: (field: TableField, value: CellValue, onChange: (value: CellValue) => void) => ReactNode;
  onSave: (field: TableField, value: CellValue) => void;
  onClose: () => void;
}) {
  const [fieldId, setFieldId] = useState(fields[0]?.id ?? "");
  const [value, setValue] = useState<CellValue>(null);
  const field = fields.find((item) => item.id === fieldId);
  return (
    <Modal title={t("Cambiar un valor")} onClose={onClose}>
      <p className="text-sm text-muted">
        {count === 1
          ? t("El valor que pongas queda en la fila elegida.")
          : t("El valor que pongas queda en las {n} filas elegidas.", { n: count })}
      </p>
      <label className="mt-3 block text-sm">
        <span className="text-xs text-faint">{t("Columna")}</span>
        <select
          value={fieldId}
          onChange={(event) => {
            setFieldId(event.target.value);
            setValue(null);
          }}
          className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none"
        >
          {fields.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-3 text-sm">
        <span className="text-xs text-faint">{t("Valor (vacío, lo borra)")}</span>
        {field ? (
          <table
            data-ui="set-value"
            className="mt-1 w-full table-fixed border-separate border-spacing-0 rounded-md border border-line bg-inset [&_td]:h-10 [&_td]:border-0"
          >
            <tbody>
              <tr key={field.id}>{cell(field, value, setValue)}</tr>
            </tbody>
          </table>
        ) : null}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
        >
          {t("Cancelar")}
        </button>
        <button
          type="button"
          disabled={!field}
          onClick={() => field && onSave(field, value)}
          className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {t("Guardar")}
        </button>
      </div>
    </Modal>
  );
}
