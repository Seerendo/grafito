import { ChevronDown, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { usePlacement } from "@/components/ui/use-placement";
import {
  filterKind,
  isBlank,
  periodOf,
  PERIODS,
  valueKey,
  type AppFilter,
  type Chosen,
  type Period,
  type SlicerLook,
} from "@/domain/vault/app";
import type { TableField } from "@/domain/vault/table";
import { grouper } from "./row-groups";
import type { AppRows } from "./use-app-tables";

/** What a page is filtered by, above its cards. */

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Values shown at once; the search finds the others. */
const MOST = 200;

export function AppFilters({
  filters,
  fieldOf,
  tableOf,
  chosen,
  onChoose,
  onRemove,
}: {
  filters: AppFilter[];
  fieldOf: (filter: AppFilter) => TableField | null;
  tableOf: (tableId: string) => AppRows | null;
  chosen: Record<string, Chosen>;
  onChoose: (next: Record<string, Chosen>) => void;
  /** While it is being designed. */
  onRemove?: (id: string) => void;
}) {
  const active = filters.some((filter) => !isBlank(chosen[filter.id]));
  return (
    <div
      role="group"
      aria-label={t("Filtros de la página")}
      className="mb-3 flex flex-wrap items-end gap-2"
    >
      {filters.map((filter) => {
        const field = fieldOf(filter);
        const set = (value: Chosen) => onChoose({ ...chosen, [filter.id]: value });
        return (
          <div key={filter.id} className="min-w-0">
            <div className="mb-1 flex h-5 items-center gap-1 text-xs text-muted">
              <span className="max-w-48 truncate">
                {field?.name ?? t("Columna que ya no está")}
              </span>
              {onRemove ? (
                <button
                  type="button"
                  aria-label={t("Quitar el filtro «{0}»", { 0: field?.name ?? "" })}
                  onClick={() => onRemove(filter.id)}
                  className="grid size-5 place-items-center rounded text-faint hover:bg-elevated hover:text-danger"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
            {!field ? (
              <span className="flex h-10 items-center text-sm text-faint">—</span>
            ) : filterKind(field) === "range" ? (
              <Range field={field} value={chosen[filter.id]} onChange={set} />
            ) : (
              <Values
                field={field}
                table={tableOf(filter.tableId)}
                value={chosen[filter.id]}
                onChange={set}
              />
            )}
          </div>
        );
      })}
      {active ? (
        <button
          type="button"
          onClick={() => onChoose({})}
          className="h-10 rounded-md px-3 text-sm text-accent hover:bg-elevated"
        >
          {t("Limpiar filtros")}
        </button>
      ) : null}
    </div>
  );
}

function Range({
  field,
  value,
  onChange,
}: {
  field: TableField;
  value: Chosen | undefined;
  onChange: (value: Chosen) => void;
}) {
  const range = value && "from" in value ? value : { from: "", to: "" };
  const input = (side: "from" | "to", label: string) => (
    <input
      type={field.type === "date" ? "date" : "number"}
      step="any"
      aria-label={`${field.name}: ${label}`}
      placeholder={label}
      value={range[side]}
      onChange={(event) => onChange({ ...range, [side]: event.target.value })}
      className={`h-10 min-w-0 rounded-md border border-line bg-inset px-2 text-sm outline-none placeholder:text-faint focus:border-accent ${field.type === "date" ? "w-36" : "w-24"}`}
    />
  );
  return (
    <div className="flex items-center gap-1">
      {input("from", t("Desde"))}
      <span className="text-faint">–</span>
      {input("to", t("Hasta"))}
    </div>
  );
}

function Values({
  field,
  table,
  value,
  onChange,
}: {
  field: TableField;
  table: AppRows | null;
  value: Chosen | undefined;
  onChange: (value: Chosen) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const chosen = value && "values" in value ? value.values : [];
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={field.name}
        disabled={!table}
        onClick={() => setOpen((shown) => !shown)}
        className={`flex h-10 max-w-60 min-w-32 items-center gap-2 rounded-md border bg-inset px-3 text-sm disabled:opacity-60 ${chosen.length ? "border-accent text-fg" : "border-line text-muted"}`}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {chosen.length === 0
            ? t("Todos")
            : chosen.length === 1
              ? chosen[0]
              : t("{n} elegidos", { n: chosen.length })}
        </span>
        <ChevronDown className="size-4 shrink-0" />
      </button>
      {open && table ? (
        <Options
          anchor={() => button.current}
          field={field}
          table={table}
          chosen={chosen}
          onChange={(values) => onChange({ values })}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

/** Every value of a column, in order. */
function useValues(field: TableField, table: AppRows) {
  return useMemo(() => {
    const groupsOf = grouper(field, "day", table.read);
    const found = new Map<string, { label: string; order: string | number }>();
    for (const row of table.rows)
      for (const group of groupsOf(row))
        if (!found.has(valueKey(group))) found.set(valueKey(group), group);
    return [...found]
      .map(([key, { label, order }]) => ({ key, label, order }))
      .sort((a, b) =>
        typeof a.order === "number" && typeof b.order === "number"
          ? a.order - b.order
          : a.label.localeCompare(b.label, undefined, { numeric: true }),
      );
  }, [field, table]);
}

const pressed = (chosen: string[], label: string) =>
  chosen.includes(label) ? chosen.filter((one) => one !== label) : [...chosen, label];

function Option({ label, on, onChange }: { label: string; on: boolean; onChange: () => void }) {
  return (
    <label className="flex min-h-9 items-center gap-2 rounded px-2 text-sm hover:bg-elevated">
      <input
        type="checkbox"
        checked={on}
        onChange={onChange}
        className="size-4 shrink-0 accent-[var(--color-accent)]"
      />
      <span className="truncate" title={label}>
        {label}
      </span>
    </label>
  );
}

type SlicerProps = {
  field: TableField;
  table: AppRows;
  value: Chosen | undefined;
  onChange: (value: Chosen) => void;
};

/** A filter among the components of a page, with its values in sight. */
export function Slicer({ look, ...props }: SlicerProps & { look: SlicerLook }) {
  if (filterKind(props.field) === "range")
    return look === "period" && props.field.type === "date" ? (
      <Periods {...props} />
    ) : (
      <Range {...props} />
    );
  if (look === "one") return <One {...props} />;
  if (look === "tabs") return <InSight tabs buttons {...props} />;
  return look === "menu" ? (
    <Values {...props} />
  ) : (
    <InSight buttons={look === "buttons"} {...props} />
  );
}

const PERIOD_NAME: Record<Period, string> = {
  today: "Hoy",
  week: "Esta semana",
  month: "Este mes",
  year: "Este año",
};
const CHIP =
  "h-9 max-w-full truncate rounded-md border border-line px-3 text-sm text-muted hover:bg-elevated hover:text-fg aria-pressed:border-accent aria-pressed:bg-accent/15 aria-pressed:text-fg";

/** The dates of now at a touch, and any others written. */
function Periods({ field, value, onChange }: SlicerProps) {
  const range = value && "from" in value ? value : { from: "", to: "" };
  return (
    <div role="group" aria-label={field.name} className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {PERIODS.map((period) => {
          const { from, to } = periodOf(period, new Date());
          const on = range.from === from && range.to === to;
          return (
            <button
              key={period}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? { from: "", to: "" } : { from, to })}
              className={CHIP}
            >
              {t(PERIOD_NAME[period])}
            </button>
          );
        })}
      </div>
      <Range field={field} value={value} onChange={onChange} />
    </div>
  );
}

/** One value or all of them, in the browser's own list. */
function One({ field, table, value, onChange }: SlicerProps) {
  const all = useValues(field, table);
  const chosen = (value && "values" in value ? value.values[0] : "") ?? "";
  return (
    <Select
      label={field.name}
      height="h-10"
      value={chosen}
      onChange={(next) => onChange({ values: next ? [next] : [] })}
      className="text-sm"
    >
      <option value="">{t("Todos")}</option>
      {chosen && !all.some(({ label }) => label === chosen) ? <option>{chosen}</option> : null}
      {all.map(({ key, label }) => (
        <option key={key} value={label}>
          {label}
        </option>
      ))}
    </Select>
  );
}

function InSight({
  field,
  table,
  value,
  onChange,
  buttons,
  tabs,
}: SlicerProps & {
  buttons: boolean;
  /** One at a time, with «all» as one more. */
  tabs?: boolean;
}) {
  const all = useValues(field, table);
  const chosen = value && "values" in value ? value.values : [];
  const press = (label: string) => onChange({ values: tabs ? [label] : pressed(chosen, label) });
  return (
    <div role="group" aria-label={field.name} className={buttons ? "flex flex-wrap gap-1.5" : ""}>
      {tabs ? (
        <button
          type="button"
          aria-pressed={chosen.length === 0}
          onClick={() => onChange({ values: [] })}
          className={CHIP}
        >
          {t("Todos")}
        </button>
      ) : null}
      {all.slice(0, MOST).map(({ key, label }) =>
        buttons ? (
          <button
            key={key}
            type="button"
            aria-pressed={chosen.includes(label)}
            onClick={() => press(label)}
            className={CHIP}
          >
            {label}
          </button>
        ) : (
          <Option
            key={key}
            label={label}
            on={chosen.includes(label)}
            onChange={() => press(label)}
          />
        ),
      )}
      {all.length > MOST ? (
        <p className="p-2 text-xs text-faint">
          {t("Hay {n} más: usa la lista desplegable para buscarlos.", { n: all.length - MOST })}
        </p>
      ) : null}
    </div>
  );
}

/** Every value of the column; they are only looked for once it is open. */
function Options({
  anchor,
  field,
  table,
  chosen,
  onChange,
  onClose,
}: {
  anchor: () => HTMLElement | null;
  field: TableField;
  table: AppRows;
  chosen: string[];
  onChange: (values: string[]) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const place = usePlacement(anchor, panel, true, 340);
  const [search, setSearch] = useState("");
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const at = event.target as Node;
      if (!panel.current?.contains(at) && !anchor()?.contains(at)) close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close.current();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const all = useValues(field, table);
  const needle = plain(search.trim());
  const shown = needle ? all.filter((item) => plain(item.label).includes(needle)) : all;
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={field.name}
      data-ui="popover"
      style={place}
      className="fixed z-50 w-64 overflow-y-auto rounded-lg border border-line bg-surface p-2 shadow-2xl"
    >
      {all.length > 8 ? (
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder={t("Buscar")}
          className="mb-1 h-9 w-full"
        />
      ) : null}
      {shown.length === 0 ? <p className="p-2 text-sm text-muted">{t("Sin resultados.")}</p> : null}
      {shown.slice(0, MOST).map((item) => (
        <Option
          key={item.key}
          label={item.label}
          on={chosen.includes(item.label)}
          onChange={() => onChange(pressed(chosen, item.label))}
        />
      ))}
      {shown.length > MOST ? (
        <p className="p-2 text-xs text-faint">
          {t("Hay {n} más: búscalos por su nombre.", { n: shown.length - MOST })}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}
