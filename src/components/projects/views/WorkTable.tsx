import { ArrowDown, ArrowUp, ListTodo, Lock, Pencil } from "lucide-react";
import { Fragment, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { useWork } from "@/app/projects/use-work";
import {
  cellText,
  EDITS,
  groupName,
  isLate,
  keyOf,
  nameOfField,
  namesIn,
  sortOf,
  type View,
} from "@/app/projects/views";
import { iconOf } from "@/app/projects/work";
import { treeOf } from "@/domain/projects/package";
import type { WorkQuery } from "@/domain/projects/query";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import { Dot } from "../parts";
import { CellEditor } from "./CellEditor";
import { ManyBar } from "./ManyBar";

/** The packages in rows; what can be changed, in its own cell, and several at once from its bar. */
export function WorkTable({
  view,
  options,
  projectId,
  onSort,
  onOpen,
}: {
  view: View;
  options: WorkOptions;
  projectId: string | null;
  onSort: (sort: WorkQuery["sort"]) => void;
  onOpen: (ref: string) => void;
}) {
  const { found, error, busy, load, more } = useWork(view, projectId);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string; column: string } | null>(null);
  const { columns, group, tree } = view.layout;
  const { fields } = options;
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!found) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (!found.packages.length)
    return (
      <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
        <ListTodo aria-hidden="true" className="size-9 text-faint" />
        <p className="max-w-md text-sm text-muted">{t("No hay ningún paquete así.")}</p>
      </div>
    );
  const rows =
    tree && !group ? treeOf(found.packages) : found.packages.map((item) => ({ item, depth: 0 }));
  const names = { ...namesIn(found.packages), ...found.names };
  const counts = new Map(found.groups.map((one) => [one.key, one.count]));
  const changeable = found.packages.filter((item) => item.works);
  // Those that are no longer on the screen are not changed without being seen.
  const picked = changeable.filter((item) => chosen.has(item.id));
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked.map((item) => item.id));
    for (const id of ids)
      if (on) next.add(id);
      else next.delete(id);
    setChosen(next);
  };
  const [sorted] = view.query.sort;
  const sortBy = (name: string) =>
    onSort(
      sorted?.field !== name
        ? [{ field: name, down: false }]
        : sorted.down
          ? []
          : [{ field: name, down: true }],
    );
  return (
    <div className="grid min-w-0 gap-3">
      {picked.length ? (
        <ManyBar
          items={picked}
          options={options}
          onClear={() => setChosen(new Set())}
          onDone={() => {
            setChosen(new Set());
            void load();
          }}
        />
      ) : null}
      <div className="max-w-full overflow-x-auto rounded-xl border border-line bg-surface">
        <table data-ui="work-table" className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-left text-muted">
              {changeable.length ? (
                <th scope="col" className="w-11">
                  <Check
                    label={t("Elegir todos los que se ven")}
                    checked={picked.length === changeable.length}
                    onChange={(on) =>
                      toggle(on ? changeable.map((item) => item.id) : chosenIds(picked), on)
                    }
                  />
                </th>
              ) : null}
              {columns.map((column) => {
                const sort = sortOf(column, fields);
                const said = nameOfField(column, fields);
                const on = sort !== null && sorted?.field === sort;
                return (
                  <th
                    key={column}
                    scope="col"
                    aria-sort={on ? (sorted.down ? "descending" : "ascending") : undefined}
                    className="font-medium whitespace-nowrap"
                  >
                    {sort ? (
                      <button
                        type="button"
                        onClick={() => sortBy(sort)}
                        className="flex h-11 w-full items-center gap-1 px-3 hover:text-fg"
                      >
                        {said}
                        {on ? (
                          sorted.down ? (
                            <ArrowDown aria-hidden="true" className="size-3.5" />
                          ) : (
                            <ArrowUp aria-hidden="true" className="size-3.5" />
                          )
                        ) : null}
                      </button>
                    ) : (
                      <span className="px-3">{said}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item, depth }, index) => {
              const key = group ? keyOf(item, group) : "";
              const before = rows[index - 1];
              const heads = group && (!before || keyOf(before.item, group) !== key);
              return (
                <Fragment key={item.id}>
                  {heads ? (
                    <tr className="border-b border-line bg-elevated">
                      <th
                        scope="colgroup"
                        colSpan={columns.length + (changeable.length ? 1 : 0)}
                        className="h-10 px-3 text-left font-medium"
                      >
                        {groupName(group, key, options, names)}{" "}
                        <span className="font-normal text-muted tabular-nums">
                          {counts.get(key) ?? ""}
                        </span>
                      </th>
                    </tr>
                  ) : null}
                  <tr
                    data-work={item.ref}
                    aria-selected={chosen.has(item.id) || undefined}
                    className="border-b border-line last:border-b-0 hover:bg-elevated/50 aria-selected:bg-elevated"
                  >
                    {changeable.length ? (
                      <td className="w-11">
                        {item.works ? (
                          <Check
                            label={t("Elegir {0}", { 0: item.ref })}
                            checked={chosen.has(item.id)}
                            onChange={(on) => toggle([item.id], on)}
                          />
                        ) : null}
                      </td>
                    ) : null}
                    {columns.map((column) => {
                      const edits = item.works && EDITS.has(column);
                      const open = editing?.id === item.id && editing.column === column;
                      return (
                        <td key={column} data-column={column} className="px-3 py-1 align-middle">
                          {open ? (
                            <CellEditor
                              item={item}
                              column={column}
                              options={options}
                              projectId={projectId}
                              onClose={() => setEditing(null)}
                              onDone={() => {
                                setEditing(null);
                                void load();
                              }}
                            />
                          ) : column === "title" ? (
                            <Title
                              item={item}
                              depth={depth}
                              onOpen={() => onOpen(item.ref)}
                              onEdit={edits ? () => setEditing({ id: item.id, column }) : null}
                            />
                          ) : column === "ref" ? (
                            <button
                              type="button"
                              onClick={() => onOpen(item.ref)}
                              className="flex min-h-11 items-center font-mono text-xs whitespace-nowrap text-muted hover:underline"
                            >
                              {item.ref}
                            </button>
                          ) : edits ? (
                            <button
                              type="button"
                              title={t("Cambiar {0}", { 0: nameOfField(column, fields) })}
                              onClick={() => setEditing({ id: item.id, column })}
                              className="-mx-2 flex min-h-11 w-full min-w-20 items-center rounded-md px-2 text-left hover:bg-elevated"
                            >
                              <Cell
                                item={item}
                                column={column}
                                options={options}
                                names={found.names}
                              />
                              <span className="sr-only">
                                {t("Cambiar {0}", { 0: nameOfField(column, fields) })}
                              </span>
                            </button>
                          ) : (
                            <Cell
                              item={item}
                              column={column}
                              options={options}
                              names={found.names}
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {found.next ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void more()}
          className={`${PLAIN} justify-self-center`}
        >
          {t("Ver más")}
        </button>
      ) : null}
    </div>
  );
}

const chosenIds = (items: FoundPackage[]) => items.map((item) => item.id);

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="grid size-11 cursor-pointer place-items-center">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 accent-[var(--color-accent)]"
      />
    </label>
  );
}

function Title({
  item,
  depth,
  onOpen,
  onEdit,
}: {
  item: FoundPackage;
  depth: number;
  onOpen: () => void;
  onEdit: (() => void) | null;
}) {
  const Icon = iconOf(item.type.icon);
  return (
    <div
      style={{ paddingLeft: `${Math.min(depth, 6) * 1.25}rem` }}
      className="group flex min-w-56 items-center gap-2"
    >
      <span role="img" aria-label={t(item.type.name)} title={t(item.type.name)}>
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </span>
      <button
        type="button"
        onClick={onOpen}
        className={`flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left [overflow-wrap:anywhere] hover:underline ${item.closed ? "text-muted" : "font-medium"}`}
      >
        {item.reserved ? (
          <span role="img" aria-label={t("Reservado")} title={t("Reservado")}>
            <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
          </span>
        ) : null}
        <span className="min-w-0">{item.title}</span>
      </button>
      {onEdit ? (
        <button
          type="button"
          aria-label={t("Cambiar el título de {0}", { 0: item.ref })}
          title={t("Cambiar el título")}
          onClick={onEdit}
          className="grid size-9 shrink-0 place-items-center rounded-md text-faint group-hover:text-muted hover:bg-elevated hover:text-fg"
        >
          <Pencil className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function Cell({
  item,
  column,
  options,
  names,
}: {
  item: FoundPackage;
  column: string;
  options: WorkOptions;
  names: Record<string, string>;
}) {
  const tag = { statusId: item.status, priorityId: item.priority, severityId: item.severity }[
    column
  ];
  if (tag) return <Dot tag={tag} />;
  const text = cellText(item, column, options.fields, names);
  if (!text) return <span className="text-faint">—</span>;
  const late = (column === "due" || column === "deadline" || column === "endDate") && isLate(item);
  return (
    <span
      className={`line-clamp-2 max-w-80 [overflow-wrap:anywhere] ${late ? "text-danger" : "text-muted"}`}
    >
      {text}
      {late ? <span className="sr-only"> ({t("Atrasado")})</span> : null}
    </span>
  );
}
