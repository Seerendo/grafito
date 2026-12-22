import {
  ArrowDown,
  ArrowUp,
  Check,
  FileText,
  Filter,
  LayoutDashboard,
  Link2,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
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
  columnsNeeded,
  filteredField,
  isBlank,
  MAX_FILTERS,
  MAX_ITEMS,
  MAX_LIST_COLUMNS,
  MAX_PAGES,
  MAX_TABLES,
  passes,
  tablesOf,
  usualWidth,
  type AppFilter,
  type AppItem,
  type AppPage,
  type Chosen,
} from "@/domain/vault/app";
import type { TableField, TableRow } from "@/domain/vault/table";
import { uuid } from "@/lib/uuid";
import { appOpen, appSave, type AppTable } from "@/server/app.functions";
import { Card, LinkCard, RowList, TextCard, WhenSeen } from "./AppCards";
import { CardForm, LinkEditor, ListEditor, TextEditor } from "./AppEditors";
import { AppFilters } from "./AppFilters";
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
type Opened = { canEdit: boolean; pages: AppPage[]; tables: Record<string, AppTable | null> };
type Editing =
  { type: "item"; item: AppItem; isNew: boolean } | { type: "filter" } | { type: "page" } | null;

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
  const waiting = useRef<AppPage[] | null>(null);
  const saving = useRef(false);

  const load = useCallback(async () => {
    const result = await appOpen({ data: where }).catch(() => null);
    if (!result?.ok) {
      setMessage(result?.error ?? t("No se pudo abrir la aplicación."));
      return;
    }
    rev.current = result.design.rev;
    waiting.current = null;
    setOpened({ canEdit: result.canEdit, pages: result.design.pages, tables: result.tables });
  }, [where]);
  useEffect(() => void load(), [load]);

  const save = async (pages: AppPage[]) => {
    setOpened((now) => now && { ...now, pages });
    waiting.current = pages;
    if (saving.current) return;
    saving.current = true;
    setMessage("");
    while (waiting.current) {
      const next: AppPage[] = waiting.current;
      waiting.current = null;
      const result = await appSave({ data: { ...where, rev: rev.current, pages: next } }).catch(
        () => ({ ok: false as const, stale: false, error: t("No se pudo guardar.") }),
      );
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

  const editable = Boolean(opened?.canEdit && mayEdit);
  const edits = editable && designing;
  const pages = opened?.pages ?? [];
  const page = pages.find((item) => item.id === pageId) ?? pages[0] ?? null;

  const known = targets.filter((target) => target.table);
  const from = source || (page ? tablesOf([page])[0] : undefined) || known[0]?.id || "";

  const tableInfo = opened?.tables;
  const wanted = useMemo(() => {
    if (!page || !tableInfo) return [];
    const fieldsOf = (id: string) => tableInfo[id]?.fields;
    const used = tablesOf([page]).filter((id) => tableInfo[id] !== null);
    // To design it every column is at hand; to look at it, only those it shows.
    const all = edits && from && !used.includes(from) ? [...used, from] : used;
    return all.map((tableId) => ({
      tableId,
      columns: edits || !tableInfo[tableId] ? null : columnsNeeded(page, tableId, fieldsOf),
    }));
  }, [page, tableInfo, edits, from]);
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
    if (page) void save(pages.map((item) => (item.id === page.id ? { ...item, ...patch } : item)));
  };
  const addPage = () => {
    const id = uuid();
    void save([
      ...pages,
      { id, name: t("Página {0}", { 0: pages.length + 1 }), filters: [], items: [] },
    ]);
    go(id);
  };
  const movePage = (by: 1 | -1) => {
    if (!page) return;
    const next = pages.filter((item) => item !== page);
    next.splice(pages.indexOf(page) + by, 0, page);
    void save(next);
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
    void save(next);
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
    if (item.type === "text") return item.text.split("\n")[0]!.replace(/^#+ /, "").slice(0, 60);
    if (item.type === "link")
      return item.title || pages.find((each) => each.id === item.pageId)?.name || t("Sin nombre");
    const table = tableOf(item.tableId);
    if (item.type === "list") return item.title || table?.title || t("Lista de filas");
    return titleOf(item.widget, table?.fields ?? opened.tables[item.tableId]?.fields ?? []);
  };

  const card = (item: AppItem, { grip, fill }: { grip: ReactNode; fill: boolean }) => {
    const actions = edits ? (
      <IconButton
        label={t("Editar «{0}»", { 0: nameOf(item) })}
        onClick={() => setEditing({ type: "item", item, isNew: false })}
      >
        <Pencil className="size-3.5" />
      </IconButton>
    ) : null;
    if (item.type === "text") return <TextCard text={item.text} grip={grip} actions={actions} />;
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

  const add = (type: AppItem["type"]) => {
    const base = { id: uuid(), wide: null, tall: null };
    const fields = tableOf(from)?.fields ?? [];
    if (type === "text") return open({ ...base, type, text: "" });
    if (type === "link")
      return open({
        ...base,
        type,
        title: "",
        pageId: pages.find((item) => item !== page)?.id ?? "",
      });
    if (type === "list")
      return open({
        ...base,
        type,
        tableId: from,
        title: "",
        fieldIds: fields.slice(0, Math.min(6, MAX_LIST_COLUMNS)).map((field) => field.id),
      });
    const by =
      fields.find((field) => field.type === "select") ?? fields.find((item) => !isNumeric(item));
    const value = fields.find((field) => field.type === "number");
    open({
      ...base,
      type,
      tableId: from,
      widget: {
        id: base.id,
        title: "",
        kind: by ? "columns" : "number",
        rowFieldId: by?.id ?? null,
        columnFieldId: null,
        valueFieldId: value?.id ?? null,
        aggregate: value ? "sum" : "count",
        unit: "month",
        wide: null,
        tall: null,
      },
    });
  };
  const open = (item: AppItem) => setEditing({ type: "item", item, isNew: true });
  const keep = (item: AppItem) => {
    if (!page) return;
    change({
      items: page.items.some((each) => each.id === item.id)
        ? page.items.map((each) => (each.id === item.id ? item : each))
        : [...page.items, item],
    });
    setEditing(null);
  };
  const forget = (id: string) => {
    if (page) change({ items: page.items.filter((item) => item.id !== id) });
    setEditing(null);
  };

  const ready = Boolean(tableOf(from));
  const room = Boolean(page && page.items.length < MAX_ITEMS);
  const newTable = !tablesOf(pages).includes(from) && tablesOf(pages).length >= MAX_TABLES;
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

        <div ref={body} data-widget-scroll className="min-h-0 min-w-0 flex-1 overflow-auto p-3">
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
              className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line p-2"
            >
              {known.length ? (
                <label className="flex min-w-0 items-center gap-2 text-sm text-muted">
                  {t("Datos de")}
                  <select
                    value={from}
                    onChange={(event) => setSource(event.target.value)}
                    className="h-9 max-w-52 min-w-0 rounded-md border border-line bg-inset px-2 text-fg"
                  >
                    {known.some((target) => target.id === from) ? null : (
                      <option value={from}>{t("No puedes ver esta tabla, o ya no está.")}</option>
                    )}
                    {known.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.title}
                        {target.place ? ` · ${target.place}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="text-sm text-muted">
                  {t("No hay ninguna tabla de la que sacar datos: crea una primero.")}
                </span>
              )}
              <button
                type="button"
                disabled={!ready || !room || newTable}
                onClick={() => add("chart")}
                className={TOOL}
              >
                <LayoutDashboard className="size-4" />
                {t("Gráfico")}
              </button>
              <button
                type="button"
                disabled={!ready || !room || newTable}
                onClick={() => add("list")}
                className={TOOL}
              >
                <List className="size-4" />
                {t("Lista")}
              </button>
              <button
                type="button"
                disabled={!ready || newTable || page.filters.length >= MAX_FILTERS}
                onClick={() => setEditing({ type: "filter" })}
                className={TOOL}
              >
                <Filter className="size-4" />
                {t("Filtro")}
              </button>
              <button type="button" disabled={!room} onClick={() => add("text")} className={TOOL}>
                <FileText className="size-4" />
                {t("Texto")}
              </button>
              <button
                type="button"
                disabled={!room || pages.length < 2}
                onClick={() => add("link")}
                className={TOOL}
              >
                <Link2 className="size-4" />
                {t("Botón")}
              </button>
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
          ) : page.items.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted">
              {edits
                ? t("Elige una tabla y añade gráficos, listas, filtros o texto.")
                : t("Esta página está vacía.")}
            </p>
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
          editing={editing}
          pages={pages.filter((item) => item !== page)}
          tableOf={tableOf}
          onClose={() => setEditing(null)}
          onSave={keep}
          onRemove={() => forget(editing.item.id)}
        />
      ) : null}
      {editing?.type === "filter" && page ? (
        <FilterEditor
          fields={(tableOf(from)?.fields ?? []).filter(
            (field) =>
              !page.filters.some((item) => item.tableId === from && item.fieldId === field.id),
          )}
          onClose={() => setEditing(null)}
          onSave={(fieldId) => {
            const filter: AppFilter = { id: uuid(), tableId: from, fieldId };
            change({ filters: [...page.filters, filter] });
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

function ItemEditor({
  editing,
  pages,
  tableOf,
  onSave,
  onClose,
  onRemove,
}: {
  editing: { item: AppItem; isNew: boolean };
  pages: AppPage[];
  tableOf: (id: string) => AppRows | null;
  onSave: (item: AppItem) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const { item, isNew } = editing;
  const rest = { onClose, onSave, onRemove: isNew ? undefined : onRemove };
  if (item.type === "text") return <TextEditor start={item} {...rest} />;
  if (item.type === "link") return <LinkEditor start={item} pages={pages} {...rest} />;
  const table = tableOf(item.tableId);
  // A card of a table that is gone can still be taken away.
  if (!table)
    return (
      <CardForm title={t("Quitar")} ready={false} {...rest} onSave={onClose}>
        <p className="text-muted">{t("No puedes ver esta tabla, o ya no está.")}</p>
      </CardForm>
    );
  if (item.type === "list")
    return <ListEditor start={item} fields={table.fields} tableTitle={table.title} {...rest} />;
  return (
    <WidgetEditor
      start={item.widget}
      isNew={isNew}
      fields={table.fields}
      rows={table.rows}
      read={table.read}
      onClose={onClose}
      onRemove={onRemove}
      onSave={(widget) => onSave({ ...item, widget })}
    />
  );
}

function FilterEditor({
  fields,
  onSave,
  onClose,
}: {
  fields: TableField[];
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
