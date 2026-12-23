import { ArrowDown, ArrowUp, Check, Pencil, Plus, RefreshCw, Trash2, Undo2 } from "lucide-react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { intl, t } from "@/app/i18n";
import { printElement, usePrinter } from "@/app/print";
import { Modal } from "@/components/ui/Modal";
import {
  asRead,
  columnsNeeded,
  filteredField,
  isBlank,
  MAX_FILTERS,
  onCanvas,
  MAX_ITEMS,
  MAX_LIST_COLUMNS,
  MAX_PAGES,
  passes,
  tablesOf,
  usualSize,
  usualWidth,
  type AppFilter,
  type AppItem,
  type AppPage,
  type Chosen,
} from "@/domain/vault/app";
import { freeSpot, PLAIN_CANVAS, within } from "@/domain/vault/app-canvas";
import { plainText } from "@/domain/vault/app-text";
import { overTime, type Widget } from "@/domain/vault/pivot";
import type { TableField, TableRow } from "@/domain/vault/table";
import { uuid } from "@/lib/uuid";
import { appOpen, appSave, type AppTable } from "@/server/app.functions";
import { AppCanvas } from "./AppCanvas";
import { spotUnder } from "./canvas-look";
import { Card, LinkCard, RowList, TextCard, WhenSeen } from "./AppCards";
import { CardForm, LinkEditor, ListEditor, TextEditor } from "./AppEditors";
import { AppFilters } from "./AppFilters";
import { AppPalette, AppTables, CanvasEditor, TablesEditor, type Part } from "./AppPalette";
import { grouper } from "./row-groups";
import { useTargets } from "./table-targets";
import { Choice, IconButton, WidgetCard, WidgetEditor } from "./TableDashboard";
import { useAppTables, type AppRows } from "./use-app-tables";
import { isNumeric, titleOf } from "./widget-format";
import { WidgetGrid } from "./WidgetGrid";

/**
 * An application: pages to go through, made of the charts and rows of tables. The rows of a page
 * come when it is opened and are filtered here, so choosing asks the server for nothing.
 */

type Where = { docId: string; shareId?: string };
/** What is designed: the pages, and the tables chosen for them. */
type Design = { pages: AppPage[]; chosen: string[] };
type Opened = Design & { canEdit: boolean; tables: Record<string, AppTable | null> };
type Editing =
  /** `blank`: its columns are still to be proposed, once those of its table are known. */
  | { type: "item"; item: AppItem; isNew: boolean; blank?: boolean; picked?: boolean }
  | { type: "filter"; tableId: string }
  | { type: "page" }
  | { type: "tables" }
  | { type: "canvas" }
  | null;
const MAX_UNDO = 50;

const NONE: Record<string, Chosen> = {};
const TOOL =
  "inline-flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm text-fg hover:bg-elevated disabled:opacity-50";

export function AppView({
  docId,
  title,
  shareId,
  canEdit: mayEdit,
  canPrint = false,
}: {
  docId: string;
  title: string;
  canPrint?: boolean;
  shareId?: string;
  canEdit: boolean;
}) {
  const where = useMemo<Where>(
    () => ({ docId, ...(shareId ? { shareId } : {}) }),
    [docId, shareId],
  );
  const [opened, setOpened] = useState<Opened | null>(null);
  const [message, setMessage] = useState("");
  const [designing, setDesigning] = useState(false);
  const [pageId, setPageId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, Record<string, Chosen>>>({});
  const [source, setSource] = useState("");
  const [editing, setEditing] = useState<Editing>(null);
  const body = useRef<HTMLDivElement>(null);
  const { targets, title: refTitle } = useTargets(shareId, docId);

  /** The revision the changes start from, and what is waiting to be saved. */
  const rev = useRef(0);
  const waiting = useRef<Design | null>(null);
  const saving = useRef(false);
  /** How it was before each change made here, to go back. */
  const [undo, setUndo] = useState<Design[]>([]);

  const load = useCallback(async () => {
    const result = await appOpen({ data: where }).catch(() => null);
    if (!result?.ok) {
      setMessage(result?.error ?? t("No se pudo abrir la aplicación."));
      return;
    }
    rev.current = result.design.rev;
    waiting.current = null;
    setUndo([]);
    setOpened({
      canEdit: result.canEdit,
      pages: result.design.pages,
      chosen: result.design.tables.map((table) => table.tableId),
      tables: result.tables,
    });
  }, [where]);
  useEffect(() => void load(), [load]);

  const store = async (design: Design) => {
    setOpened((now) => now && { ...now, ...design });
    waiting.current = design;
    if (saving.current) return;
    saving.current = true;
    setMessage("");
    while (waiting.current) {
      const next: Design = waiting.current;
      waiting.current = null;
      const result = await appSave({
        data: {
          ...where,
          rev: rev.current,
          pages: next.pages,
          tables: next.chosen.map((tableId) => ({ tableId })),
        },
      }).catch(() => ({ ok: false as const, stale: false, error: t("No se pudo guardar.") }));
      if (result.ok) {
        rev.current = result.rev;
        continue;
      }
      setMessage(result.error);
      // What is on the server is what counts.
      if ("stale" in result && result.stale) await load();
      waiting.current = null;
    }
    saving.current = false;
  };
  const save = (pages: AppPage[], chosen = opened?.chosen ?? []) => {
    if (!opened) return;
    setUndo((list) => [...list, { pages: opened.pages, chosen: opened.chosen }].slice(-MAX_UNDO));
    void store({ pages, chosen: [...new Set([...tablesOf(pages), ...chosen])] });
  };
  const goBack = () => {
    const before = undo.at(-1);
    if (!before) return;
    setUndo(undo.slice(0, -1));
    setEditing(null);
    void store(before);
  };

  const editable = Boolean(opened?.canEdit && mayEdit);
  const edits = editable && designing;
  const pages = opened?.pages ?? [];
  const page = pages.find((item) => item.id === pageId) ?? pages[0] ?? null;

  const known = targets.filter((target) => target.table);
  const tablesChosen = opened?.chosen ?? [];
  /** The table something new starts with: the last one used. */
  const from =
    (tablesChosen.includes(source) ? source : "") ||
    (page ? tablesOf([page])[0] : undefined) ||
    tablesChosen[0] ||
    "";
  /** The one whose columns are being chosen: all of them have to be at hand. */
  const open =
    editing?.type === "filter"
      ? editing.tableId
      : editing?.type === "item" && "tableId" in editing.item
        ? editing.item.tableId
        : "";

  const tableInfo = opened?.tables;
  const wanted = useMemo(() => {
    if (!page || !tableInfo) return [];
    const fieldsOf = (id: string) => tableInfo[id]?.fields;
    const used = tablesOf([page]).filter((id) => tableInfo[id] !== null);
    const all = open && !used.includes(open) ? [...used, open] : used;
    return all.map((tableId) => ({
      tableId,
      // Only the columns it shows, except to choose among them.
      columns:
        tableId === open || !tableInfo[tableId] ? null : columnsNeeded(page, tableId, fieldsOf),
    }));
  }, [page, tableInfo, open]);
  const { tables, loading, refresh } = useAppTables(where, wanted, refTitle);
  const tableOf = (id: string): AppRows | null => {
    const table = tables[id];
    return table && "rows" in table ? table : null;
  };

  // The rows of each table that the filters of the page leave. Typing does not wait for them.
  const active = useDeferredValue(page ? (chosen[page.id] ?? NONE) : NONE);
  const left = useMemo(() => {
    const found: Record<string, TableRow[]> = {};
    if (!page) return found;
    const fieldsOf = (id: string) => {
      const table = tables[id];
      return table && "fields" in table ? table.fields : tableInfo?.[id]?.fields;
    };
    for (const [tableId, table] of Object.entries(tables)) {
      if (!("rows" in table)) continue;
      const tests = page.filters.flatMap((filter) => {
        const value = active[filter.id];
        const field = isBlank(value) ? null : filteredField(filter, tableId, fieldsOf);
        return field && value ? [{ value, field, groups: grouper(field, "day", table.read) }] : [];
      });
      found[tableId] = tests.length
        ? table.rows.filter((row) =>
            tests.every(({ value, field, groups }) =>
              passes(value, { raw: table.read.cellOf(row, field), groups: () => groups(row) }),
            ),
          )
        : table.rows;
    }
    return found;
  }, [tables, tableInfo, page, active]);

  const go = (id: string) => {
    setPageId(id);
    setEditing(null);
    body.current?.scrollTo(0, 0);
  };
  const change = (patch: Partial<AppPage>) => {
    if (page) save(pages.map((item) => (item.id === page.id ? { ...item, ...patch } : item)));
  };
  const addPage = () => {
    const id = uuid();
    save([
      ...pages,
      {
        id,
        name: t("Página {0}", { 0: pages.length + 1 }),
        filters: [],
        items: [],
        canvas: PLAIN_CANVAS,
      },
    ]);
    go(id);
  };
  const movePage = (by: 1 | -1) => {
    if (!page) return;
    const next = pages.filter((item) => item !== page);
    next.splice(pages.indexOf(page) + by, 0, page);
    save(next);
  };
  const removePage = () => {
    if (!page) return;
    const next = pages
      .filter((item) => item !== page)
      .map((item) => ({
        ...item,
        items: item.items.filter((each) => each.type !== "link" || each.pageId !== page.id),
      }));
    setPageId(null);
    setEditing(null);
    save(next);
  };

  usePrinter(
    canPrint ? docId : "",
    canPrint && opened ? () => printElement(body.current!, title) : null,
  );

  if (!opened)
    return (
      <p className="grid flex-1 place-items-center px-6 text-sm text-muted">
        {message || t("Cargando…")}
      </p>
    );

  const nameOf = (item: AppItem): string => {
    if (item.type === "text") return plainText(item.blocks.slice(0, 1)).slice(0, 60) || t("Texto");
    if (item.type === "link")
      return item.title || pages.find((each) => each.id === item.pageId)?.name || t("Sin nombre");
    const table = tableOf(item.tableId);
    if (item.type === "list") return item.title || table?.title || t("Lista de filas");
    return titleOf(item.widget, table?.fields ?? opened.tables[item.tableId]?.fields ?? []);
  };

  const card = (item: AppItem, { grip, fill }: { grip?: ReactNode; fill: boolean }) => {
    // On a canvas each one has its own bar.
    const actions =
      edits && !page?.canvas ? (
        <IconButton
          label={t("Editar «{0}»", { 0: nameOf(item) })}
          onClick={() => setEditing({ type: "item", item, isNew: false })}
        >
          <Pencil className="size-3.5" />
        </IconButton>
      ) : null;
    if (item.type === "text")
      return <TextCard blocks={item.blocks} grip={grip} actions={actions} />;
    if (item.type === "link")
      return (
        <LinkCard
          title={nameOf(item)}
          grip={grip}
          actions={actions}
          onOpen={() => go(item.pageId)}
        />
      );
    const table = tableOf(item.tableId);
    if (!table) {
      const state = tables[item.tableId];
      const closed = opened.tables[item.tableId] === null;
      return (
        <Card title={nameOf(item)} grip={grip} fill={fill} actions={actions}>
          <p className="grid min-h-40 place-items-center text-center text-sm text-muted">
            {closed || (state && "error" in state)
              ? t("No puedes ver esta tabla, o ya no está.")
              : t("Cargando…")}
          </p>
        </Card>
      );
    }
    const rows = left[item.tableId] ?? table.rows;
    if (item.type === "list")
      return (
        <Card title={nameOf(item)} grip={grip} fill={fill} actions={actions}>
          <ListRows item={item} table={table} rows={rows} fill={fill} />
        </Card>
      );
    return (
      <WidgetCard
        widget={item.widget}
        fields={table.fields}
        rows={rows}
        read={table.read}
        grip={grip}
        fill={fill}
        actions={actions}
      />
    );
  };

  const add = (part: Part, at?: { x: number; y: number }) => {
    if (!page) return;
    if (part === "canvas") return setEditing({ type: "canvas" });
    if ((part === "chart" || part === "list" || part === "filter") && !from)
      return setEditing({ type: "tables" });
    if (part === "filter") return setEditing({ type: "filter", tableId: from });
    const id = uuid();
    const base = { id, wide: null, tall: null };
    const item: AppItem =
      part === "text"
        ? { ...base, type: part, blocks: [] }
        : part === "link"
          ? { ...base, type: part, title: "", pageId: pages.find((one) => one !== page)?.id ?? "" }
          : part === "list"
            ? { ...base, type: part, tableId: from, title: "", fieldIds: [] }
            : { ...base, type: part, tableId: from, widget: blankChart(id) };
    setEditing({
      type: "item",
      item: at ? { ...item, spot: { ...at, w: 0, h: 0 } } : item,
      isNew: true,
      blank: true,
    });
  };
  /** A component let go over the canvas is put there. */
  const drop = (part: Part, point: { clientX: number; clientY: number }) => {
    const canvas = body.current?.querySelector<HTMLElement>('[data-ui="app-canvas"]');
    const at = canvas && spotUnder(canvas, point);
    if (at) add(part, at);
  };
  /** Where a new one goes: where it was let go, or the first place with room. */
  const settled = (item: AppItem): AppItem => {
    if (!page?.canvas) return { ...item, spot: undefined };
    const { w, h } = usualSize(item);
    // Half of the canvas: from there it is easy to make it larger or smaller.
    const half = item.type === "text" || (item.type === "chart" && item.widget.kind !== "number");
    const size = { w: half ? 24 : w, h: item.type === "text" ? Math.max(h, 6) : h };
    return {
      ...item,
      spot: item.spot
        ? within({ ...item.spot, ...size })
        : freeSpot(
            page.items.flatMap((one) => one.spot ?? []),
            size,
          ),
    };
  };
  const keep = (item: AppItem) => {
    if (!page) return;
    change({
      items: page.items.some((each) => each.id === item.id)
        ? page.items.map((each) => (each.id === item.id ? item : each))
        : [...page.items, settled(item)],
    });
    setEditing(null);
  };
  const forget = (id: string) => {
    if (page) change({ items: page.items.filter((item) => item.id !== id) });
    setEditing(null);
  };

  const room = Boolean(page && page.items.length < MAX_ITEMS);
  const blocked = (part: Part): string =>
    part === "canvas"
      ? ""
      : part === "filter"
        ? page && page.filters.length >= MAX_FILTERS
          ? t("Como mucho {0} filtros por página.", { 0: MAX_FILTERS })
          : ""
        : !room
          ? t("Como mucho {0} componentes por página.", { 0: MAX_ITEMS })
          : part === "link" && pages.length < 2
            ? t("Hace falta otra página a la que ir")
            : "";
  const tableTitle = (id: string) =>
    known.find((target) => target.id === id)?.title ??
    tableOf(id)?.title ??
    opened.tables[id]?.title ??
    t("(ya no está)");
  /** Which of the chosen tables something takes its data from. */
  const tableChoice = (value: string, onPick: (id: string) => void) => (
    <Choice label={t("Tabla")} value={value} onChange={onPick}>
      {(tablesChosen.includes(value) ? tablesChosen : [value, ...tablesChosen]).map((id) => (
        <option key={id} value={id}>
          {tableTitle(id)}
        </option>
      ))}
    </Choice>
  );
  const at = Object.values(tables).reduce(
    (first, table) => ("at" in table ? Math.min(first, table.at) : first),
    Infinity,
  );

  return (
    <div data-ui="app-view" className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        {pages.length > 1 || edits ? (
          <nav
            aria-label={t("Páginas")}
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 @3xl:w-52 @3xl:flex-col @3xl:overflow-y-auto @3xl:border-r @3xl:border-b-0"
          >
            {pages.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={item === page ? "page" : undefined}
                onClick={() => go(item.id)}
                className={`h-10 max-w-56 shrink-0 truncate rounded-md px-3 text-left text-sm ${item === page ? "bg-accent/15 font-medium text-fg" : "text-muted hover:bg-elevated hover:text-fg"}`}
              >
                {item.name || t("Sin nombre")}
              </button>
            ))}
            {edits && pages.length < MAX_PAGES ? (
              <button
                type="button"
                onClick={addPage}
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm text-accent hover:bg-elevated"
              >
                <Plus className="size-4" />
                {t("Añadir página")}
              </button>
            ) : null}
          </nav>
        ) : null}

        <div
          ref={body}
          data-widget-scroll
          // What is dragged stays under the pointer: the browser does not scroll to make up for it.
          className="min-h-0 min-w-0 flex-1 overflow-auto p-3 [overflow-anchor:none]"
        >
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {page && edits ? (
              <>
                <PageName
                  key={page.id}
                  name={page.name}
                  onSave={(name) => name !== page.name && change({ name })}
                />
                <IconButton
                  label={t("Subir la página")}
                  onClick={() => pages[0] !== page && movePage(-1)}
                >
                  <ArrowUp className="size-4" />
                </IconButton>
                <IconButton
                  label={t("Bajar la página")}
                  onClick={() => pages.at(-1) !== page && movePage(1)}
                >
                  <ArrowDown className="size-4" />
                </IconButton>
                <IconButton
                  label={t("Borrar la página")}
                  onClick={() => (page.items.length ? setEditing({ type: "page" }) : removePage())}
                >
                  <Trash2 className="size-4" />
                </IconButton>
              </>
            ) : (
              <h2 className="min-w-0 truncate font-serif text-2xl">{page?.name}</h2>
            )}
            <span className="ml-auto" />
            {message ? (
              <span role="alert" className="text-sm text-danger">
                {message}
              </span>
            ) : null}
            {Number.isFinite(at) || loading ? (
              <span role="status" className="text-xs text-faint">
                {loading
                  ? t("Cargando…")
                  : t("Datos de las {0}", {
                      0: new Date(at).toLocaleTimeString(intl(), { timeStyle: "short" }),
                    })}
              </span>
            ) : null}
            {page ? (
              <IconButton
                label={t("Actualizar los datos")}
                onClick={() => {
                  if (!loading) refresh();
                }}
              >
                <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
              </IconButton>
            ) : null}
            {edits && undo.length ? (
              <button type="button" data-no-print onClick={goBack} className={TOOL}>
                <Undo2 className="size-4" />
                {t("Deshacer")}
              </button>
            ) : null}
            {editable ? (
              <button
                type="button"
                data-no-print
                aria-pressed={designing}
                onClick={() => setDesigning((now) => !now)}
                className={TOOL}
              >
                {designing ? <Check className="size-4" /> : <Pencil className="size-4" />}
                {designing ? t("Listo") : t("Diseñar")}
              </button>
            ) : null}
          </div>

          {edits && page ? (
            <div
              role="toolbar"
              aria-label={t("Añadir a la página")}
              className="mb-3 space-y-2 rounded-lg border border-line p-2"
            >
              <AppTables
                chosen={tablesChosen}
                titleOf={tableTitle}
                onChoose={() => setEditing({ type: "tables" })}
              />
              <AppPalette
                blocked={blocked}
                hasCanvas={Boolean(page.canvas)}
                onAdd={add}
                onDrop={drop}
              />
            </div>
          ) : null}

          {page?.filters.length ? (
            <AppFilters
              filters={page.filters}
              fieldOf={(filter) => {
                const fields =
                  tableOf(filter.tableId)?.fields ?? opened.tables[filter.tableId]?.fields;
                return fields?.find((field) => field.id === filter.fieldId) ?? null;
              }}
              tableOf={tableOf}
              chosen={chosen[page.id] ?? NONE}
              onChoose={(next) => setChosen((now) => ({ ...now, [page.id]: next }))}
              onRemove={
                edits
                  ? (id) => change({ filters: page.filters.filter((item) => item.id !== id) })
                  : undefined
              }
            />
          ) : null}

          {!page ? (
            <div className="mx-auto max-w-md py-16 text-center text-sm text-muted">
              <p>
                {editable
                  ? t(
                      "Una aplicación enseña los datos de tus tablas en páginas con gráficos, listas y filtros, para consultarlos sin tocar las tablas.",
                    )
                  : t("Esta aplicación todavía no tiene páginas.")}
              </p>
              {editable ? (
                <button
                  type="button"
                  onClick={() => {
                    setDesigning(true);
                    addPage();
                  }}
                  className="mt-4 h-11 rounded-md bg-accent px-4 font-medium text-accent-fg"
                >
                  {t("Empezar")}
                </button>
              ) : null}
            </div>
          ) : page.items.length === 0 && !(edits && page.canvas) ? (
            <p className="py-16 text-center text-sm text-muted">
              {edits
                ? t("Elige las tablas y añade gráficos, listas, filtros o texto.")
                : t("Esta página está vacía.")}
            </p>
          ) : page.canvas ? (
            <div className="relative">
              <AppCanvas
                key={page.id}
                items={page.items}
                canvas={page.canvas}
                editable={edits}
                nameOf={nameOf}
                onChange={(items) => change({ items })}
                onEdit={(item) => setEditing({ type: "item", item, isNew: false })}
                onRemove={(item) => forget(item.id)}
              >
                {(item, parts) =>
                  item.type === "chart" || item.type === "list" ? (
                    <WhenSeen>{card(item, parts)}</WhenSeen>
                  ) : (
                    card(item, parts)
                  )
                }
              </AppCanvas>
              {page.items.length ? null : (
                <p className="pointer-events-none absolute inset-0 grid place-items-center px-6 text-center text-sm text-muted">
                  {t("Arrastra aquí un componente, o púlsalo para añadirlo.")}
                </p>
              )}
            </div>
          ) : (
            <WidgetGrid
              key={page.id}
              items={page.items}
              editable={edits}
              nameOf={nameOf}
              wideOf={usualWidth}
              onChange={(items) => change({ items })}
            >
              {(item, parts) =>
                item.type === "chart" || item.type === "list" ? (
                  <WhenSeen>{card(item, parts)}</WhenSeen>
                ) : (
                  card(item, parts)
                )
              }
            </WidgetGrid>
          )}
        </div>
      </div>

      {editing?.type === "item" ? (
        <ItemEditor
          key={open}
          editing={editing}
          pages={pages.filter((item) => item !== page)}
          tableOf={(id) => {
            const table = tableOf(id);
            // With some of its columns there is not enough to choose from.
            return table?.columns === null ? table : null;
          }}
          failed={Boolean(open && tables[open] && "error" in tables[open])}
          tableChoice={tableChoice}
          onTable={(tableId, item, picked) => {
            setSource(tableId);
            setEditing({ ...editing, item, blank: true, picked });
          }}
          onClose={() => setEditing(null)}
          onSave={keep}
          onRemove={() => forget(editing.item.id)}
        />
      ) : null}
      {editing?.type === "filter" && page ? (
        <FilterEditor
          key={`${open} ${Boolean(tableOf(open))}`}
          fields={(tableOf(open)?.fields ?? []).filter(
            (field) =>
              !page.filters.some((item) => item.tableId === open && item.fieldId === field.id),
          )}
          table={tableChoice(open, (tableId) => {
            setSource(tableId);
            setEditing({ type: "filter", tableId });
          })}
          onClose={() => setEditing(null)}
          onSave={(fieldId) => {
            const filter: AppFilter = { id: uuid(), tableId: open, fieldId };
            change({ filters: [...page.filters, filter] });
            setEditing(null);
          }}
        />
      ) : null}
      {editing?.type === "tables" ? (
        <TablesEditor
          start={tablesChosen}
          used={tablesOf(pages)}
          known={known}
          titleOf={tableTitle}
          onClose={() => setEditing(null)}
          onSave={(chosen) => {
            save(pages, chosen);
            setEditing(null);
          }}
        />
      ) : null}
      {editing?.type === "canvas" && page ? (
        <CanvasEditor
          start={page.canvas ?? PLAIN_CANVAS}
          isNew={!page.canvas}
          onClose={() => setEditing(null)}
          onSave={(canvas) => {
            change({ canvas, items: onCanvas(page.items) });
            setEditing(null);
          }}
          onRemove={() => {
            // One after another again, as they were being read.
            change({ canvas: null, items: asRead(page.items) });
            setEditing(null);
          }}
        />
      ) : null}
      {editing?.type === "page" && page ? (
        <Modal title={t("Borrar la página")} onClose={() => setEditing(null)}>
          <p className="text-sm text-muted">
            {t("«{0}» y lo que contiene se quitarán. Las tablas no cambian.", { 0: page.name })}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              onClick={removePage}
              className="h-11 rounded-md bg-danger px-4 text-sm font-medium text-white"
            >
              {t("Borrar")}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function PageName({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [text, setText] = useState(name);
  return (
    <input
      aria-label={t("Nombre de la página")}
      value={text}
      maxLength={80}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => onSave(text.trim())}
      onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      className="h-10 w-56 min-w-0 rounded-md border border-line bg-inset px-2 font-serif text-xl outline-none focus:border-accent"
    />
  );
}

function ListRows({
  item,
  table,
  rows,
  fill,
}: {
  item: Extract<AppItem, { type: "list" }>;
  table: AppRows;
  rows: TableRow[];
  fill: boolean;
}) {
  const fields = useMemo(
    () => item.fieldIds.flatMap((id) => table.fields.find((field) => field.id === id) ?? []),
    [item.fieldIds, table.fields],
  );
  return <RowList fields={fields} rows={rows} table={table} fill={fill} />;
}

const blankChart = (id: string): Widget => ({
  id,
  title: "",
  kind: "columns",
  rowFieldId: null,
  columnFieldId: null,
  valueFieldId: null,
  aggregate: "count",
  unit: "month",
  wide: null,
  tall: null,
});

/** The columns something new starts with: those that usually say something. */
function proposed(item: AppItem, fields: TableField[]): AppItem {
  if (item.type === "list")
    return {
      ...item,
      fieldIds: fields.slice(0, Math.min(6, MAX_LIST_COLUMNS)).map((field) => field.id),
    };
  if (item.type !== "chart") return item;
  const { kind, title } = item.widget;
  const group =
    (overTime(kind) ? fields.find((field) => field.type === "date") : undefined) ??
    fields.find((field) => field.type === "select") ??
    fields.find((field) => !isNumeric(field));
  const numbers = fields.filter((field) => field.type === "number");
  const dots = kind === "scatter";
  const value = numbers[dots ? 1 : 0];
  return {
    ...item,
    widget: {
      ...blankChart(item.id),
      kind,
      title,
      rowFieldId: (dots ? numbers[0] : group)?.id ?? null,
      valueFieldId: value?.id ?? null,
      aggregate: value ? "sum" : "count",
    },
  };
}

function ItemEditor({
  editing,
  pages,
  tableOf,
  failed,
  tableChoice,
  onTable,
  onSave,
  onClose,
  onRemove,
}: {
  editing: { item: AppItem; isNew: boolean; blank?: boolean; picked?: boolean };
  pages: AppPage[];
  tableOf: (id: string) => AppRows | null;
  failed: boolean;
  tableChoice: (value: string, onPick: (id: string) => void) => ReactNode;
  /** Another table: what does not depend on the columns stays. */
  onTable: (tableId: string, item: AppItem, picked: boolean) => void;
  onSave: (item: AppItem) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const { item, isNew } = editing;
  const rest = { onClose, onSave, onRemove: isNew ? undefined : onRemove };
  if (item.type === "text") return <TextEditor start={item} {...rest} />;
  if (item.type === "link") return <LinkEditor start={item} pages={pages} {...rest} />;
  const table = tableOf(item.tableId);
  const choice = tableChoice(item.tableId, (tableId) =>
    onTable(tableId, { ...item, tableId }, false),
  );
  // A card of a table that is gone can still be taken away, or given another one.
  if (!table)
    return (
      <CardForm
        title={item.type === "list" ? t("Lista de filas") : t("Gráfico")}
        ready={false}
        {...rest}
        onSave={onClose}
      >
        {choice}
        <p className="text-muted">
          {failed ? t("No puedes ver esta tabla, o ya no está.") : t("Cargando…")}
        </p>
      </CardForm>
    );
  const start = editing.blank ? proposed(item, table.fields) : item;
  if (start.type === "list")
    return (
      <ListEditor
        start={start}
        fields={table.fields}
        tableTitle={table.title}
        table={choice}
        {...rest}
      />
    );
  if (start.type !== "chart") return null;
  return (
    <WidgetEditor
      start={start.widget}
      isNew={isNew}
      picked={!isNew || editing.picked}
      table={(widget, picked) =>
        tableChoice(start.tableId, (tableId) =>
          onTable(tableId, { ...start, tableId, widget }, picked),
        )
      }
      fields={table.fields}
      rows={table.rows}
      read={table.read}
      onClose={onClose}
      onRemove={onRemove}
      onSave={(widget) => onSave({ ...start, widget })}
    />
  );
}

function FilterEditor({
  fields,
  table,
  onSave,
  onClose,
}: {
  fields: TableField[];
  table: ReactNode;
  onSave: (fieldId: string) => void;
  onClose: () => void;
}) {
  const [fieldId, setFieldId] = useState(
    (fields.find((field) => field.type === "select") ?? fields[0])?.id ?? "",
  );
  return (
    <CardForm
      title={t("Filtro")}
      ready={Boolean(fieldId)}
      onSave={() => onSave(fieldId)}
      onClose={onClose}
    >
      {table}
      <Choice label={t("Columna")} value={fieldId} onChange={setFieldId}>
        {fields.map((field) => (
          <option key={field.id} value={field.id}>
            {field.name}
          </option>
        ))}
      </Choice>
      <p className="text-xs text-faint">
        {t(
          "También filtra las demás tablas de la página que tengan una columna con el mismo nombre y tipo.",
        )}
      </p>
    </CardForm>
  );
}
