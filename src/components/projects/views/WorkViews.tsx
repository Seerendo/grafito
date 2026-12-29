import {
  ArrowLeft,
  ChartGantt,
  Columns3,
  ChevronDown,
  Ellipsis,
  Filter,
  Kanban,
  ListTree,
  Rows3,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import {
  chipsOf,
  CLOSED,
  closedIn,
  columnFields,
  groupFields,
  keepColumns,
  keptColumns,
  leaveView,
  leftView,
  nameOfField,
  sameView,
  sayCondition,
  toFile,
  viewOf,
  withClosed,
  type Closed,
  type FileFormat,
  type View,
} from "@/app/projects/views";
import { usePanel } from "@/app/projects/panel";
import { asking, leaveReport, makeReport } from "@/app/projects/report";
import { savePdf } from "@/app/projects/save-pdf";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { MenuButton } from "@/components/ui/MenuButton";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { MOMENTS, MY_LISTS, querySchema, UNDATED, type Condition } from "@/domain/projects/query";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import {
  workOptions,
  workViewRemove,
  workViews,
  workViewSave,
} from "@/server/work-views.functions";
import { Nothing, type Blank } from "./Nothing";
import { PanelGroup, PanelRow, SidePanel } from "./SidePanel";
import { ColumnsDialog, FilterDialog, SaveDialog } from "./ViewDialogs";
import { WorkBoard } from "./WorkBoard";
import { WorkTable } from "./WorkTable";
import { WorkTimeline } from "./WorkTimeline";

const OPEN: Condition = { field: "closed", op: "is", value: false };
/** The questions there always are, before anybody keeps one. */
const USUAL: { id: string; name: string; where: Condition[]; sort: View["query"]["sort"] }[] = [
  { id: "open", name: "Todo abierto", where: [OPEN], sort: [] },
  {
    id: "recent",
    name: "Actividad reciente",
    where: [OPEN],
    sort: [{ field: "updatedAt", down: true }],
  },
  {
    id: "new",
    name: "Creado recientemente",
    where: [OPEN],
    sort: [{ field: "createdAt", down: true }],
  },
  { id: "late", name: "Vencido", where: MOMENTS.late, sort: [{ field: "due", down: false }] },
  { id: "all", name: "Todos, también los cerrados", where: [], sort: [] },
  { id: "created", name: "Creado por mí", where: MY_LISTS.created, sort: [] },
  { id: "assigned", name: "Asignado a mí", where: MY_LISTS.assigned, sort: [] },
];
const questionOf = ({ where, sort }: Pick<View["query"], "where" | "sort">) =>
  JSON.stringify([querySchema.parse({ where }).where, sort]);
/** With room, the lists are in a panel at the left; narrow, they are a choice of a list. */
const PANEL_KEY = "grafito.projects.work.panel";
const NOTHING: Condition[] = [];
const NO_MORE: ContextItem[] = [];

/**
 * The work seen as a table or as a board: of a project, or of all those that were given to them.
 * What it asks for and how it is shown can be kept with a name, for oneself or for the project.
 */
export function WorkViews({
  place,
  projectId,
  manages = false,
  title,
  base = NOTHING,
  first,
  keeps = true,
  side,
  only,
  blank,
  create,
  also = NO_MORE,
  adds = false,
  onUnask,
  onReport,
  onOpen,
}: {
  /** Where it is, to find it as it was left. */
  place: string;
  projectId: string | null;
  manages?: boolean;
  title: string;
  /** What is always asked besides, without a chip: a list of «Mis tareas». */
  base?: Condition[];
  first?: View;
  /** Whether views can be saved here. */
  keeps?: boolean;
  /**
   * The lists at the left where there is room: they lead back to what holds this, and null is
   * without them. Left out, they are its own.
   */
  side?: { onBack: () => void; onTurn: (on: boolean) => void } | null;
  /** The saved views offered: only those seen in this way. */
  only?: View["kind"];
  /** What it says when there is nothing, and no filter to blame. */
  blank?: Blank;
  /** What is done from here, at the end of the bar. */
  create?: ReactNode;
  /** What else is done now and then, in the menu. */
  also?: ContextItem[];
  /** Whether the table lets one be made with only its title. */
  adds?: boolean;
  /** Takes away what is asked besides, if that too is a filter for who looks. */
  onUnask?: () => void;
  /** Goes to the reports, with what is asked here. */
  onReport?: () => void;
  onOpen: (ref: string) => void;
}) {
  const start = () => {
    const fresh =
      first ?? viewOf("table", { where: [{ field: "closed", op: "is", value: false }] });
    const columns = keptColumns(place);
    return columns ? { ...fresh, layout: { ...fresh.layout, columns } } : fresh;
  };
  const [view, setViewState] = useState<View>(() => leftView(place)?.view ?? start());
  const [savedId, setSavedId] = useState(() => leftView(place)?.savedId ?? "");
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [saved, setSaved] = useState<SavedView[]>([]);
  const [error, setError] = useState("");
  const [text, setText] = useState(view.query.text);
  const [dialog, setDialog] = useState<"filters" | "columns" | "save" | "remove" | null>(null);
  const [ownPanel, turnOwn] = usePanel(PANEL_KEY);
  const panel = side === undefined ? ownPanel : side !== null;
  const turn = side?.onTurn ?? turnOwn;
  const [named, setNamed] = useState("");
  const [sending, setSending] = useState(false);
  /** Where there is no room: whether what searches and filters is unfolded. */
  const [tools, setTools] = useState(false);
  const show = (next: View, id = savedId) => {
    setViewState(next);
    setSavedId(id);
    leaveView(place, next, id);
  };
  const ask = (query: Partial<View["query"]>) =>
    show({ ...view, query: { ...view.query, ...query } });
  const lay = (layout: Partial<View["layout"]>) =>
    show({ ...view, layout: { ...view.layout, ...layout } });

  const extra = useRef<HTMLDivElement>(null);
  const latest = useRef({ view, ask });
  latest.current = { view, ask };

  const readSaved = async () => {
    const answer = await workViews({ data: { projectId } }).catch(() => null);
    if (answer?.ok)
      setSaved(
        answer.views.filter((one) =>
          only ? one.kind === only : !["list", "report", "paper"].includes(one.kind),
        ),
      );
  };
  useEffect(() => {
    let live = true;
    void workOptions({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setOptions(answer);
        else setError(failed(answer).error);
      });
    if (keeps) void readSaved();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each project
  }, [projectId, keeps]);
  useEffect(() => {
    // Over what there is when it is sent: a filter may have changed while it was written.
    const timer = setTimeout(() => {
      if (text !== latest.current.view.query.text) latest.current.ask({ text });
    }, 250);
    return () => clearTimeout(timer);
  }, [text]);

  const query = useMemo(
    () => ({
      ...view.query,
      projects: projectId ? [projectId] : view.query.projects,
      where: [...base, ...view.query.where],
    }),
    [view.query, projectId, base],
  );
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!options) return <p className="text-sm text-muted">{t("Cargando…")}</p>;

  const one = projectId !== null;
  const chosen = saved.find((item) => item.id === savedId);
  const { fields } = options;
  const chips = chipsOf(view.query);
  const open = (item: SavedView | undefined) => {
    const next = item
      ? { kind: item.kind as View["kind"], query: item.query, layout: item.layout }
      : start();
    setText(next.query.text);
    show(next, item?.id ?? "");
  };
  const download = async (format: FileFormat, report = false) => {
    setSending(true);
    const done = await toFile({ ...view, query }, options, title, format, report);
    setSending(false);
    if ("error" in done) return toast(t(done.error), "danger");
    toast(
      done.left
        ? t("{total} en el archivo. {left} no salen por su clasificación.", done)
        : t("{total} en el archivo.", done),
    );
  };
  /** The table as it is, on paper: its columns and its groups. */
  const paper = async () => {
    setSending(true);
    try {
      const done = await makeReport(
        asking(query, {
          form: "list",
          rows: view.layout.group ? [view.layout.group] : [],
          fields: view.layout.columns.slice(0, 20),
        }),
        options,
        title,
        true,
      );
      if ("error" in done) return toast(t(done.error), "danger");
      const { reportPdf } = await import("@/app/projects/paper-pdf");
      savePdf(await reportPdf(done.grid), title);
    } catch {
      toast(t("No se pudo completar."), "danger");
    } finally {
      setSending(false);
    }
  };
  const group = view.layout.group ?? "";
  const shared = saved.filter((item) => !item.mine);
  const own = saved.filter((item) => item.mine);
  const usual = savedId
    ? undefined
    : USUAL.find((one) => questionOf(one) === questionOf(view.query));
  const goUsual = ({ where, sort }: (typeof USUAL)[number]) => {
    const now = savedId ? start() : view;
    setText("");
    show({ ...now, query: { ...now.query, text: "", where, sort } }, "");
  };
  const byName = (name: string) => name.toLowerCase().includes(named.trim().toLowerCase());
  const groups = [
    {
      name: t("Por defecto"),
      rows: USUAL.map((one) => ({
        id: one.id,
        name: t(one.name),
        on: usual === one,
        go: () => goUsual(one),
      })),
    },
    ...[
      { name: projectId ? t("Del proyecto") : t("Compartidas"), of: shared },
      { name: t("Mías"), of: own },
    ].map(({ name, of }) => ({
      name,
      rows: of.map((item) => ({
        id: item.id,
        name: item.name,
        on: item.id === savedId,
        go: () => open(item),
      })),
    })),
  ]
    .map((group) => ({ ...group, rows: group.rows.filter((row) => byName(row.name)) }))
    .filter((group) => group.rows.length);
  const shown = { ...view, query };
  const changed = chosen !== undefined && !sameView(view, chosen);
  const update = async () => {
    if (!chosen) return;
    setSending(true);
    const answer = await workViewSave({
      data: {
        id: chosen.id,
        version: chosen.version,
        projectId,
        mine: chosen.mine,
        view: { name: chosen.name, kind: view.kind, query: view.query, layout: view.layout },
      },
    }).catch(() => null);
    setSending(false);
    if (!answer?.ok) return toast(t(failed(answer).error), "danger");
    toast(t("Vista actualizada"));
    await readSaved();
  };
  /** Without filters nor words; of those of a field, only those. */
  const clear = (of?: ReadonlySet<string>) => {
    const gone = (condition: Condition) =>
      of ? of.has(condition.field) : chips.includes(condition);
    if (!of) setText("");
    show({
      ...view,
      query: {
        ...view.query,
        text: of ? view.query.text : "",
        where: view.query.where.filter((item) => !gone(item)),
      },
    });
  };
  const nothing = (
    <Nothing
      onClear={
        chips.length || view.query.text || onUnask
          ? () => {
              clear();
              onUnask?.();
            }
          : null
      }
      blank={blank}
    />
  );
  // A timeline has its columns, and its own way out: «Imprimir y exportar».
  const columnsOf =
    view.kind === "timeline"
      ? null
      : view.kind === "board"
        ? t("Datos de las tarjetas")
        : t("Columnas");
  const trees = view.kind === "table" && !view.layout.group;
  const turnTree = () => lay({ tree: !view.layout.tree });
  const inMenu = (): ContextItem[] => {
    const narrow = extra.current?.offsetParent === null;
    return [
      ...(narrow && columnsOf ? [{ label: columnsOf, onClick: () => setDialog("columns") }] : []),
      ...(narrow && trees
        ? [
            {
              label: view.layout.tree ? t("Ver sin árbol") : t("Ver como árbol"),
              onClick: turnTree,
            },
          ]
        : []),
      ...(view.kind === "timeline" || sending
        ? []
        : [
            { label: t("Datos en CSV"), onClick: () => void download("csv") },
            { label: t("Datos en XLSX"), onClick: () => void download("xlsx") },
            { label: t("Informe en XLSX"), onClick: () => void download("xlsx", true) },
            { label: t("Lista en PDF"), onClick: () => void paper() },
          ]),
      ...(onReport
        ? [
            {
              label: t("Hacer un informe con esto"),
              onClick: () => {
                leaveReport(
                  place,
                  asking(query, {
                    form: view.kind === "table" ? "list" : "cross",
                    rows: [view.layout.group ?? "statusId"],
                    fields: view.layout.columns,
                  }),
                );
                onReport();
              },
            },
          ]
        : []),
      ...(keeps ? [{ label: t("Guardar vista"), onClick: () => setDialog("save") }] : []),
      ...also,
      ...(chosen && (chosen.mine || manages)
        ? [{ label: t("Quitar esta vista"), danger: true, onClick: () => setDialog("remove") }]
        : []),
    ];
  };
  const search = (
    <SearchField
      value={text}
      onChange={setText}
      placeholder={t("Buscar por título o referencia")}
      className={`h-11 @lg:w-auto @lg:min-w-48 @lg:flex-1 ${keeps ? "w-full" : "min-w-32 flex-1"}`}
    />
  );
  /** What is asked that cannot be seen while the tools are folded. */
  const asked = chips.length + (view.query.text ? 1 : 0);
  const board = (
    <div className="@container grid min-w-0 grid-cols-1 gap-4">
      {keeps && panel ? (
        <h2 className="hidden text-lg font-semibold [overflow-wrap:anywhere] @4xl/views:block">
          {chosen?.name ?? (usual ? t(usual.name) : t("Sin guardar"))}
        </h2>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {keeps ? (
          <Select
            label={t("Vista guardada")}
            value={savedId || (usual ? `usual:${usual.id}` : "")}
            onChange={(id) => {
              const one = USUAL.find((item) => `usual:${item.id}` === id);
              if (one) goUsual(one);
              else open(saved.find((item) => item.id === id));
            }}
            className={`min-w-32 flex-1 text-sm @lg:w-52 @lg:flex-none ${panel ? "@4xl/views:hidden" : ""}`}
          >
            {savedId || usual ? null : <option value="">{t("Sin guardar")}</option>}
            <optgroup label={t("Por defecto")}>
              {USUAL.map((item) => (
                <option key={item.id} value={`usual:${item.id}`}>
                  {t(item.name)}
                </option>
              ))}
            </optgroup>
            {shared.length ? (
              <optgroup label={t("Del proyecto")}>
                {shared.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {own.length ? (
              <optgroup label={t("Mías")}>
                {own.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        ) : null}
        {changed ? (
          <MenuButton
            title={t("Lo que ves ya no es lo guardado en «{0}».", { 0: chosen.name })}
            items={() => [
              { label: t("Restablecer"), onClick: () => open(chosen) },
              ...(chosen.mine || manages
                ? [
                    {
                      label: chosen.mine ? t("Actualizar") : t("Actualizar para todo el proyecto"),
                      onClick: () => void update(),
                    },
                  ]
                : []),
              { label: t("Guardar como…"), onClick: () => setDialog("save") },
            ]}
            className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-elevated pr-3 pl-4 text-sm font-medium text-fg"
          >
            {t("Modificada")}
            <ChevronDown aria-hidden="true" className="size-4" />
          </MenuButton>
        ) : null}
        {keeps ? null : search}
        <button
          type="button"
          aria-expanded={tools}
          aria-label={t("Buscar y filtrar")}
          title={t("Buscar y filtrar")}
          onClick={() => setTools(!tools)}
          className={`relative grid size-11 shrink-0 place-items-center rounded-md hover:bg-elevated hover:text-fg @lg:hidden ${tools ? "bg-elevated text-fg" : "text-muted"}`}
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          {asked ? (
            <span className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.65rem] font-semibold text-accent-fg tabular-nums">
              <span className="sr-only">{t("Filtros puestos:")} </span>
              {asked}
            </span>
          ) : null}
        </button>
        {/* Without room they are folded, and the work begins sooner. */}
        <div
          data-ui="work-tools"
          className={`${tools ? "flex" : "hidden"} order-last w-full flex-wrap items-center gap-2 @lg:contents`}
        >
          {keeps ? search : null}
          {base.some((item) => item.field === "closed") ? null : (
            <Select
              label={t("Qué paquetes ver")}
              value={closedIn(view.query)}
              onChange={(value) =>
                show({ ...view, query: withClosed(view.query, value as Closed) })
              }
              className="min-w-32 flex-1 text-sm @lg:w-36 @lg:flex-none"
            >
              {(Object.keys(CLOSED) as Closed[]).map((key) => (
                <option key={key} value={key}>
                  {t(CLOSED[key])}
                </option>
              ))}
            </Select>
          )}
          <Select
            label={
              view.kind === "board"
                ? t("Columnas por")
                : view.kind === "timeline"
                  ? t("Filas por")
                  : t("Agrupar por")
            }
            value={group}
            onChange={(value) => lay({ group: value || null, limits: {} })}
            className="min-w-32 flex-1 text-sm @lg:w-48 @lg:flex-none"
          >
            {view.kind === "board" ? null : <option value="">{t("Sin agrupar")}</option>}
            {groupFields(options, one).map((name) => (
              <option key={name} value={name}>
                {nameOfField(name, fields)}
              </option>
            ))}
          </Select>
          <div role="group" aria-label={t("Cómo verlo")} className="flex gap-1.5">
            <Tool
              label={t("Tabla")}
              pressed={view.kind === "table"}
              onClick={() => show({ ...view, kind: "table" })}
            >
              <Table2 className="size-4" />
            </Tool>
            <Tool
              label={t("Tablero")}
              pressed={view.kind === "board"}
              onClick={() =>
                show({
                  ...view,
                  kind: "board",
                  // By state, those that end too: a card is taken there when it is done.
                  query: view.layout.group ? view.query : withClosed(view.query, "all"),
                  layout: { ...view.layout, group: view.layout.group ?? "statusId" },
                })
              }
            >
              <Kanban className="size-4" />
            </Tool>
            <Tool
              label={t("Cronología")}
              pressed={view.kind === "timeline"}
              onClick={() =>
                show({
                  ...view,
                  kind: "timeline",
                  // By person, or by project when there are several.
                  layout: {
                    ...view.layout,
                    group: view.layout.group ?? (one ? "assigneeId" : "projectId"),
                  },
                })
              }
            >
              <ChartGantt className="size-4" />
            </Tool>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Tool label={t("Filtros")} onClick={() => setDialog("filters")}>
              <Filter className="size-4" />
            </Tool>
            {/* Where there is no room, these are in the menu. */}
            <div ref={extra} className="hidden gap-1.5 @lg:flex">
              {columnsOf ? (
                <Tool label={columnsOf} onClick={() => setDialog("columns")}>
                  <Columns3 className="size-4" />
                </Tool>
              ) : null}
              {trees ? (
                <Tool label={t("Ver como árbol")} pressed={view.layout.tree} onClick={turnTree}>
                  {view.layout.tree ? (
                    <ListTree className="size-4" />
                  ) : (
                    <Rows3 className="size-4" />
                  )}
                </Tool>
              ) : null}
            </div>
          </div>
        </div>
        <MenuButton
          label={t("Más opciones")}
          items={inMenu}
          className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </MenuButton>
        {create}
      </div>
      {chips.length ? (
        <ul
          aria-label={t("Filtros")}
          className={`flex-wrap gap-2 @lg:flex ${tools ? "flex" : "hidden"}`}
        >
          {chips.map((condition) => {
            const said = sayCondition(condition, options);
            return (
              <li
                key={JSON.stringify(condition)}
                className="flex max-w-full items-center rounded-full border border-line bg-surface pl-3 text-sm"
              >
                <span className="min-w-0 truncate">{said}</span>
                <button
                  type="button"
                  aria-label={t("Quitar el filtro {0}", { 0: said })}
                  onClick={() =>
                    ask({ where: view.query.where.filter((item) => item !== condition) })
                  }
                  className="grid size-11 shrink-0 place-items-center rounded-full text-muted hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={() => clear()} className={PLAIN}>
              {t("Quitar los filtros")}
            </button>
          </li>
        </ul>
      ) : null}
      {view.kind === "timeline" ? (
        <WorkTimeline
          view={shown}
          options={options}
          projectId={projectId}
          title={chosen?.name ?? title}
          nothing={nothing}
          onLayout={lay}
          onOpen={onOpen}
          onUndated={() =>
            show({
              ...view,
              kind: "table",
              query: {
                ...view.query,
                where: [
                  ...view.query.where.filter(
                    (one) => !UNDATED.some((undated) => undated.field === one.field),
                  ),
                  ...UNDATED,
                ],
              },
            })
          }
        />
      ) : view.kind === "board" ? (
        <WorkBoard
          view={shown}
          options={options}
          projectId={projectId}
          savedId={savedId}
          limits={!chosen || chosen.mine || manages}
          nothing={nothing}
          onUnfilter={clear}
          onLayout={lay}
          onOpen={onOpen}
        />
      ) : (
        <WorkTable
          view={shown}
          options={options}
          projectId={projectId}
          nothing={nothing}
          adds={adds}
          onSort={(sort) => ask({ sort })}
          onColumns={() => setDialog("columns")}
          onOpen={onOpen}
        />
      )}
      {dialog === "filters" ? (
        <FilterDialog
          where={chips}
          options={options}
          one={one}
          onClose={() => setDialog(null)}
          onDone={(where) => {
            ask({ where: [...view.query.where.filter((item) => !chips.includes(item)), ...where] });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "columns" ? (
        <ColumnsDialog
          chosen={view.layout.columns}
          all={columnFields(options, one)}
          fields={fields}
          usual={(first ?? viewOf("table", {})).layout.columns}
          onClose={() => setDialog(null)}
          onDone={(columns) => {
            lay({ columns });
            // Those of a saved view are kept with it.
            if (!savedId) keepColumns(place, columns);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "save" ? (
        <SaveDialog
          view={view}
          projectId={projectId}
          manages={manages}
          saved={chosen && (chosen.mine || manages) ? chosen : undefined}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            show(view, id);
            toast(t("Vista guardada"));
            void readSaved();
          }}
        />
      ) : null}
      {dialog === "remove" && chosen ? (
        <Sure
          title={t("Quitar vista")}
          text={
            chosen.mine
              ? t("Se quita «{0}». Los paquetes no cambian.", { 0: chosen.name })
              : t("Se quita «{0}» para todo el proyecto. Los paquetes no cambian.", {
                  0: chosen.name,
                })
          }
          action={t("Quitar")}
          onClose={() => setDialog(null)}
          onYes={async () => {
            const answer = await workViewRemove({ data: { id: chosen.id } }).catch(() => null);
            setDialog(null);
            if (!answer?.ok) return void toast(t(failed(answer).error), "danger");
            show(view, "");
            void readSaved();
          }}
        />
      ) : null}
    </div>
  );
  return (
    <div data-ui="work-views" className="@container/views min-w-0">
      {keeps ? (
        <div
          className={`grid min-w-0 grid-cols-1 items-start gap-4 ${
            panel
              ? "@4xl/views:grid-cols-[15rem_minmax(0,1fr)]"
              : side === null
                ? ""
                : "@4xl/views:grid-cols-[auto_minmax(0,1fr)]"
          }`}
        >
          {side === null ? null : (
            <SidePanel
              ui="work-panel"
              label={t("Qué lista")}
              head={
                side ? (
                  <button
                    type="button"
                    onClick={side.onBack}
                    title={t("Volver al menú del proyecto")}
                    className="flex min-h-10 w-full items-center gap-2 rounded-md px-1.5 text-left text-sm font-semibold hover:bg-elevated"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    {only === "board" ? t("Tableros") : t("Paquetes de trabajo")}
                  </button>
                ) : (
                  <span className="text-sm font-semibold">{t("Paquetes de trabajo")}</span>
                )
              }
              open={panel}
              onTurn={turn}
              className="hidden @4xl/views:grid"
            >
              {saved.length ? (
                <SearchField
                  value={named}
                  onChange={setNamed}
                  placeholder={t("Buscar por nombre")}
                  className="h-10"
                />
              ) : null}
              {groups.map((group) => (
                <PanelGroup key={group.name} name={group.name}>
                  {group.rows.map((row) => (
                    <PanelRow
                      key={row.id}
                      data={{ "data-view": row.id }}
                      on={row.on}
                      label={row.name}
                      onClick={row.go}
                    />
                  ))}
                </PanelGroup>
              ))}
            </SidePanel>
          )}
          {board}
        </div>
      ) : (
        board
      )}
    </div>
  );
}

function Tool({
  label,
  pressed,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  /** Only for what stays on. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`grid size-11 shrink-0 place-items-center rounded-md hover:bg-elevated hover:text-fg disabled:opacity-50 ${
        pressed ? "bg-elevated text-fg" : "text-muted"
      }`}
    >
      {children}
    </button>
  );
}
