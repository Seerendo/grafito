import {
  ChartGantt,
  Columns3,
  Download,
  FileSpreadsheet,
  Filter,
  Kanban,
  ListTree,
  Rows3,
  Save,
  Table2,
  Trash2,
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
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { UNDATED, type Condition } from "@/domain/projects/query";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import {
  workOptions,
  workViewRemove,
  workViews,
  workViewSave,
} from "@/server/work-views.functions";
import { Nothing, type Blank } from "./Nothing";
import { ColumnsDialog, FilterDialog, SaveDialog } from "./ViewDialogs";
import { WorkBoard } from "./WorkBoard";
import { WorkTable } from "./WorkTable";
import { WorkTimeline } from "./WorkTimeline";

const NOTHING: Condition[] = [];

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
  blank,
  create,
  onUnask,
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
  /** What it says when there is nothing, and no filter to blame. */
  blank?: Blank;
  /** What is done from here, at the end of the bar. */
  create?: ReactNode;
  /** Takes away what is asked besides, if that too is a filter for who looks. */
  onUnask?: () => void;
  onOpen: (ref: string) => void;
}) {
  const start = () =>
    first ?? viewOf("table", { where: [{ field: "closed", op: "is", value: false }] });
  const [view, setViewState] = useState<View>(() => leftView(place)?.view ?? start());
  const [savedId, setSavedId] = useState(() => leftView(place)?.savedId ?? "");
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [saved, setSaved] = useState<SavedView[]>([]);
  const [error, setError] = useState("");
  const [text, setText] = useState(view.query.text);
  const [dialog, setDialog] = useState<"filters" | "columns" | "save" | "remove" | null>(null);
  const [sending, setSending] = useState(false);
  const show = (next: View, id = savedId) => {
    setViewState(next);
    setSavedId(id);
    leaveView(place, next, id);
  };
  const ask = (query: Partial<View["query"]>) =>
    show({ ...view, query: { ...view.query, ...query } });
  const lay = (layout: Partial<View["layout"]>) =>
    show({ ...view, layout: { ...view.layout, ...layout } });

  const latest = useRef({ view, ask });
  latest.current = { view, ask };

  const readSaved = async () => {
    const answer = await workViews({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setSaved(answer.views.filter((one) => one.kind !== "list"));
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
  const download = async (format: FileFormat) => {
    setSending(true);
    const done = await toFile({ ...view, query }, options, title, format);
    setSending(false);
    if ("error" in done) return toast(t(done.error), "danger");
    toast(
      done.left
        ? t("{total} en el archivo. {left} no salen por su clasificación.", done)
        : t("{total} en el archivo.", done),
    );
  };
  const group = view.layout.group ?? "";
  const shared = saved.filter((item) => !item.mine);
  const own = saved.filter((item) => item.mine);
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
  return (
    <div data-ui="work-views" className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {keeps && saved.length ? (
          <Select
            label={t("Vista guardada")}
            value={savedId}
            onChange={(id) => open(saved.find((item) => item.id === id))}
            className="w-full text-sm @lg:w-52"
          >
            <option value="">{t("Sin guardar")}</option>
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
        <SearchField
          value={text}
          onChange={setText}
          placeholder={t("Buscar por título o referencia")}
          className="h-11 min-w-48 flex-1"
        />
        {base.some((item) => item.field === "closed") ? null : (
          <Select
            label={t("Qué paquetes ver")}
            value={closedIn(view.query)}
            onChange={(value) => show({ ...view, query: withClosed(view.query, value as Closed) })}
            className="w-36 text-sm"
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
          className="w-48 text-sm"
        >
          {view.kind === "board" ? null : <option value="">{t("Sin agrupar")}</option>}
          {groupFields(options, one).map((name) => (
            <option key={name} value={name}>
              {nameOfField(name, fields)}
            </option>
          ))}
        </Select>
        <div role="group" aria-label={t("Cómo verlo")} className="flex">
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
        <div className="flex flex-wrap">
          <Tool label={t("Filtros")} onClick={() => setDialog("filters")}>
            <Filter className="size-4" />
          </Tool>
          {/* A timeline has its columns, and its own way out: «Imprimir y exportar». */}
          {view.kind === "timeline" ? null : (
            <Tool
              label={view.kind === "board" ? t("Datos de las tarjetas") : t("Columnas")}
              onClick={() => setDialog("columns")}
            >
              <Columns3 className="size-4" />
            </Tool>
          )}
          {view.kind === "table" && !view.layout.group ? (
            <Tool
              label={t("Ver como árbol")}
              pressed={view.layout.tree}
              onClick={() => lay({ tree: !view.layout.tree })}
            >
              {view.layout.tree ? <ListTree className="size-4" /> : <Rows3 className="size-4" />}
            </Tool>
          ) : null}
          {view.kind === "timeline" ? null : (
            <>
              <Tool
                label={t("Descargar CSV")}
                disabled={sending}
                onClick={() => void download("csv")}
              >
                <Download className="size-4" />
              </Tool>
              <Tool
                label={t("Descargar XLSX")}
                disabled={sending}
                onClick={() => void download("xlsx")}
              >
                <FileSpreadsheet className="size-4" />
              </Tool>
            </>
          )}
          {keeps ? (
            <Tool label={t("Guardar vista")} onClick={() => setDialog("save")}>
              <Save className="size-4" />
            </Tool>
          ) : null}
          {chosen && (chosen.mine || manages) ? (
            <Tool label={t("Quitar vista")} onClick={() => setDialog("remove")}>
              <Trash2 className="size-4" />
            </Tool>
          ) : null}
        </div>
        {create}
      </div>
      {changed ? (
        <div data-ui="work-view-changed" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-full bg-elevated px-3 py-1 font-medium">{t("Modificada")}</span>
          <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
            {t("Lo que ves ya no es lo guardado en «{0}».", { 0: chosen.name })}
          </span>
          <button type="button" onClick={() => open(chosen)} className={PLAIN}>
            {t("Restablecer")}
          </button>
          {chosen.mine || manages ? (
            <button
              type="button"
              disabled={sending}
              title={chosen.mine ? undefined : t("Cambia para todo el proyecto")}
              onClick={() => void update()}
              className={PLAIN}
            >
              {t("Actualizar")}
            </button>
          ) : null}
          <button type="button" onClick={() => setDialog("save")} className={PLAIN}>
            {t("Guardar como…")}
          </button>
        </div>
      ) : null}
      {chips.length ? (
        <ul aria-label={t("Filtros")} className="flex flex-wrap gap-2">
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
          onSort={(sort) => ask({ sort })}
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
          onClose={() => setDialog(null)}
          onDone={(columns) => {
            lay({ columns });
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
