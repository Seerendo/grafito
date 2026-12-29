import { ArrowRight, FlaskConical, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { dayNumber } from "@/domain/calendar/time";
import type { DaySpan, GanttZoom } from "@/domain/projects/gantt";
import { baselineDrawn } from "@/server/baselines.functions";
import { planChange } from "@/server/planning.functions";
import type { NewLink, PlanItemAsk, PlanPreview, ReadPlan } from "@/server/projects/planning";
import type { ReadProject } from "@/server/projects/projects";
import { GanttExport } from "../gantt/Export";
import { Gantt } from "../gantt/Gantt";
import type { GanttProposal, GanttRow } from "../gantt/types";
import { Baselines } from "./Baselines";
import { NoCalendar, type CalendarDoors } from "./NoCalendar";
import { NoDates } from "./NoDates";
import { usePlan } from "./use-plan";
import { usePlanChange } from "./use-plan-change";

/** What was tried, all of it together, and what would come out. */
type Trial = {
  items: PlanItemAsk[];
  link: NewLink[];
  unlink: string[];
  plan: ReadPlan;
  preview: PlanPreview | null;
};

/** What a drag or the form asks for, in the words of the server. */
function asked(
  proposal: GanttProposal,
  plan: ReadPlan,
): Partial<{ items: PlanItemAsk[]; link: NewLink[]; unlink: string[] }> {
  if (proposal.kind === "unlink") return { unlink: [proposal.id] };
  if (proposal.kind === "link") {
    const { from, to, type, lag, lagUnit } = proposal;
    return { link: [{ from, to, type, lag, lagUnit }] };
  }
  const { id, notBefore, start, finish, since } = proposal;
  // The version is that of what is written: in a simulation it goes ahead.
  const row = plan.rows.find((one) => one.id === id);
  if (!row) return {};
  return {
    items: [
      {
        id,
        version: row.version,
        patch: notBefore === undefined ? {} : { notBefore },
        ...((start || finish) && {
          place: { ...(start && { start }), ...(finish && { finish, ...(since && { since }) }) },
        }),
      },
    ],
  };
}

/** The new on top of what was already tried: of a package or of a pair, only the last counts. */
function together(trial: Trial, more: ReturnType<typeof asked>) {
  const items = new Map(trial.items.map((one) => [one.id, one]));
  for (const one of more.items ?? []) {
    const old = items.get(one.id);
    items.set(one.id, { ...one, patch: { ...old?.patch, ...one.patch } });
  }
  const pair = (link: Pick<NewLink, "from" | "to">) => `${link.from} ${link.to}`;
  const links = new Map(trial.link.map((one) => [pair(one), one]));
  for (const one of more.link ?? []) links.set(pair(one), one);
  const unlink = new Set(trial.unlink);
  for (const id of more.unlink ?? []) {
    const link = trial.plan.links.find((one) => one.id === id);
    // One that was only tried is not there to be taken away.
    if (link && links.delete(pair(link))) continue;
    unlink.add(id);
  }
  return { items: [...items.values()], link: [...links.values()], unlink: [...unlink] };
}

/** Who asks for a change reads the plan again, once, and waits for it. */
const NOTHING = () => undefined;

/** The plan of a project drawn in time. What is done in it is asked of the server, that decides. */
export function GanttTab({
  project,
  doors,
  onOpen,
}: {
  project: ReadProject;
  doors: CalendarDoors;
  onOpen: (ref: string) => void;
}) {
  const projectId = project.id;
  const { plan, error, load } = usePlan(projectId);
  const [zoom, setZoom] = useState<GanttZoom>("week");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  /** Each step of what is being tried, to go back one; null: what is done is done. */
  const [trials, setTrials] = useState<Trial[] | null>(null);
  const [trouble, setTrouble] = useState("");
  const [base, setBase] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<ReadonlyMap<string, DaySpan> | null>(null);
  useEffect(() => {
    setDrawn(null);
    if (!base) return;
    let live = true;
    void baselineDrawn({ data: { projectId, id: base } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setDrawn(new Map(answer.dates.map((one) => [one.id, one])));
        else setTrouble(failed(answer).error);
      });
    return () => {
      live = false;
    };
  }, [projectId, base]);
  const { settle, busy: writing, element } = usePlanChange(NOTHING);
  /** Something else is being tried: until it is known, there is nothing to undo nor to apply. */
  const [trying, setTrying] = useState(false);
  const busy = writing || trying;
  const trial = trials?.at(-1);
  const shown = trial?.plan ?? plan;
  const rows = useMemo(
    () => (shown ? rowsOf(shown, trial ? plan : null, drawn) : []),
    [shown, trial, plan, drawn],
  );
  const refs = useMemo(() => new Map(rows.map((row) => [row.id, row.code])), [rows]);
  const worked = shown?.worked;
  const isWorking = useCallback(
    (date: string) => worked?.days[dayNumber(date) - dayNumber(worked.from)] !== "0",
    [worked],
  );
  if (!plan || !shown)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );

  /** One that waits for others does not go back because it is asked to: it is said, or it seems broken. */
  const held = (proposal: GanttProposal, now: ReadPlan | null) => {
    if (proposal.kind !== "dates" || !proposal.notBefore) return;
    const row = now?.rows.find((one) => one.id === proposal.id);
    const start = row?.next?.start ?? row?.start;
    if (row && start && start > proposal.notBefore)
      toast(
        t("{0} empieza el {1}: antes no lo dejan sus dependencias o el calendario.", {
          0: row.ref,
          1: showDay(start),
        }),
      );
  };
  const attempt = async (proposal: GanttProposal): Promise<string | null> => {
    if (!trials || !trial) {
      const answer = await settle({ projectId, ...asked(proposal, plan) });
      if (typeof answer !== "boolean") return t(answer.error);
      // Given up: nothing was written, and there is nothing to read again.
      if (answer) held(proposal, await load());
      return null;
    }
    if (trying) return t("Espera a que termine lo anterior.");
    const all = together(trial, asked(proposal, plan));
    setTrying(true);
    const answer = await planChange({ data: { projectId, ...all, simulate: true } }).catch(
      () => null,
    );
    setTrying(false);
    if (!answer?.ok) return t(failed(answer).error);
    if (answer.state !== "preview" || !answer.simulated) return null;
    const next = { ...all, items: answer.simulated.items, plan: answer.simulated.plan };
    setTrials([...trials, { ...next, preview: answer.preview }]);
    held(proposal, next.plan);
    return null;
  };
  const apply = async () => {
    if (!trial) return;
    setTrouble("");
    const { items, link, unlink } = trial;
    const answer = await settle({ projectId, items, link, unlink });
    if (answer === true) {
      await load();
      setTrials(null);
    } else if (answer) setTrouble(answer.error);
  };

  return (
    <div data-ui="gantt" className="flex min-h-full flex-col gap-3">
      {plan.noCalendar ? <NoCalendar doors={doors} /> : null}
      {plan.problem ? (
        <p role="alert" className="text-sm text-danger">
          {t(plan.problem.message)} <span className="font-mono text-xs">{plan.problem.path}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {trials && trial ? (
          <div
            role="status"
            data-ui="what-if"
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-accent/60 px-3 py-2"
          >
            <strong className="font-semibold">{t("Simulación: no se guarda nada")}</strong>
            {trial.preview ? <Outcome preview={trial.preview} /> : null}
            <span className="ml-auto flex flex-wrap gap-2">
              <button
                type="button"
                disabled={trials.length < 2 || busy}
                onClick={() => setTrials(trials.slice(0, -1))}
                className={`${PLAIN} flex items-center gap-2`}
              >
                <Undo2 aria-hidden="true" className="size-4" />
                {t("Deshacer")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setTrouble("");
                  setTrials(null);
                }}
                className={PLAIN}
              >
                {t("Descartar")}
              </button>
              <button
                type="button"
                disabled={trials.length < 2 || busy}
                onClick={() => void apply()}
                className={PRIMARY}
              >
                {t("Aplicar…")}
              </button>
            </span>
          </div>
        ) : (
          <>
            {plan.pending ? (
              <p role="status" className="text-muted">
                {t("Hay fechas que ya no son las que dice el plan.")}
              </p>
            ) : null}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {rows.length ? (
                <GanttExport
                  rows={rows}
                  links={shown.links}
                  today={shown.today}
                  zoom={zoom}
                  title={project.name}
                />
              ) : null}
              <Baselines projectId={projectId} may={plan.may} chosen={base} onChoose={setBase} />
            </span>
            {plan.may.change && !plan.noCalendar && !plan.problem ? (
              <button
                type="button"
                onClick={() =>
                  setTrials([{ items: [], link: [], unlink: [], plan, preview: null }])
                }
                title={t("Probar cambios sin guardar nada")}
                className={`${PLAIN} flex items-center gap-2`}
              >
                <FlaskConical aria-hidden="true" className="size-4" />
                {t("¿Y si…?")}
              </button>
            ) : null}
          </>
        )}
      </div>
      {plan.may.change && rows.length && !rows.some((row) => row.start || row.finish) ? (
        <NoDates>
          {t(
            "Elige una fila y pulsa «Cambiar fechas»: pones su comienzo y su fin y, en «Predecesoras», a cuáles espera. Los automáticos se colocan solos detrás.",
          )}
        </NoDates>
      ) : null}
      {trouble ? (
        <p role="alert" className="text-sm text-danger">
          {t(trouble)}
        </p>
      ) : null}
      {rows.length ? (
        // Room for its tools, the dates and some rows: in a short window it is the page that moves.
        <div className="relative min-h-80 flex-1">
          <div
            className={`absolute inset-0 overflow-hidden rounded-xl border ${trial ? "border-accent/60" : "border-line"}`}
          >
            <Gantt
              label={t("Diagrama de {0}", { 0: project.name })}
              rows={rows}
              links={shown.links}
              today={shown.today}
              zoom={zoom}
              onZoom={setZoom}
              closed={closed}
              onToggle={(id, open) =>
                setClosed((was) => {
                  const next = new Set(was);
                  if (open) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              onOpen={(id) => onOpen(refs.get(id)!)}
              onChange={plan.may.change ? attempt : undefined}
              isWorking={worked ? isWorking : undefined}
            />
          </div>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
          {t("Todavía no hay paquetes de trabajo.")}
        </p>
      )}
      {element}
    </div>
  );
}

/** What comes out of what was tried, in a line. */
function Outcome({ preview }: { preview: PlanPreview }) {
  const { finish, total } = preview;
  return (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-muted">{t("El proyecto termina")}</span>
        {finish.before === finish.after ? null : (
          <>
            {showDay(finish.before) || t("sin fechas")}
            <ArrowRight aria-label={t("pasa a")} className="size-4 text-muted" />
          </>
        )}
        <strong className="font-semibold">{showDay(finish.after) || t("sin fechas")}</strong>
      </span>
      <span className="text-muted">
        {total === 1 ? t("Se movería 1 paquete") : t("Se moverían {0} paquetes", { 0: total })}
      </span>
      {preview.hidden ? (
        <span className="text-muted">{t("También mueve algo que no puedes ver.")}</span>
      ) : null}
    </>
  );
}

/** The rows as they are drawn; of a simulation, where they would be, and under them where they are. */
function rowsOf(
  plan: ReadPlan,
  real: ReadPlan | null,
  base: ReadonlyMap<string, DaySpan> | null,
): GanttRow[] {
  const were = new Map<string, DaySpan>(real ? [] : base);
  for (const { id, start, finish } of real?.rows ?? [])
    if (start && finish) were.set(id, { start, finish });
  return plan.rows.map((row) => {
    const { start, finish, days } = (real && row.next) || row;
    return {
      id: row.id,
      parentId: row.parentId,
      code: row.ref,
      title: row.title,
      kind: row.kind,
      mode: row.mode,
      start,
      finish,
      notBefore: row.notBefore,
      deadline: row.deadline,
      baseline: were.get(row.id) ?? null,
      days,
      float: row.float,
      progress: row.progress,
      critical: row.critical,
      blocked: row.blocked,
      done: row.done,
      movable: row.movable,
      resizable: row.resizable,
    };
  });
}
