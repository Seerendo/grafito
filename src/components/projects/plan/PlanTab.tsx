import { ArrowRight, Hand } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY, showDay, showTime } from "@/app/projects/look";
import { planTree } from "@/app/projects/plan";
import { failed, useWorkNews, type Failure } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { planRead } from "@/server/planning.functions";
import type { PlannedRow, ReadPlan } from "@/server/projects/planning";
import { Labeled } from "../parts";
import { Warnings } from "./Preview";
import { usePlanChange } from "./use-plan-change";

const STEP = 200;
const SHOW = {
  all: "Todos",
  critical: "Los críticos",
  moving: "Los que hay que mover",
  undated: "Los que no tienen fechas",
} as const;
type Show = keyof typeof SHOW;
const shows: Record<Show, (row: PlannedRow) => boolean> = {
  all: () => true,
  critical: (row) => row.critical,
  moving: (row) => row.next !== null,
  undated: (row) => row.finish === null && !row.done && !row.cancelled,
};

/** The plan of a project: when it ends, what cannot slip, and what has to be planned again. */
export function PlanTab({
  projectId,
  onOpen,
}: {
  projectId: string;
  onOpen: (ref: string) => void;
}) {
  const [plan, setPlan] = useState<ReadPlan | null>(null);
  const [error, setError] = useState("");
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [most, setMost] = useState(STEP);
  const [from, setFrom] = useState<string | null>(null);
  /** Only the answer to the last question counts. */
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    const answer = await planRead({ data: { projectId } }).catch(() => null);
    if (mine !== turn.current) return;
    setPlan(answer?.ok ? answer.plan : null);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === projectId,
    () => void load(),
  );
  const { change, busy, element } = usePlanChange(() => void load());
  const tree = useMemo(() => planTree(plan?.rows ?? []), [plan]);
  if (!plan)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const plans = async (ask: { replan?: boolean; from?: string; free?: boolean }) => {
    setTrouble(await change({ projectId, ...ask }));
  };
  const listed = tree.filter(({ row }) => shows[show](row));
  const critical = plan.rows.filter((row) => row.critical && row.kind !== "summary").length;
  const review = plan.pending > 0 || plan.calendarChanged;
  const facts: [string, string][] = [
    [t("Termina"), showDay(plan.finish) || "—"],
    [t("Paquetes críticos"), String(critical)],
    [t("Por mover"), String(plan.pending)],
    [t("Planificado"), plan.plannedAt ? showTime(plan.plannedAt) : t("Nunca")],
  ];
  return (
    <div data-ui="plan" className="mx-auto grid max-w-6xl gap-4">
      {plan.noCalendar ? (
        <p role="status" className="rounded-xl border border-line p-4 text-sm">
          {t(
            "Nadie ha dicho todavía qué días se trabaja, y sin eso no se calcula ninguna fecha. Se dice en Configuración, para todos, o en los Ajustes del proyecto.",
          )}
        </p>
      ) : null}
      {plan.problem ? (
        <div role="alert" className="grid gap-1 rounded-xl border border-danger/40 p-4 text-sm">
          <p className="text-danger">{t(plan.problem.message)}</p>
          {plan.problem.path ? <p className="font-mono text-xs">{plan.problem.path}</p> : null}
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-line bg-surface p-3">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-1 text-base font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {review && !plan.noCalendar ? (
        <p role="status" className="text-sm">
          {plan.calendarChanged
            ? t("El calendario laboral cambió desde la última vez: revisa las fechas.")
            : t("Hay fechas que ya no son las que dice el plan.")}{" "}
          {plan.may.manage ? null : t("Las mueve quien dirige el proyecto.")}
        </p>
      ) : null}
      {plan.plannedFrom ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
          {t("Lo que queda se planificó desde el {0}: nada sin empezar va antes.", {
            0: showDay(plan.plannedFrom),
          })}
          {plan.may.manage ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void plans({ free: true })}
              className="min-h-11 underline underline-offset-4 hover:text-fg"
            >
              {t("Quitar ese límite")}
            </button>
          ) : null}
        </p>
      ) : null}
      {trouble ? (
        <p role="alert" className="text-sm text-danger">
          {t(trouble.error)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <Select
          label={t("Qué se ve")}
          value={show}
          onChange={(value) => {
            setShow(value as Show);
            setMost(STEP);
          }}
          className="min-w-48 flex-1 text-sm @3xl:max-w-72"
        >
          {Object.entries(SHOW).map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </Select>
        {plan.may.manage && !plan.noCalendar ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void plans({ replan: true })}
              className={review ? PRIMARY : PLAIN}
            >
              {t("Planificar de nuevo")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setFrom(plan.today)}
              className={PLAIN}
            >
              {t("Mover lo que queda…")}
            </button>
          </>
        ) : null}
      </div>
      <Warnings warnings={plan.warnings} onOpen={onOpen} />
      {listed.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {listed.slice(0, most).map(({ row, depth }) => (
            <li key={row.id}>
              <Row row={row} depth={show === "all" ? depth : 0} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
          {plan.rows.length ? t("Ninguno.") : t("Todavía no hay paquetes de trabajo.")}
        </p>
      )}
      {listed.length > most ? (
        <button
          type="button"
          onClick={() => setMost(most + STEP)}
          className={`${PLAIN} justify-self-center`}
        >
          {t("Ver más")}
        </button>
      ) : null}
      {from === null ? null : (
        <Modal title={t("Mover lo que queda")} onClose={() => setFrom(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setFrom(null);
              void plans({ from });
            }}
            className="grid gap-4"
          >
            <p className="text-sm text-muted">
              {t(
                "Lo que no ha empezado pasa a este día o a después, y a lo empezado se le cuenta desde él lo que le falta. Antes de cambiar nada verás cómo queda.",
              )}
            </p>
            <Labeled label={t("Desde el día")}>
              <input
                type="date"
                required
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className={FIELD}
              />
            </Labeled>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setFrom(null)} className={PLAIN}>
                {t("Cancelar")}
              </button>
              <button type="submit" className={PRIMARY}>
                {t("Ver cómo queda")}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {element}
    </div>
  );
}

function Row({
  row,
  depth,
  onOpen,
}: {
  row: PlannedRow;
  depth: number;
  onOpen: (ref: string) => void;
}) {
  const days = (count: number) => (count === 1 ? t("1 día") : t("{0} días", { 0: count }));
  const over = row.done || row.cancelled;
  return (
    <button
      type="button"
      data-planned={row.ref}
      onClick={() => onOpen(row.ref)}
      style={{ paddingInlineStart: `${1 + Math.min(depth, 8) * 1.25}rem` }}
      className="grid min-h-12 w-full gap-x-4 gap-y-1 py-2 pr-4 text-left text-sm hover:bg-elevated @3xl:grid-cols-[1fr_14rem_5rem_9rem] @3xl:items-center"
    >
      <span
        className={`min-w-0 [overflow-wrap:anywhere] ${row.kind === "summary" ? "font-semibold" : ""} ${over ? "text-muted" : ""}`}
      >
        <span className="mr-2 font-mono text-xs font-normal text-muted">{row.ref}</span>
        {row.title}
        {row.kind === "milestone" ? (
          <span className="ml-2 text-xs text-muted">{t("Hito")}</span>
        ) : null}
        {row.mode === "manual" && row.kind !== "summary" && row.finish ? (
          <Hand
            role="img"
            aria-label={t("Fechas puestas a mano")}
            className="ml-2 inline size-3.5 text-muted"
          />
        ) : null}
      </span>
      <span className="grid text-muted">
        <span>
          {row.finish
            ? row.start === row.finish
              ? showDay(row.finish)
              : `${showDay(row.start)} – ${showDay(row.finish)}`
            : t("Sin fechas")}
        </span>
        {row.next ? (
          <span className="flex flex-wrap items-center gap-1 text-fg">
            <ArrowRight aria-label={t("Tendría que ser")} className="size-3.5 text-muted" />
            {`${showDay(row.next.start)} – ${showDay(row.next.finish)}`}
          </span>
        ) : null}
      </span>
      <span className="text-muted tabular-nums">{row.days === null ? "" : days(row.days)}</span>
      <span className={row.critical ? "font-medium text-danger" : "text-muted"}>
        {row.critical
          ? t("Crítico")
          : row.float === null || row.kind === "summary"
            ? ""
            : t("Holgura: {0}", { 0: days(row.float) })}
      </span>
    </button>
  );
}
