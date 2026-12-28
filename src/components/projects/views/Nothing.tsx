import { ListTodo } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";

/** What a view says when it is empty, and what can be done about it. */
export type Blank = { text: string; action?: ReactNode };

/** An empty view: because of its filters, which can be taken away, or because there is nothing. */
export function Nothing({ onClear, blank }: { onClear: (() => void) | null; blank?: Blank }) {
  return (
    <div
      data-ui="work-nothing"
      className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center"
    >
      <ListTodo aria-hidden="true" className="size-9 text-faint" />
      <p className="max-w-md text-sm text-muted">
        {onClear
          ? t("Ningún paquete cumple los filtros.")
          : (blank?.text ?? t("No hay ningún paquete así."))}
      </p>
      {onClear ? (
        <button type="button" onClick={onClear} className={PLAIN}>
          {t("Quitar los filtros")}
        </button>
      ) : (
        blank?.action
      )}
    </div>
  );
}
