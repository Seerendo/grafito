import { ArrowRight, Eraser, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import type { AppItem } from "@/domain/vault/app";
import type { TextBlock } from "@/domain/vault/app-text";
import { SearchField } from "@/components/ui/SearchField";
import { compareKeys, sortKey, type TableField, type TableRow } from "@/domain/vault/table";
import { RichText } from "./AppRichText";
import { cellText } from "./cell-text";
import type { AppRows } from "./use-app-tables";

/** The cards of an application that are not charts: a list of rows, text, and buttons. */

const FIRST = 50;

export function Card({
  title,
  grip,
  actions,
  fill,
  children,
}: {
  title: string;
  grip: ReactNode;
  actions: ReactNode;
  fill: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex h-full min-w-0 flex-col rounded-lg border border-line bg-surface"
    >
      <header className="flex shrink-0 items-center gap-0.5 px-3 pt-2">
        {grip}
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
          {title}
        </h3>
        {actions}
      </header>
      <div className={`p-3 pt-2 ${fill ? "min-h-0 flex-1 overflow-auto" : ""}`}>{children}</div>
    </section>
  );
}

/** Draw a card once it comes into sight: what is further down costs nothing until then. */
export function WhenSeen({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !box.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [seen]);
  return seen ? (
    children
  ) : (
    <div ref={box} className="h-full min-h-60 rounded-lg border border-line bg-surface" />
  );
}

export function RowList({
  fields,
  rows,
  table,
  fill,
}: {
  fields: TableField[];
  rows: TableRow[];
  table: AppRows;
  fill: boolean;
}) {
  const [sort, setSort] = useState<{ id: string; dir: 1 | -1 } | null>(null);
  const [most, setMost] = useState(FIRST);
  const { read, startOf } = table;
  const lines = useMemo(() => {
    const field = fields.find((item) => item.id === sort?.id);
    if (!field || !sort) return rows;
    const keyed = rows.map((row) => ({
      row,
      key:
        field.type === "event"
          ? startOf(field, row)
          : sortKey(field.type, read.cellOf(row, field), read.labelOf, read.refTextOf(field)),
    }));
    keyed.sort((a, b) =>
      // Empty cells go last both ways.
      a.key === "" || b.key === ""
        ? compareKeys(a.key, b.key)
        : compareKeys(a.key, b.key) * sort.dir,
    );
    return keyed.map((item) => item.row);
  }, [rows, fields, sort, read, startOf]);
  const turn = (id: string) =>
    setSort((now) => (now?.id !== id ? { id, dir: 1 } : now.dir === 1 ? { id, dir: -1 } : null));
  if (!fields.length)
    return (
      <p className="py-6 text-center text-sm text-muted">{t("Elige qué columnas se muestran.")}</p>
    );
  if (!rows.length)
    return <p className="py-6 text-center text-sm text-muted">{t("No hay filas que mostrar.")}</p>;
  const side = (field: TableField) => (field.type === "number" ? "text-right tabular-nums" : "");
  return (
    <div className={`overflow-auto ${fill ? "h-full" : "max-h-96"}`}>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead className="text-xs text-muted">
          <tr>
            {fields.map((field) => (
              <th
                key={field.id}
                aria-sort={
                  sort?.id === field.id ? (sort.dir === 1 ? "ascending" : "descending") : undefined
                }
                className="sticky top-0 border-b border-line bg-surface p-0 text-left font-medium"
              >
                <button
                  type="button"
                  onClick={() => turn(field.id)}
                  className={`h-8 w-full truncate px-2 hover:text-fg ${side(field) || "text-left"}`}
                >
                  {field.name}
                  {sort?.id === field.id ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.slice(0, most).map((row) => (
            <tr key={row.id} className="hover:bg-elevated">
              {fields.map((field) => {
                const text = cellText(field, read.cellOf(row, field), read);
                return (
                  <td
                    key={field.id}
                    title={text}
                    className={`h-9 max-w-60 truncate border-b border-line px-2 ${side(field)}`}
                  >
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sticky left-0 flex items-center gap-3 px-2 pt-2 text-xs text-faint">
        {rows.length > most
          ? t("{n} de {m} filas", { n: most, m: rows.length })
          : rows.length === 1
            ? t("1 fila")
            : t("{n} filas", { n: rows.length })}
        {rows.length > most ? (
          <button
            type="button"
            onClick={() => setMost((now) => now + FIRST * 2)}
            className="h-8 text-accent hover:underline"
          >
            {t("Ver más")}
          </button>
        ) : null}
      </p>
    </div>
  );
}

/** Each row as a card: the first column is its name. */
export function RowCards({
  fields,
  rows,
  table,
  fill,
}: {
  fields: TableField[];
  rows: TableRow[];
  table: AppRows;
  fill: boolean;
}) {
  const [most, setMost] = useState(FIRST);
  const { read } = table;
  const [name, ...others] = fields;
  if (!name)
    return (
      <p className="py-6 text-center text-sm text-muted">{t("Elige qué columnas se muestran.")}</p>
    );
  if (!rows.length)
    return <p className="py-6 text-center text-sm text-muted">{t("No hay filas que mostrar.")}</p>;
  const say = (row: TableRow, field: TableField) => cellText(field, read.cellOf(row, field), read);
  return (
    <div className={`overflow-auto ${fill ? "h-full" : "max-h-96"}`}>
      <ul
        data-ui="row-cards"
        className="grid grid-cols-[repeat(auto-fill,minmax(min(13rem,100%),1fr))] gap-2"
      >
        {rows.slice(0, most).map((row) => (
          <li key={row.id} className="min-w-0 rounded-lg border border-line p-3">
            <p className="truncate font-medium" title={say(row, name)}>
              {say(row, name) || t("Sin nombre")}
            </p>
            <dl className="mt-1 space-y-0.5 text-sm">
              {others.map((field) => {
                const text = say(row, field);
                return text ? (
                  <div key={field.id} className="flex min-w-0 gap-2">
                    <dt className="max-w-[45%] shrink-0 truncate text-muted">{field.name}</dt>
                    <dd className="min-w-0 flex-1 truncate text-right" title={text}>
                      {text}
                    </dd>
                  </div>
                ) : null;
              })}
            </dl>
          </li>
        ))}
      </ul>
      <p className="flex items-center gap-3 pt-2 text-xs text-faint">
        {rows.length > most
          ? t("{n} de {m} filas", { n: most, m: rows.length })
          : rows.length === 1
            ? t("1 fila")
            : t("{n} filas", { n: rows.length })}
        {rows.length > most ? (
          <button
            type="button"
            onClick={() => setMost((now) => now + FIRST * 2)}
            className="h-8 text-accent hover:underline"
          >
            {t("Ver más")}
          </button>
        ) : null}
      </p>
    </div>
  );
}

export function SearchCard({
  title,
  grip,
  actions,
  value,
  onChange,
}: {
  title: string;
  grip: ReactNode;
  actions: ReactNode;
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <section
      role="search"
      aria-label={title}
      className="flex h-full min-h-14 min-w-0 items-center gap-1 rounded-lg border border-line bg-surface p-2"
    >
      {grip}
      <SearchField
        value={value}
        onChange={onChange}
        placeholder={title}
        className="h-10 min-w-0 flex-1"
      />
      {actions}
    </section>
  );
}

const BUTTON =
  "flex h-full min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-left font-medium enabled:hover:bg-elevated disabled:opacity-50";

export function WebCard({
  title,
  url,
  grip,
  actions,
}: {
  title: string;
  url: string;
  grip: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section className="flex h-full min-h-16 min-w-0 items-center gap-0.5 rounded-lg border border-line bg-surface p-2">
      {grip}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={url}
        className={`${BUTTON} hover:bg-elevated`}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <ExternalLink className="size-4 shrink-0 text-accent" />
      </a>
      {actions}
    </section>
  );
}

export function ResetCard({
  title,
  grip,
  actions,
  onReset,
}: {
  title: string;
  grip: ReactNode;
  actions: ReactNode;
  /** Null while nothing is filtered. */
  onReset: (() => void) | null;
}) {
  return (
    <section className="flex h-full min-h-16 min-w-0 items-center gap-0.5 rounded-lg border border-line bg-surface p-2">
      {grip}
      <button type="button" disabled={!onReset} onClick={() => onReset?.()} className={BUTTON}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <Eraser className="size-4 shrink-0 text-accent" />
      </button>
      {actions}
    </section>
  );
}

export function TextCard({
  blocks,
  grip,
  actions,
}: {
  blocks: readonly TextBlock[];
  grip: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section className="flex h-full min-w-0 items-start gap-0.5 overflow-auto px-1 py-2">
      {grip}
      <div className="min-w-0 flex-1 space-y-1 text-sm leading-relaxed break-words">
        <RichText blocks={blocks} />
      </div>
      {actions}
    </section>
  );
}

export function LinkCard({
  title,
  grip,
  actions,
  onOpen,
}: {
  title: string;
  grip: ReactNode;
  actions: ReactNode;
  onOpen: () => void;
}) {
  return (
    <section className="flex h-full min-h-16 min-w-0 items-center gap-0.5 rounded-lg border border-line bg-surface p-2">
      {grip}
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-left font-medium hover:bg-elevated"
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <ArrowRight className="size-4 shrink-0 text-accent" />
      </button>
      {actions}
    </section>
  );
}

type Of<T extends AppItem["type"]> = Extract<AppItem, { type: T }>;

export function ImageCard({
  item,
  grip,
  actions,
}: {
  item: Of<"image">;
  grip: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section className="flex h-full min-w-0 flex-col">
      {grip || actions ? (
        <span className="flex justify-between">
          {grip}
          {actions}
        </span>
      ) : null}
      <img
        src={item.src}
        alt={item.alt}
        draggable={false}
        className={`min-h-0 w-full flex-1 rounded-lg ${item.fit === "cover" ? "object-cover" : "object-contain"}`}
      />
    </section>
  );
}

export function ShapeCard({
  item,
  grip,
  actions,
}: {
  item: Of<"shape">;
  grip: ReactNode;
  actions: ReactNode;
}) {
  const color = item.color ? `var(--chart-${item.color})` : "var(--color-faint)";
  return (
    <section className="flex h-full min-h-4 min-w-0 flex-col">
      {grip || actions ? (
        <span className="flex justify-between">
          {grip}
          {actions}
        </span>
      ) : null}
      {item.shape === "line" ? (
        // It lies along its longer side.
        <div className="@container-size flex min-h-4 flex-1 items-center justify-center">
          <div
            role="separator"
            className="h-0.5 w-full [@container_(orientation:portrait)]:h-full [@container_(orientation:portrait)]:w-0.5"
            style={{ background: color }}
          />
        </div>
      ) : (
        <div
          className={`grid min-h-24 flex-1 place-items-center overflow-hidden border p-3 text-center text-sm font-medium break-words ${item.shape === "circle" ? "rounded-[50%]" : "rounded-lg"}`}
          style={{
            borderColor: color,
            background: `color-mix(in oklab, ${color} 18%, transparent)`,
          }}
        >
          {item.text}
        </div>
      )}
    </section>
  );
}
