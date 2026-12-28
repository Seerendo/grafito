import { ArrowDown, ArrowUp, Ellipsis, FileText, Filter, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { t } from "@/app/i18n";
import { DetailContext, useDetail, type Detail } from "@/app/projects/detail";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import {
  asking,
  behindOf,
  forgetBehind,
  leaveBehind,
  leaveReport,
  leftReport,
  looksAtHours,
  makeReport,
  measuresFor,
  nameOfMeasure,
  nameOfPart,
  partsFor,
  PERIOD_NAME,
  PRESETS,
  reportFile,
  type Asking,
  type Behind,
  type Grid,
} from "@/app/projects/report";
import {
  chipsOf,
  CLOSED,
  closedIn,
  columnFields,
  COLUMNS_FIRST,
  nameOfField,
  sayCondition,
  viewOf,
  withClosed,
  type Closed,
} from "@/app/projects/views";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { MenuButton } from "@/components/ui/MenuButton";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { layoutSchema } from "@/domain/projects/query";
import { dayPart, ofHours, PERIODS } from "@/domain/projects/report";
import { MOST_COLUMNS, MOST_ROWS, type Report } from "@/domain/projects/report-shape";
import type { WorkOptions } from "@/server/projects/query";
import type { SavedView } from "@/server/projects/views";
import { workOptions, workViewRemove, workViews } from "@/server/work-views.functions";
import { ColumnsDialog, FilterDialog, SaveDialog } from "../views/ViewDialogs";
import { WorkTable } from "../views/WorkTable";
import { ReportTable } from "./ReportTable";

const TOOL =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30";

/**
 * A report of the work: what goes in its rows and columns, what is added up, and the table at once.
 * With room, what it has and its table scroll apart: the files and the heads stay in sight.
 * It is kept as a template and goes to a sheet or to a PDF as it is seen, for each one with only
 * what they may see.
 */
export function ReportBoard({
  place,
  projectId,
  manages = false,
  title,
  onOpen,
}: {
  /** Where it is, to find it as it was left. */
  place: string;
  projectId: string | null;
  manages?: boolean;
  title: string;
  onOpen: (ref: string) => void;
}) {
  const [now, setNow] = useState(() => {
    const was = leftReport(place);
    return was ?? { asks: PRESETS[0]!.asks, templateId: PRESETS[0]!.id };
  });
  const { asks, templateId } = now;
  const { report } = asks;
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [saved, setSaved] = useState<SavedView[]>([]);
  const [error, setError] = useState("");
  const [grid, setGrid] = useState<Grid | null>(null);
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [setup, setSetup] = useState(false);
  const [dialog, setDialog] = useState<"filters" | "fields" | "save" | "remove" | null>(null);
  const [behind, setBehind] = useState<Behind | null>(() => behindOf(place));
  useEffect(() => forgetBehind(place), [place]);
  const detail = useDetail();
  const board = useRef<HTMLDivElement>(null);
  const figures = () => [
    ...(board.current?.querySelectorAll<HTMLElement>('[data-ui="report-table"] button') ?? []),
  ];
  /** Without it, back to the figure it was opened from. */
  const toFigure = useRef(-1);
  /** Closes the detail that is beside the packages of a figure, if there is one. */
  const inner = useRef<(() => boolean) | null>(null);
  const closeBehind = () => {
    toFigure.current = behind?.figure ?? -1;
    setBehind(null);
  };
  // The table may still be on its way, when they came back from the page of a package.
  useEffect(() => {
    if (behind || !grid || toFigure.current < 0) return;
    const at = toFigure.current;
    toFigure.current = -1;
    if (document.activeElement === document.body) figures()[at]?.focus();
  }, [behind, grid]);
  const show = (asks: Asking, templateId = now.templateId) => {
    setNow({ asks, templateId });
    leaveReport(place, asks, templateId);
  };
  const put = (part: Partial<Report>) => show({ ...asks, report: { ...report, ...part } });

  const readSaved = async () => {
    const answer = await workViews({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setSaved(answer.views.filter((one) => one.kind === "report"));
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
    void readSaved();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each project
  }, [projectId]);

  const one = projectId !== null;
  const asked = useMemo<Asking>(
    () => ({
      query: { ...asks.query, projects: projectId ? [projectId] : asks.query.projects },
      report: asks.report,
    }),
    [asks, projectId],
  );
  const template = saved.find((item) => item.id === templateId);
  const preset = PRESETS.find((item) => item.id === templateId);
  const name = template?.name ?? (preset ? t(preset.name) : t("Informe"));
  const called = `${name} · ${title}`;
  const turn = useRef(0);
  useEffect(() => {
    if (!options) return;
    const mine = (turn.current += 1);
    setBusy(true);
    // While they choose, only the last one is made.
    const timer = setTimeout(() => {
      void makeReport(asked, options, called).then((done) => {
        if (mine !== turn.current) return;
        setBusy(false);
        setWrong("error" in done ? done.error : "");
        if ("grid" in done) setGrid(done.grid);
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [asked, options, called]);

  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!options) return <p className="text-sm text-muted">{t("Cargando…")}</p>;

  const { fields } = options;
  const list = report.form === "list";
  const chips = chipsOf(asks.query);
  const send = async (format: "xlsx" | "csv" | "pdf") => {
    setSending(true);
    try {
      const done = await makeReport(asked, options, called, true);
      if ("error" in done) return toast(t(done.error), "danger");
      if (format === "pdf") {
        const { reportPdf } = await import("@/app/projects/report-pdf");
        const url = URL.createObjectURL(await reportPdf(done.grid));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${called}.pdf`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else reportFile(done.grid, format);
      toast(t("Informe descargado"));
    } catch {
      toast(t("No se pudo completar."), "danger");
    } finally {
      setSending(false);
    }
  };
  const choose = (id: string) => {
    const kept = saved.find((item) => item.id === id);
    const ready = PRESETS.find((item) => item.id === id);
    if (kept?.layout.report) show(asking(kept.query, kept.layout.report), id);
    else if (ready) show(ready.asks, id);
  };
  const parts = partsFor(options, one, list);
  const used = new Set([...report.rows, ...report.columns]);
  /** By who logged hours or when, only hours and packages are added up. */
  const divide = (next: Pick<Report, "rows" | "columns">) => {
    const hours = [...next.rows, ...next.columns].some(ofHours);
    const measures = hours
      ? report.measures.filter((measure) => measure === "loggedMinutes" || measure === "count")
      : report.measures;
    put({ ...next, measures: measures.length ? measures : ["loggedMinutes"] });
  };
  const level = (which: "rows" | "columns", label: string, most: number) => (
    <Levels
      label={label}
      chosen={report[which]}
      most={most}
      nameOf={(part) => nameOfPart(part, fields)}
      onChange={(next) => divide({ rows: report.rows, columns: report.columns, [which]: next })}
      offered={[
        { label: t("Del paquete"), parts: parts.own },
        { label: t("Por fechas"), parts: parts.days },
        { label: t("De las horas apuntadas"), parts: parts.hours },
      ].map((group) => ({
        ...group,
        parts: group.parts.filter(
          (part) =>
            !used.has(part) &&
            ![...used].some((other) => dayPart(part) && other.split(":")[0] === part.split(":")[0]),
        ),
      }))}
    />
  );
  const shared = saved.filter((item) => !item.mine);
  const own = saved.filter((item) => item.mine);
  const menu = (): ContextItem[] => [
    { label: t("Descargar los datos en CSV"), onClick: () => void send("csv") },
    { label: t("Guardar como plantilla"), onClick: () => setDialog("save") },
    ...(template && (template.mine || manages)
      ? [{ label: t("Quitar esta plantilla"), danger: true, onClick: () => setDialog("remove") }]
      : []),
  ];

  return (
    <div
      ref={board}
      data-ui="report"
      className="grid min-w-0 grid-cols-1 gap-4 @4xl:h-full @4xl:min-h-96 @4xl:grid-rows-[auto_minmax(0,1fr)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select
          label={t("Plantilla")}
          value={template || preset ? templateId : ""}
          onChange={choose}
          className="w-full text-sm @xl:w-80"
        >
          {template || preset ? null : <option value="">{t("Informe sin guardar")}</option>}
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
          <optgroup label={t("Para empezar")}>
            {PRESETS.map((item) => (
              <option key={item.id} value={item.id}>
                {t(item.name)}
              </option>
            ))}
          </optgroup>
        </Select>
        <button
          type="button"
          aria-expanded={setup}
          onClick={() => setSetup(!setup)}
          className={`${PLAIN} @4xl:hidden`}
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          {t("Qué lleva")}
        </button>
        <span role="status" className="text-sm text-muted">
          {busy ? t("Calculando…") : ""}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={sending || !grid}
            onClick={() => void send("xlsx")}
            className={PLAIN}
          >
            XLSX
          </button>
          <button
            type="button"
            disabled={sending || !grid}
            onClick={() => void send("pdf")}
            className={PRIMARY}
          >
            <FileText aria-hidden="true" className="size-4" />
            PDF
          </button>
          <MenuButton label={t("Más opciones")} items={menu} className={TOOL}>
            <Ellipsis aria-hidden="true" className="size-4" />
          </MenuButton>
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 @4xl:min-h-0 @4xl:grid-cols-[18rem_minmax(0,1fr)] @4xl:grid-rows-[minmax(0,1fr)]">
        <section
          aria-label={t("Qué lleva el informe")}
          data-ui="report-setup"
          className={`${setup ? "grid" : "hidden"} gap-5 rounded-xl border border-line bg-surface p-4 @4xl:grid @4xl:max-h-full @4xl:overflow-y-auto`}
        >
          <div role="group" aria-label={t("Forma")} className="grid grid-cols-2 gap-2">
            {(
              [
                ["cross", t("Cifras")],
                ["list", t("Lista de paquetes")],
              ] as const
            ).map(([form, label]) => (
              <button
                key={form}
                type="button"
                aria-pressed={report.form === form}
                onClick={() =>
                  form === "list"
                    ? put({
                        form,
                        rows: report.rows.filter((part) => !ofHours(part) && part !== "closedAt"),
                        fields: report.fields.length ? report.fields : COLUMNS_FIRST,
                      })
                    : put({ form })
                }
                className={`min-h-11 rounded-md border px-2 text-sm ${
                  report.form === form
                    ? "border-accent font-medium text-fg"
                    : "border-line text-muted hover:text-fg"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {level("rows", list ? t("Agrupar por") : t("Filas"), MOST_ROWS)}
          {list ? (
            <Part label={t("Propiedades")}>
              <p className="text-sm text-muted">
                {report.fields.map((field) => nameOfField(field, fields)).join(", ")}
              </p>
              <button type="button" onClick={() => setDialog("fields")} className={PLAIN}>
                {t("Elegir propiedades")}
              </button>
            </Part>
          ) : (
            <>
              {level("columns", t("Columnas"), MOST_COLUMNS)}
              <Levels
                label={t("Qué se suma")}
                chosen={report.measures}
                most={6}
                least={1}
                nameOf={(measure) => nameOfMeasure(measure, fields)}
                onChange={(measures) => put({ measures })}
                offered={[
                  {
                    label: "",
                    parts: measuresFor(options, report).filter(
                      (measure) => !report.measures.includes(measure),
                    ),
                  },
                ]}
              />
            </>
          )}
          {!list && looksAtHours(report) ? (
            <Part label={t("Horas entre dos días")}>
              <div className="grid grid-cols-2 gap-2">
                {(["from", "to"] as const).map((end) => (
                  <input
                    key={end}
                    type="date"
                    aria-label={end === "from" ? t("Desde") : t("Hasta")}
                    value={report[end]}
                    onChange={(event) => put({ [end]: event.target.value })}
                    className="h-11 min-w-0 rounded-md border border-line bg-inset px-2 text-sm text-fg"
                  />
                ))}
              </div>
            </Part>
          ) : null}
          <Part label={t("Qué paquetes")}>
            <Select
              label={t("Qué paquetes ver")}
              value={closedIn(asks.query)}
              onChange={(value) =>
                show({ ...asks, query: withClosed(asks.query, value as Closed) })
              }
              className="text-sm"
            >
              {(Object.keys(CLOSED) as Closed[]).map((key) => (
                <option key={key} value={key}>
                  {t(CLOSED[key])}
                </option>
              ))}
            </Select>
            {chips.length ? (
              <ul aria-label={t("Filtros")} className="grid gap-1">
                {chips.map((condition) => {
                  const said = sayCondition(condition, options);
                  return (
                    <li
                      key={JSON.stringify(condition)}
                      className="flex items-center rounded-md border border-line pl-3 text-sm"
                    >
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{said}</span>
                      <button
                        type="button"
                        aria-label={t("Quitar el filtro {0}", { 0: said })}
                        onClick={() =>
                          show({
                            ...asks,
                            query: {
                              ...asks.query,
                              where: asks.query.where.filter((item) => item !== condition),
                            },
                          })
                        }
                        className={TOOL}
                      >
                        <X className="size-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <button type="button" onClick={() => setDialog("filters")} className={PLAIN}>
              <Filter aria-hidden="true" className="size-4" />
              {t("Filtros")}
            </button>
          </Part>
        </section>
        <section
          aria-label={t("Vista previa")}
          className="grid min-w-0 gap-3 @4xl:flex @4xl:max-h-full @4xl:min-h-0 @4xl:flex-col"
        >
          {wrong ? (
            <p role="alert" className="text-sm text-danger">
              {t(wrong)}
            </p>
          ) : grid ? (
            <>
              <div>
                <h2 data-ui="report-title" className="text-base font-semibold">
                  {grid.title}
                </h2>
                {grid.about.map((line) => (
                  <p key={line} className="text-sm text-muted">
                    {line}
                  </p>
                ))}
              </div>
              {grid.rows.length > 1 || grid.packages ? (
                <ReportTable
                  grid={grid}
                  stale={busy}
                  onAsk={(ask, count, said) =>
                    setBehind({
                      ask,
                      count,
                      said,
                      sort: asks.query.sort,
                      figure: figures().indexOf(document.activeElement as HTMLElement),
                    })
                  }
                  onOpen={onOpen}
                />
              ) : (
                <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
                  {looksAtHours(report)
                    ? t("No hay horas apuntadas que contar con lo que has elegido.")
                    : t("Ningún paquete cumple lo que has elegido: quita algún filtro.")}
                </p>
              )}
              {list && grid.packages > 200 ? (
                <p className="text-sm text-muted">
                  {t("Aquí se ven los primeros 200 paquetes; en el archivo van los {0}.", {
                    0: grid.packages,
                  })}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted">{t("Calculando…")}</p>
          )}
        </section>
      </div>
      {dialog === "filters" ? (
        <FilterDialog
          where={chips}
          options={options}
          one={one}
          onClose={() => setDialog(null)}
          onDone={(where) => {
            const rest = asks.query.where.filter((item) => !chips.includes(item));
            show({ ...asks, query: { ...asks.query, where: [...rest, ...where] } });
            setDialog(null);
          }}
        />
      ) : dialog === "fields" ? (
        <ColumnsDialog
          title={t("Propiedades")}
          chosen={report.fields}
          all={columnFields(options, one)}
          fields={fields}
          onClose={() => setDialog(null)}
          onDone={(chosen) => {
            put({ fields: chosen });
            setDialog(null);
          }}
        />
      ) : dialog === "save" ? (
        <SaveDialog
          title={t("Guardar como plantilla")}
          view={{
            kind: "report",
            query: asks.query,
            layout: layoutSchema.parse({ report }),
          }}
          projectId={projectId}
          manages={manages}
          saved={template && (template.mine || manages) ? template : undefined}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            toast(t("Plantilla guardada"));
            void readSaved().then(() => show(asks, id));
          }}
        />
      ) : dialog === "remove" && template ? (
        <Sure
          title={t("Quitar plantilla")}
          text={
            template.mine
              ? t("Se quita «{0}». Los paquetes no cambian.", { 0: template.name })
              : t("Se quita «{0}» para todo el proyecto. Los paquetes no cambian.", {
                  0: template.name,
                })
          }
          action={t("Quitar")}
          onClose={() => setDialog(null)}
          onYes={async () => {
            const answer = await workViewRemove({ data: { id: template.id } }).catch(() => null);
            setDialog(null);
            if (!answer?.ok) return toast(t(failed(answer).error), "danger");
            show(asks, "");
            await readSaved();
          }}
        />
      ) : null}
      {behind ? (
        <Modal
          title={t("Paquetes de esa cifra: {0}", { 0: behind.count })}
          onClose={closeBehind}
          wide="full"
          closable
          onEscape={() => inner.current?.() ?? false}
        >
          <BehindTable
            asks={asked}
            behind={behind}
            about={grid?.about ?? []}
            options={options}
            projectId={projectId}
            page={detail.page}
            inner={inner}
            onSort={(sort) => setBehind({ ...behind, sort })}
            onOpen={(ref) => {
              leaveBehind(place, { ...behind, ref });
              onOpen(ref);
            }}
          />
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * The packages a figure counts, with what it crosses. The detail of one is beside them, or in
 * their place where there is no room, and closing it goes back to them.
 */
function BehindTable({
  asks,
  behind: { ask, said, sort, ref: last },
  about,
  options,
  projectId,
  page,
  inner,
  onSort,
  onOpen,
}: {
  asks: Asking;
  behind: Behind;
  about: string[];
  options: WorkOptions;
  projectId: string | null;
  page: Detail["page"];
  /** What Escape does here before it closes the dialog. */
  inner: RefObject<(() => boolean) | null>;
  onSort: (sort: Behind["sort"]) => void;
  onOpen: (ref: string) => void;
}) {
  const [seen, setSeen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const focus = (ref: string, button: string) =>
    box.current?.querySelector<HTMLElement>(`[data-work="${CSS.escape(ref)}"] ${button}`)?.focus();
  const view = useMemo(
    () =>
      viewOf(
        "table",
        { ...asks.query, sort, where: [...asks.query.where, ...ask] },
        projectId
          ? {}
          : { columns: ["ref", "title", "projectId", "statusId", "assigneeId", "due"] },
      ),
    [asks, ask, sort, projectId],
  );
  // Back from the page of one, to its row, once it has been read again.
  useEffect(() => {
    if (!last) return;
    let tries = 80;
    const timer = setInterval(() => {
      focus(last, '[data-column="title"] button:last-of-type');
      const there = document.activeElement?.closest("[data-work]");
      if (there || (tries -= 1) < 0) clearInterval(timer);
    }, 50);
    return () => clearInterval(timer);
  }, [last]);
  const close = () => {
    const ref = seen;
    setSeen(null);
    if (ref) requestAnimationFrame(() => focus(ref, "button[aria-pressed]"));
  };
  useEffect(() => {
    inner.current = () => {
      if (!seen) return false;
      close();
      return true;
    };
    return () => {
      inner.current = null;
    };
  });
  return (
    <DetailContext.Provider value={{ ref: seen, show: (ref) => (ref ? setSeen(ref) : close()) }}>
      <div ref={box} data-ui="report-behind" className="@container clear-both">
        <div className="mb-3 grid gap-1 text-sm">
          <ul aria-label={t("Qué se ha elegido")} className="flex flex-wrap gap-2">
            {(said.length ? said : [t("Todo el informe")]).map((one) => (
              <li
                key={one}
                className="max-w-full rounded-full border border-line px-3 py-1 [overflow-wrap:anywhere]"
              >
                {one}
              </li>
            ))}
          </ul>
          {about.map((line) => (
            <p key={line} className="text-muted">
              {line}
            </p>
          ))}
        </div>
        <div className={seen ? "flex h-[max(24rem,calc(85dvh-12rem))] gap-4" : ""}>
          <div className={`min-w-0 flex-1 ${seen ? "hidden overflow-y-auto @4xl:block" : ""}`}>
            <WorkTable
              view={view}
              options={options}
              projectId={projectId}
              nothing={<p className="text-sm text-muted">{t("Ninguno.")}</p>}
              onSort={onSort}
              onOpen={onOpen}
            />
          </div>
          {seen && page ? (
            <aside
              data-ui="work-detail"
              aria-label={t("Detalle de {0}", { 0: seen })}
              className="@container relative flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface @4xl:w-[clamp(22rem,38%,32rem)] @4xl:shrink-0"
            >
              {page(seen, { onOpen: setSeen, onClose: close, onWhole: () => onOpen(seen) })}
            </aside>
          ) : null}
        </div>
      </div>
    </DetailContext.Provider>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-semibold">{label}</h3>
      {children}
    </div>
  );
}

/** What it is divided by, one level inside another, in the order they have. */
function Levels({
  label,
  chosen,
  most,
  least = 0,
  offered,
  nameOf,
  onChange,
}: {
  label: string;
  chosen: string[];
  most: number;
  least?: number;
  offered: { label: string; parts: string[] }[];
  nameOf: (part: string) => string;
  onChange: (chosen: string[]) => void;
}) {
  const swap = (at: number) => {
    const next = [...chosen];
    [next[at - 1], next[at]] = [next[at]!, next[at - 1]!];
    onChange(next);
  };
  const groups = offered.filter((group) => group.parts.length);
  return (
    <Part label={label}>
      {chosen.length ? (
        <ol className="divide-y divide-line overflow-hidden rounded-md border border-line">
          {chosen.map((part, at) => {
            const said = nameOf(part);
            const day = dayPart(part);
            return (
              <li key={part} data-part={part} className="flex flex-wrap items-center pl-3 text-sm">
                <span className="min-w-24 flex-1 py-2 [overflow-wrap:anywhere]">{said}</span>
                {chosen.length > 1 ? (
                  <>
                    <button
                      type="button"
                      disabled={at === 0}
                      aria-label={t("Subir {0}", { 0: said })}
                      onClick={() => swap(at)}
                      className={TOOL}
                    >
                      <ArrowUp className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={at === chosen.length - 1}
                      aria-label={t("Bajar {0}", { 0: said })}
                      onClick={() => swap(at + 1)}
                      className={TOOL}
                    >
                      <ArrowDown className="size-4" />
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  disabled={chosen.length <= least}
                  aria-label={t("Quitar {0}", { 0: said })}
                  onClick={() => onChange(chosen.filter((one) => one !== part))}
                  className={TOOL}
                >
                  <X className="size-4" />
                </button>
                {day ? (
                  <Select
                    label={t("Cada cuánto: {0}", { 0: said })}
                    value={day.period}
                    onChange={(period) =>
                      onChange(chosen.map((one) => (one === part ? `${day.field}:${period}` : one)))
                    }
                    className="mr-3 mb-2 w-full text-sm"
                  >
                    {PERIODS.map((period) => (
                      <option key={period} value={period}>
                        {t(PERIOD_NAME[period])}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {chosen.length < most && groups.length ? (
        <Select
          label={t("Añadir a {0}", { 0: label })}
          value=""
          onChange={(part) => part && onChange([...chosen, part])}
          className="text-sm"
        >
          <option value="">{t("Añadir…")}</option>
          {groups.map((group) =>
            group.label ? (
              <optgroup key={group.label} label={group.label}>
                {group.parts.map((part) => (
                  <option key={part} value={part}>
                    {nameOf(part)}
                  </option>
                ))}
              </optgroup>
            ) : (
              group.parts.map((part) => (
                <option key={part} value={part}>
                  {nameOf(part)}
                </option>
              ))
            ),
          )}
        </Select>
      ) : null}
    </Part>
  );
}
