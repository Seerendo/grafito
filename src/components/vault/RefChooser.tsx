import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { eventWhen } from "@/app/table-refs";
import {
  cellRefs,
  isMultiple,
  refKey,
  type CellRef,
  type CellValue,
  type RefType,
} from "@/domain/vault/table";
import type { RefChoice } from "@/server/table-refs";
import { tableRefChoices } from "@/server/table.functions";

const PLACEHOLDER: Record<RefType, string> = {
  relation: "Buscar filas",
  user: "Buscar usuarios",
  event: "Buscar eventos",
};

/** A column whose cells point to rows, people or events. */
export type RefField = {
  id: string;
  type: RefType;
  relatedTableId?: string | null;
  shownFieldId?: string | null;
  /** Without it, several; with false, a new choice replaces the one there was. */
  multiple?: boolean;
};

/** The references as the cell stores them, or null when none is left. */
const refsValue = (refs: CellRef[]): CellValue =>
  refs.length ? (refs as Exclude<CellValue, string | number | boolean | null>) : null;

/** Choose what a cell points to: what is chosen, a search, and what it finds. */
export function RefChooser({
  field,
  value,
  where,
  textOf,
  autoFocus = false,
  onChange,
  onFound,
  onEnter,
}: {
  field: RefField;
  value: CellValue;
  where: { docId: string; shareId?: string };
  textOf: (ref: CellRef) => string;
  autoFocus?: boolean;
  onChange: (value: CellValue) => void;
  /** What the choices say, so the cell can show it at once. */
  onFound: (choices: RefChoice[]) => void;
  onEnter?: () => void;
}) {
  const [found, setFound] = useState<RefChoice[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const { docId, shareId } = where;
  const { type } = field;
  const tableId = field.relatedTableId ?? null;
  const shownFieldId = field.shownFieldId ?? null;
  const chosen = cellRefs(value);
  const has = (ref: CellRef) =>
    chosen.some((item) => refKey(field.id, item) === refKey(field.id, ref));
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      const data = { docId, ...(shareId ? { shareId } : {}), type, tableId, shownFieldId, query };
      void tableRefChoices({ data })
        .then((result) => {
          if (!alive) return;
          setError(result.ok ? "" : result.error);
          setFound(result.ok ? result.choices : []);
          if (result.ok) onFound(result.choices);
        })
        .catch(() => {
          if (!alive) return;
          setError("No se pudo buscar. Comprueba la conexión y vuelve a intentarlo.");
          setFound([]);
        });
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // onFound only stores the names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, tableId, shownFieldId, query, docId, shareId]);
  const many = isMultiple(field);
  const toggle = (ref: CellRef) =>
    onChange(
      refsValue(
        has(ref)
          ? chosen.filter((item) => refKey(field.id, item) !== refKey(field.id, ref))
          : many
            ? [...chosen, ref]
            : [ref],
      ),
    );
  // Nothing is offered of the people until something is written.
  const waiting = type === "user" && query.trim().length < 2;
  return (
    <>
      {chosen.length ? (
        <div className="mb-2 flex flex-wrap gap-1">
          {chosen.map((ref) => (
            <span
              key={refKey(field.id, ref)}
              className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-line pr-1 pl-2 text-xs"
            >
              <span className="truncate">{textOf(ref)}</span>
              <button
                type="button"
                aria-label={t("Quitar")}
                onClick={() => toggle(ref)}
                className="grid size-5 shrink-0 place-items-center rounded-full text-faint hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <input
        autoFocus={autoFocus}
        value={query}
        aria-label={t(PLACEHOLDER[type])}
        placeholder={t(PLACEHOLDER[type])}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          onEnter?.();
        }}
        className="h-9 w-full rounded-md border border-line bg-inset px-2 outline-none"
      />
      <ul className="mt-1 max-h-56 overflow-y-auto">
        {(waiting ? [] : (found ?? [])).map((choice) => (
          <li key={refKey(field.id, choice.ref)}>
            <button
              type="button"
              aria-pressed={has(choice.ref)}
              onClick={() => toggle(choice.ref)}
              className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-elevated ${has(choice.ref) ? "text-accent" : ""}`}
            >
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {choice.when ? (
                <span className="shrink-0 text-xs text-faint">{eventWhen(choice.when)}</span>
              ) : null}
              {has(choice.ref) ? <Check className="size-3.5 shrink-0" /> : null}
            </button>
          </li>
        ))}
        {error ? (
          <li className="px-2 py-2 text-xs text-muted">{t(error)}</li>
        ) : found?.length === 0 && !waiting ? (
          <li className="px-2 py-2 text-xs text-faint">{t("Nada coincide.")}</li>
        ) : null}
      </ul>
    </>
  );
}
