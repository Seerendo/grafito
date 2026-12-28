import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Columns3,
  Ellipsis,
  GripVertical,
  Info,
  Lock,
  Pencil,
} from "lucide-react";
import { Fragment, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { INK, PLAIN } from "@/app/projects/look";
import { useWork } from "@/app/projects/use-work";
import {
  cellText,
  choicesOf,
  EDITS,
  groupName,
  isLate,
  keyOf,
  nameOfField,
  namesIn,
  sortOf,
  type View,
} from "@/app/projects/views";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { MenuButton } from "@/components/ui/MenuButton";
import { useDetail } from "@/app/projects/detail";
import { iconOf } from "@/app/projects/work";
import { treeOf } from "@/domain/projects/package";
import type { WorkQuery } from "@/domain/projects/query";
import type { FoundPackage, WorkOptions } from "@/server/projects/query";
import { Dot } from "../parts";
import { CellEditor } from "./CellEditor";
import { ManyBar } from "./ManyBar";
import { QuickAdd } from "./QuickAdd";
import { useTreeDrag } from "./use-tree-drag";

/** The branches that were left closed: coming back finds them so. */
const shut = new Set<string>();
/** How far in each level goes in a narrow row, in rem. */
const NARROW_STEP = 0.875;
/** And its lines, one for each level, that come down from the arrow of what it is inside of. */
const GUIDE =
  "@max-3xl:before:pointer-events-none @max-3xl:before:absolute @max-3xl:before:-inset-y-px @max-3xl:before:left-[calc(var(--start)+0.5rem)] @max-3xl:before:w-[var(--in)] @max-3xl:before:bg-[repeating-linear-gradient(to_right,var(--color-faint)_0_1px,transparent_1px_0.875rem)] @max-3xl:before:content-['']";
/** What drops on a row shows: a line over or under it, or all of it when it goes inside. */
const DROP = {
  before: "shadow-[inset_0_2px_0_var(--color-accent)]",
  after: "shadow-[inset_0_-2px_0_var(--color-accent)]",
  inside: "bg-elevated outline-2 -outline-offset-2 outline-accent",
};

/** In a narrow row these are said under the title, or by its icon; they are changed from its menu. */
const UNDER_TITLE = new Set(["ref", "typeId", "priorityId", "due"]);
/** Always there in a narrow row, to be changed with one press; the others, when they say something. */
const ALWAYS = new Set(["title", "statusId", "assigneeId", "progress"]);

/**
 * The packages in rows; what can be changed, in its own cell, and several at once from its bar.
 * Without room for columns each one is a compact block: its title and reference, and under them
 * its state, who has it and how far it is.
 */
export function WorkTable({
  view,
  options,
  projectId,
  nothing,
  adds = false,
  onSort,
  onColumns,
  onOpen,
}: {
  view: View;
  options: WorkOptions;
  projectId: string | null;
  /** What to say when there is none. */
  nothing: ReactNode;
  /** Whether one can be made here with only its title. */
  adds?: boolean;
  onSort: (sort: WorkQuery["sort"]) => void;
  /** To choose which ones are seen. */
  onColumns?: () => void;
  onOpen: (ref: string) => void;
}) {
  const { found, error, busy, load, more } = useWork(view, projectId);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string; column: string } | null>(null);
  const { columns, group, tree } = view.layout;
  const { fields } = options;
  /** The one whose detail is beside. */
  const { ref: seen, show: onInfo } = useDetail();
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set(shut));
  const [inside, setInside] = useState<{ id: string; ref: string } | null>(null);
  const isTree = tree && !group;
  const all = isTree
    ? treeOf(found?.packages ?? [])
    : (found?.packages ?? []).map((item) => ({ item, depth: 0 }));
  const drag = useTreeDrag(
    all.map(({ item }) => item),
    view.query.sort.length > 0,
    () => void load(),
  );
  const makes = options.types.filter((type) => !options.notMade.includes(type.id));
  const quick =
    adds && projectId ? (
      <QuickAdd projectId={projectId} types={makes} parent={null} onMade={() => void load()} />
    ) : null;
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!found) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (!found.packages.length)
    return (
      <div className="grid gap-3">
        {nothing}
        {quick ? <div className="rounded-xl border border-line bg-surface">{quick}</div> : null}
      </div>
    );
  const parents = new Set(isTree ? all.map(({ item }) => item.parentId) : []);
  const branches = all.some(({ item }) => parents.has(item.id));
  /** Under one that is closed, as deep as it is. */
  let under = Infinity;
  const rows = all.filter(({ item, depth }) => {
    if (depth > under) return false;
    under = isTree && closed.has(item.id) && parents.has(item.id) ? depth : Infinity;
    return true;
  });
  const fold = (ids: string[], on: boolean) => {
    for (const id of ids)
      if (on) shut.add(id);
      else shut.delete(id);
    setClosed(new Set(shut));
  };
  /** Back to its cell, unless they went on to something else. */
  const close = ({ id, ref }: FoundPackage, column: string) => {
    // One that is saved late does not close the one they are in now.
    setEditing((now) => (now?.id === id && now.column === column ? null : now));
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document
        .querySelector<HTMLElement>(
          `tr[data-work="${CSS.escape(ref)}"] td[data-column="${CSS.escape(column)}"] button`,
        )
        ?.focus({ preventScroll: true });
    });
  };
  const moves = isTree && projectId !== null;
  const movable = moves && found.packages.some((item) => item.works);
  const menuOf = (item: FoundPackage): ContextItem[] => {
    const steps = [
      ["Subir un puesto", "up"],
      ["Bajar un puesto", "down"],
      ["Meter dentro del de arriba", "in"],
      ["Sacar un nivel", "out"],
    ] as const;
    return [
      { label: t("Ver el detalle"), onClick: () => onInfo(item.ref) },
      { label: t("Abrir en su página"), onClick: () => onOpen(item.ref) },
      ...(item.works && columns.includes("title")
        ? [
            {
              label: t("Cambiar el título"),
              onClick: () => setEditing({ id: item.id, column: "title" }),
            },
          ]
        : []),
      // What a narrow row does not show in its own place.
      ...columns
        .filter((column) => canEdit(item, column) && column !== "title" && !inSight(item, column))
        .map((column) => ({
          label: t("Cambiar {0}", { 0: nameOfField(column, fields) }),
          onClick: () => setEditing({ id: item.id, column }),
        })),
      ...(adds && item.works
        ? [
            {
              label: t("Añadir una subtarea"),
              onClick: () => {
                fold([item.id], false);
                setInside({ id: item.id, ref: item.ref });
              },
            },
          ]
        : []),
      ...(moves && item.works
        ? steps.flatMap(([label, way]) => {
            const go = drag.step(item, way);
            return go ? [{ label: t(label), onClick: go }] : [];
          })
        : []),
    ];
  };
  /** Whether there is something in it to be said. */
  const says = (item: FoundPackage, column: string) =>
    column === "severityId"
      ? item.severity !== null
      : cellText(item, column, fields, found.names) !== "";
  const width =
    columns.length + 1 + (found.packages.some((item) => item.works) ? 1 : 0) + (movable ? 1 : 0);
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
  /** Where there is no room, the reference goes under the title. */
  const both = columns.includes("title") && columns.includes("ref");
  const refs = both ? "hidden @3xl:table-cell" : "";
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
    <div className="@container grid min-w-0 grid-cols-1 gap-3">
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
      <div className="relative max-w-full overflow-x-auto rounded-xl border border-line bg-surface">
        <table data-ui="work-table" className="w-full border-collapse text-sm @max-3xl:block">
          {/* Narrow, it is only there to choose them all, once one is. */}
          <thead className={picked.length ? "@max-3xl:block" : "@max-3xl:hidden"}>
            <tr className="border-b border-line text-left text-muted @max-3xl:flex">
              {movable ? (
                <th scope="col" className="hidden w-7 @3xl:table-cell">
                  <span className="sr-only">{t("Mover")}</span>
                </th>
              ) : null}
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
                    className={`font-medium whitespace-nowrap @max-3xl:hidden ${column === "ref" ? refs : ""}`}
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
              <th scope="col" className={`${ENDS} bg-surface @max-3xl:ml-auto`}>
                {onColumns ? (
                  <button
                    type="button"
                    aria-label={t("Elegir columnas")}
                    title={t("Elegir columnas")}
                    onClick={onColumns}
                    className="ml-auto grid size-11 place-items-center rounded-md hover:bg-elevated hover:text-fg"
                  >
                    <Columns3 aria-hidden="true" className="size-4" />
                  </button>
                ) : (
                  <span className="sr-only">{t("Acciones")}</span>
                )}
              </th>
            </tr>
          </thead>
          <tbody className="@max-3xl:block">
            {rows.map(({ item, depth }, index) => {
              const key = group ? keyOf(item, group) : "";
              const before = rows[index - 1];
              const heads = group && (!before || keyOf(before.item, group) !== key);
              return (
                <Fragment key={item.id}>
                  {heads ? (
                    <tr className="border-b border-line bg-elevated @max-3xl:flex">
                      <th
                        scope="colgroup"
                        colSpan={width}
                        className="h-10 px-3 text-left font-medium @max-3xl:py-2.5"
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
                    data-seen={seen === item.ref || undefined}
                    {...(moves ? drag.row(item) : {})}
                    style={{ "--in": `${Math.min(depth, 3) * NARROW_STEP}rem` } as CSSProperties}
                    className={`group border-b border-line ${depth ? GUIDE : ""} @max-3xl:relative @max-3xl:pl-[calc(var(--start)+var(--in))] @max-3xl:flex @max-3xl:flex-wrap @max-3xl:items-center @max-3xl:gap-x-3 ${
                      changeable.length ? "[--start:2.75rem]" : "[--start:0.75rem]"
                    } hover:bg-elevated aria-selected:bg-elevated data-seen:bg-elevated ${
                      drag.over?.id === item.id ? DROP[drag.over.spot] : ""
                    } ${drag.dragging?.id === item.id ? "opacity-50" : ""}`}
                  >
                    {movable ? (
                      <td className="hidden w-7 @3xl:table-cell">
                        {item.works ? (
                          <span
                            {...drag.grip(item)}
                            data-ui="grip"
                            title={t("Arrástralo para ordenarlo o meterlo dentro de otro")}
                            className="grid h-11 w-7 cursor-grab place-items-center text-faint hover:text-fg"
                          >
                            <GripVertical aria-hidden="true" className="size-4" />
                          </span>
                        ) : null}
                      </td>
                    ) : null}
                    {changeable.length ? (
                      <td className="w-11 @max-3xl:order-first @max-3xl:mr-[calc(var(--in)-0.75rem)] @max-3xl:-ml-[calc(2.75rem+var(--in))]">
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
                      const edits = canEdit(item, column);
                      const open = editing?.id === item.id && editing.column === column;
                      return (
                        <td
                          key={column}
                          data-column={column}
                          className={`px-3 py-1 align-middle @max-3xl:relative @max-3xl:p-0 ${column === "statusId" ? "@3xl:min-w-36" : ""} ${
                            open
                              ? `${choicesOf(column, options) || column === "statusId" ? "" : "@max-3xl:basis-full"} ${column === "title" ? "@max-3xl:order-first" : ""}`
                              : column === "title"
                                ? "@max-3xl:order-first @max-3xl:min-w-0 @max-3xl:flex-1 @max-3xl:basis-[calc(100%-6.25rem)]"
                                : UNDER_TITLE.has(column) ||
                                    !(ALWAYS.has(column) || says(item, column))
                                  ? "@max-3xl:hidden"
                                  : ""
                          } ${
                            // Moved sideways, which one it is stays; not while one is dragged, whose line it would cover.
                            column === "title" && !drag.dragging
                              ? "bg-surface group-hover:bg-elevated group-aria-selected:bg-elevated group-data-seen:bg-elevated @3xl:sticky @3xl:left-0 @3xl:z-[4]"
                              : "relative"
                          } ${column === "ref" ? refs : ""}`}
                        >
                          {/* What it says stays under what changes it: no column changes its width. */}
                          <div className={open ? "invisible" : ""}>
                            {column === "title" ? (
                              <Title
                                item={item}
                                depth={depth}
                                branch={
                                  parents.has(item.id)
                                    ? {
                                        open: !closed.has(item.id),
                                        onTurn: () => fold([item.id], !closed.has(item.id)),
                                      }
                                    : null
                                }
                                tree={isTree}
                                branches={branches}
                                under={
                                  both || columns.includes("priorityId") || columns.includes("due")
                                    ? {
                                        ref: both,
                                        priority: columns.includes("priorityId"),
                                        due: columns.includes("due")
                                          ? cellText(item, "due", fields, found.names)
                                          : "",
                                      }
                                    : null
                                }
                                onOpen={() => onOpen(item.ref)}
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
                                className="-mx-2 flex min-h-11 w-full min-w-20 items-center @max-3xl:max-w-44 rounded-md px-2 text-left hover:bg-elevated [&>:first-child]:shrink-0"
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
                          </div>
                          {open ? (
                            <div
                              data-ui="cell-editor"
                              className="absolute inset-0 z-10 flex items-center px-3"
                            >
                              <CellEditor
                                item={item}
                                column={column}
                                options={options}
                                projectId={projectId}
                                onClose={() => close(item, column)}
                                onDone={() => {
                                  close(item, column);
                                  void load();
                                }}
                              />
                            </div>
                          ) : null}
                        </td>
                      );
                    })}
                    {/* They stay in sight however many columns there are. */}
                    <td
                      data-ui="row-actions"
                      className={`${ENDS} bg-surface group-hover:bg-elevated group-aria-selected:bg-elevated group-data-seen:bg-elevated @max-3xl:order-first`}
                    >
                      <Actions
                        item={item}
                        seen={seen === item.ref}
                        menu={() => menuOf(item)}
                        onInfo={() => onInfo(seen === item.ref ? null : item.ref)}
                        onEdit={
                          item.works && columns.includes("title")
                            ? () => setEditing({ id: item.id, column: "title" })
                            : null
                        }
                      />
                    </td>
                  </tr>
                  {inside?.id === item.id && projectId ? (
                    <tr className="border-b border-line bg-elevated/50 @max-3xl:block">
                      <td
                        className="@max-3xl:block"
                        colSpan={width}
                        style={{ paddingLeft: `${(depth + 2) * 1.25}rem` }}
                      >
                        <QuickAdd
                          projectId={projectId}
                          types={makes}
                          parent={inside}
                          onMade={() => void load()}
                          onClose={() => setInside(null)}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {quick ? <div className="sticky left-0 border-t border-line">{quick}</div> : null}
      </div>
      {drag.dragging ? (
        <p
          role="status"
          data-ui="tree-change"
          className="sticky bottom-0 z-10 justify-self-start rounded-lg border border-accent/60 bg-surface px-4 py-2 text-sm shadow-lg"
        >
          {sayDrop(drag.dragging, drag.over, found.packages)}
        </p>
      ) : null}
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

/** That of one with others inside is worked out, and that of one closed is known. */
const canEdit = (item: FoundPackage, column: string) =>
  item.works && EDITS.has(column) && (column !== "progress" || (item.progress.own && !item.closed));
/** Whether its cell is on the screen: a narrow row leaves some out. */
const inSight = ({ ref }: FoundPackage, column: string) => {
  const cell = document.querySelector<HTMLElement>(
    `tr[data-work="${CSS.escape(ref)}"] td[data-column="${CSS.escape(column)}"]`,
  );
  return !cell || cell.getClientRects().length > 0;
};

/** The last cell of each row, which does not go away when it is scrolled sideways. */
const ENDS = "sticky right-0 z-[5] w-px px-1 @max-3xl:w-auto";

/** What dropping it there would do, before it is dropped. */
function sayDrop(
  item: FoundPackage,
  over: { id: string; spot: "before" | "inside" | "after" } | null,
  all: readonly FoundPackage[],
): string {
  const other = over && all.find((one) => one.id === over.id);
  if (!other) return t("Suéltalo sobre otro para meterlo dentro, o en su borde para ordenarlo.");
  if (over.spot === "inside")
    return t("{0} quedará dentro de {1}", { 0: item.ref, 1: `${other.ref} ${other.title}` });
  return over.spot === "before"
    ? t("{0} quedará antes de {1}", { 0: item.ref, 1: other.ref })
    : t("{0} quedará después de {1}", { 0: item.ref, 1: other.ref });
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
  branch,
  tree,
  branches,
  under,
  onOpen,
}: {
  item: FoundPackage;
  depth: number;
  /** Only of one with others inside. */
  branch: { open: boolean; onTurn: () => void } | null;
  tree: boolean;
  /** Whether any of them has others inside: all leave the room of its arrow, in line. */
  branches: boolean;
  /** What it says besides where those have no column of their own. */
  under: { ref: boolean; priority: boolean; due: string } | null;
  onOpen: () => void;
}) {
  const Icon = iconOf(item.type.icon);
  return (
    <div
      style={{ "--depth": Math.min(depth, 8) } as CSSProperties}
      className="flex items-center gap-1 @3xl:min-w-60 @3xl:pl-[calc(var(--depth)*1.25rem)]"
    >
      {branch ? (
        <button
          type="button"
          aria-expanded={branch.open}
          aria-label={
            branch.open
              ? t("Plegar lo que hay dentro de {0}", { 0: item.ref })
              : t("Ver lo que hay dentro de {0}", { 0: item.ref })
          }
          onClick={branch.onTurn}
          className="-ml-2 grid h-11 w-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          {branch.open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
      ) : tree ? (
        <span aria-hidden="true" className={`w-6 shrink-0 ${branches ? "" : "@max-3xl:hidden"}`} />
      ) : null}
      <span
        role="img"
        aria-label={t(item.type.name)}
        title={t(item.type.name)}
        className={under ? "@max-3xl:hidden" : ""}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </span>
      <button
        type="button"
        onClick={onOpen}
        className={`ml-1 flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left [overflow-wrap:anywhere] hover:underline ${item.closed ? "text-muted" : "font-medium"}`}
      >
        {item.reserved ? (
          <span role="img" aria-label={t("Reservado")} title={t("Reservado")}>
            <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
          </span>
        ) : null}
        <span className="min-w-0">
          <span title={item.title} className="block @max-3xl:line-clamp-2">
            {item.title}
          </span>
          {under ? (
            <span className="flex flex-wrap gap-x-2 text-xs font-normal text-muted @3xl:hidden">
              {/* Here its type leaves its room to the title. */}
              <span
                role="img"
                aria-label={t(item.type.name)}
                title={t(item.type.name)}
                className="flex items-center"
              >
                <Icon aria-hidden="true" className="size-3.5" />
              </span>
              {under.ref ? <span className="font-mono whitespace-nowrap">{item.ref}</span> : null}
              {under.priority && item.priority ? (
                <span className="max-w-32 truncate">{t(item.priority.name)}</span>
              ) : null}
              {under.due ? (
                <span className={`whitespace-nowrap ${isLate(item) ? "text-danger" : ""}`}>
                  {under.due}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}

/** At the end of the row: its title, its detail beside, and all the rest. */
function Actions({
  item,
  seen,
  menu,
  onInfo,
  onEdit,
}: {
  item: FoundPackage;
  seen: boolean;
  menu: () => ContextItem[];
  onInfo: () => void;
  onEdit: (() => void) | null;
}) {
  return (
    <div className="flex items-center justify-end gap-1">
      <button
        type="button"
        aria-pressed={seen}
        aria-label={t("Detalle de {0}", { 0: item.ref })}
        title={t("Ver el detalle")}
        onClick={onInfo}
        className={`grid size-9 shrink-0 place-items-center rounded-md hover:bg-line hover:text-fg ${seen ? "text-accent" : "text-muted"}`}
      >
        <Info className="size-4" />
      </button>
      {onEdit ? (
        <button
          type="button"
          aria-label={t("Cambiar el título de {0}", { 0: item.ref })}
          title={t("Cambiar el título")}
          onClick={onEdit}
          className="hidden size-9 shrink-0 place-items-center rounded-md text-faint group-hover:text-muted hover:bg-line hover:text-fg @3xl:grid"
        >
          <Pencil className="size-3.5" />
        </button>
      ) : null}
      <MenuButton
        label={t("Más acciones de {0}", { 0: item.ref })}
        items={menu}
        className="grid size-9 shrink-0 place-items-center rounded-md text-faint group-hover:text-muted hover:bg-line hover:text-fg"
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </MenuButton>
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
  const color = column === "typeId" && options.types.find((one) => one.id === item.type.id)?.color;
  if (color)
    return (
      <span
        title={t(item.type.name)}
        className={`block w-max max-w-48 truncate text-xs font-semibold tracking-wide uppercase ${INK[color] ?? INK.slate}`}
      >
        {t(item.type.name)}
      </span>
    );
  if (column === "progress") return <Progress {...item.progress} />;
  const text = cellText(item, column, options.fields, names);
  if (!text)
    return column === "assigneeId" ? (
      <span className="text-muted">
        <span className="@max-3xl:hidden">—</span>
        <span className="hidden @max-3xl:inline">{t("Sin asignar")}</span>
      </span>
    ) : (
      <span className="text-muted">—</span>
    );
  const late = (column === "due" || column === "deadline" || column === "endDate") && isLate(item);
  return (
    <span
      title={text}
      className={`block w-max max-w-64 truncate @max-3xl:max-w-28 @lg:@max-3xl:max-w-40 ${late ? "text-danger" : "text-muted"}`}
    >
      {text}
      {late ? <span className="sr-only"> ({t("Atrasado")})</span> : null}
    </span>
  );
}

/** How far one is: a bar and its figure; that of one with others inside says where it comes from. */
export function Progress({ percent, own }: { percent: number; own: boolean }) {
  return (
    <span
      title={own ? undefined : t("Es la media de lo que tiene dentro.")}
      className="flex min-w-24 items-center gap-2 @max-3xl:min-w-20"
    >
      <span aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
        <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
      </span>
      <span className={`w-10 text-right tabular-nums ${own ? "text-muted" : "font-medium"}`}>
        {percent} %
      </span>
    </span>
  );
}
