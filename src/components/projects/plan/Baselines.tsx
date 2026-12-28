import { ArrowLeft, Bookmark, ChartGantt, Scale, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY, showDay, showTime } from "@/app/projects/look";
import { failed, showMinutes, type Failure } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import {
  baselineCompare,
  baselineList,
  baselineMake,
  baselineRemove,
} from "@/server/baselines.functions";
import type { Baseline, Comparison, ComparedRow, Figures } from "@/server/projects/baselines";
import { Labeled } from "../parts";
import { Actions, Alert } from "../setup/Bits";

const QUIET =
  "flex h-11 items-center justify-center gap-2 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg disabled:opacity-50";

type View =
  | { kind: "list" }
  | { kind: "make" }
  | { kind: "compare"; baseline: Baseline }
  | { kind: "remove"; baseline: Baseline };

/** «3 días más tarde», «2 días antes», «el mismo día». */
function lateness(days: number | null): string {
  if (days === null) return "—";
  if (days === 0) return t("El mismo día");
  const count = Math.abs(days);
  if (days > 0) return count === 1 ? t("1 día más tarde") : t("{0} días más tarde", { 0: count });
  return count === 1 ? t("1 día antes") : t("{0} días antes", { 0: count });
}
const longer = (days: number | null) => {
  if (!days) return null;
  const count = Math.abs(days);
  if (days > 0)
    return count === 1 ? t("1 día laborable más") : t("{0} días laborables más", { 0: count });
  return count === 1 ? t("1 día laborable menos") : t("{0} días laborables menos", { 0: count });
};
const effort = (minutes: number | null) =>
  !minutes
    ? null
    : minutes > 0
      ? t("{0} más de esfuerzo", { 0: showMinutes(minutes) })
      : t("{0} menos de esfuerzo", { 0: showMinutes(-minutes) });
const span = (figures: Figures) =>
  !figures.finish
    ? t("Sin fechas")
    : figures.start === figures.finish || !figures.start
      ? showDay(figures.finish)
      : `${showDay(figures.start)} – ${showDay(figures.finish)}`;

/**
 * The baselines of a project: saved, compared with the plan of now, drawn in the diagram, and
 * deleted with a reason.
 */
export function Baselines({
  projectId,
  may,
  chosen,
  onChoose,
}: {
  projectId: string;
  may: { change: boolean; manage: boolean };
  /** The one drawn in the diagram. */
  chosen: string | null;
  onChoose: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    opener.current?.focus();
  }, []);
  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={PLAIN}
      >
        <Bookmark className="size-4" />
        {t("Líneas base")}
      </button>
      {open ? (
        <Dialog
          projectId={projectId}
          manage={may.manage}
          chosen={chosen}
          onChoose={(id) => {
            onChoose(id);
            if (id) close();
          }}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function Dialog({
  projectId,
  manage,
  chosen,
  onChoose,
  onClose,
}: {
  projectId: string;
  manage: boolean;
  chosen: string | null;
  onChoose: (id: string | null) => void;
  onClose: () => void;
}) {
  const [baselines, setBaselines] = useState<Baseline[] | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<View>({ kind: "list" });
  const load = useCallback(async () => {
    const answer = await baselineList({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setBaselines(answer.baselines);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  const back = async (again: boolean) => {
    setView({ kind: "list" });
    if (again) await load();
  };
  const full = (baselines?.length ?? 0) >= 20;
  return (
    <Modal
      title={t("Líneas base")}
      onClose={onClose}
      wide
      keepOpen={view.kind === "make" || view.kind === "remove"}
    >
      <div className="grid gap-4 @container">
        {view.kind === "list" ? (
          <>
            <p className="text-sm text-muted">
              {t(
                "Una línea base es una copia de las fechas y el esfuerzo del plan en un momento, para compararlo con el de ahora. No cambia nunca; como mucho hay 20.",
              )}
            </p>
            <Alert text={error} />
            {manage ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!baselines || full}
                  onClick={() => setView({ kind: "make" })}
                  className={PRIMARY}
                >
                  {t("Guardar una línea base")}
                </button>
                {full ? (
                  <p className="text-sm text-muted">
                    {t("Ya hay 20: elimina alguna para guardar otra.")}
                  </p>
                ) : null}
              </div>
            ) : null}
            {!baselines ? (
              error ? null : (
                <p role="status" className="text-sm text-muted">
                  {t("Cargando…")}
                </p>
              )
            ) : baselines.length === 0 ? (
              <p className="text-sm text-muted">{t("Todavía no hay ninguna.")}</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {baselines.map((baseline) => (
                  <li
                    key={baseline.id}
                    data-baseline={baseline.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 text-sm"
                  >
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="font-medium [overflow-wrap:anywhere]">
                        {baseline.name}
                        {chosen === baseline.id ? (
                          <span className="ml-2 text-xs font-normal text-accent">
                            {t("En el diagrama")}
                          </span>
                        ) : null}
                      </p>
                      <p className="text-xs text-muted">
                        {t("{0} · {1}", {
                          0: showTime(baseline.at),
                          1: baseline.by || t("Alguien"),
                        })}
                      </p>
                      <p className="text-xs text-muted [overflow-wrap:anywhere]">
                        {baseline.reason}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setView({ kind: "compare", baseline })}
                        aria-label={t("Comparar {0}", { 0: baseline.name })}
                        className={QUIET}
                      >
                        <Scale className="size-4" />
                        {t("Comparar")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={chosen === baseline.id}
                        onClick={() => onChoose(chosen === baseline.id ? null : baseline.id)}
                        aria-label={
                          chosen === baseline.id
                            ? t("Quitar {0} del diagrama", { 0: baseline.name })
                            : t("Ver {0} en el diagrama", { 0: baseline.name })
                        }
                        className={QUIET}
                      >
                        <ChartGantt className="size-4" />
                        {chosen === baseline.id
                          ? t("Quitar del diagrama")
                          : t("Verla en el diagrama")}
                      </button>
                      {manage ? (
                        <button
                          type="button"
                          onClick={() => setView({ kind: "remove", baseline })}
                          aria-label={t("Eliminar {0}", { 0: baseline.name })}
                          className={QUIET}
                        >
                          <Trash2 className="size-4" />
                          <span className="hidden @xl:inline">{t("Eliminar")}</span>
                        </button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : view.kind === "make" ? (
          <MakeForm projectId={projectId} onDone={back} />
        ) : view.kind === "remove" ? (
          <RemoveForm
            projectId={projectId}
            baseline={view.baseline}
            onDone={async (gone) => {
              if (gone && chosen === view.baseline.id) onChoose(null);
              await back(gone);
            }}
          />
        ) : (
          <Compare projectId={projectId} baseline={view.baseline} onBack={() => void back(false)} />
        )}
      </div>
    </Modal>
  );
}

/** A heading that takes the focus when its part of the dialog appears. */
function Heading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h3 ref={ref} tabIndex={-1} className="text-base font-semibold outline-none">
      {children}
    </h3>
  );
}

function MakeForm({
  projectId,
  onDone,
}: {
  projectId: string;
  onDone: (again: boolean) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const ready = name.trim() !== "" && reason.trim() !== "";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    const answer = await baselineMake({ data: { projectId, name, reason } }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setFailure(failed(answer));
    toast(t("Línea base guardada."));
    await onDone(true);
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3">
      <Heading>{t("Guardar una línea base")}</Heading>
      <p className="text-sm text-muted">
        {t(
          "Se copian las fechas, la duración y el esfuerzo de cada paquete, y sus dependencias; no lo que está en la papelera, ni documentos ni descripciones.",
        )}
      </p>
      <Labeled label={t("Nombre")}>
        <input
          value={name}
          maxLength={60}
          required
          autoFocus
          onChange={(event) => setName(event.target.value)}
          className={FIELD}
        />
      </Labeled>
      <Labeled label={t("Motivo")}>
        <textarea
          value={reason}
          maxLength={500}
          required
          onChange={(event) => setReason(event.target.value)}
          className={AREA}
        />
      </Labeled>
      <Alert text={failure?.error ?? ""} />
      <Actions>
        <button type="button" onClick={() => void onDone(false)} className={PLAIN}>
          {t("Cancelar")}
        </button>
        <button type="submit" disabled={busy || !ready} className={PRIMARY}>
          {busy ? t("Guardando…") : t("Guardar")}
        </button>
      </Actions>
    </form>
  );
}

function RemoveForm({
  projectId,
  baseline,
  onDone,
}: {
  projectId: string;
  baseline: Baseline;
  onDone: (gone: boolean) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !reason.trim()) return;
    setBusy(true);
    const answer = await baselineRemove({
      data: { projectId, id: baseline.id, reason },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setFailure(failed(answer));
    toast(t("Línea base eliminada."));
    await onDone(true);
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3">
      <Heading>{t("¿Eliminar la línea base {0}?", { 0: baseline.name })}</Heading>
      <p className="text-sm text-muted">
        {t("Se elimina entera y no se puede recuperar. El motivo queda en la auditoría.")}
      </p>
      <Labeled label={t("Motivo")}>
        <textarea
          value={reason}
          maxLength={500}
          required
          autoFocus
          onChange={(event) => setReason(event.target.value)}
          className={AREA}
        />
      </Labeled>
      <Alert text={failure?.error ?? ""} />
      <Actions>
        <button type="button" onClick={() => void onDone(false)} className={PLAIN}>
          {t("Cancelar")}
        </button>
        <button
          type="submit"
          disabled={busy || !reason.trim()}
          className="flex h-11 items-center justify-center gap-2 rounded-md border border-danger/50 px-4 text-sm text-danger disabled:opacity-50"
        >
          {busy ? t("Eliminando…") : t("Eliminar")}
        </button>
      </Actions>
    </form>
  );
}

const WHY: Record<Comparison["gone"][number]["why"], string> = {
  moved: "Pasó a otro proyecto",
  trash: "En la papelera",
  deleted: "Eliminado para siempre",
};

function Compare({
  projectId,
  baseline,
  onBack,
}: {
  projectId: string;
  baseline: Baseline;
  onBack: () => void;
}) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void baselineCompare({ data: { projectId, id: baseline.id } })
      .catch(() => null)
      .then((answer) => {
        if (!live) return;
        if (answer?.ok) setComparison(answer.comparison);
        setError(answer?.ok ? "" : failed(answer).error);
      });
    return () => {
      live = false;
    };
  }, [projectId, baseline.id]);
  const counts = comparison?.counts;
  return (
    <div data-ui="baseline-compare" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className={QUIET}>
          <ArrowLeft className="size-4" />
          {t("Volver")}
        </button>
        <Heading>{t("{0} frente a lo de ahora", { 0: baseline.name })}</Heading>
      </div>
      <Alert text={error} />
      {!comparison ? (
        error ? null : (
          <p role="status" className="text-sm text-muted">
            {t("Cargando…")}
          </p>
        )
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
            {(
              [
                [t("Terminaba"), showDay(comparison.finish.then) || "—"],
                [t("Termina"), showDay(comparison.finish.now) || "—"],
                [t("Diferencia"), lateness(comparison.finish.variance)],
                [
                  t("Sin cambios"),
                  counts!.same === 1 ? t("1 paquete") : t("{0} paquetes", { 0: counts!.same }),
                ],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-xl border border-line bg-surface p-3">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-1 text-base font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {comparison.hidden ? (
            <p role="note" className="text-sm text-muted">
              {t("Hay paquetes que no puedes ver: no se cuentan ni se nombran.")}
            </p>
          ) : null}
          <Group title={t("Cambiados")} count={counts!.changed}>
            <Changed rows={comparison.changed} />
          </Group>
          <Group title={t("Añadidos desde entonces")} count={counts!.added}>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {comparison.added.map((row) => (
                <li key={row.id} className="grid gap-0.5 p-3 text-sm">
                  <Name row={row} />
                  <span className="text-muted">{span(row.now)}</span>
                </li>
              ))}
            </ul>
          </Group>
          <Group title={t("Los que ya no están")} count={counts!.gone}>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {comparison.gone.map((row) => (
                <li key={row.id} className="grid gap-0.5 p-3 text-sm">
                  <Name row={row} />
                  <span className="text-muted">
                    {t(WHY[row.why])} · {t("Entonces: {0}", { 0: span(row.then) })}
                  </span>
                </li>
              ))}
            </ul>
          </Group>
        </>
      )}
    </div>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h4 className="text-sm font-semibold">
        {title} <span className="font-normal text-muted tabular-nums">({count})</span>
      </h4>
      {count === 0 ? <p className="text-sm text-muted">{t("Ninguno.")}</p> : children}
      {count > 500 ? (
        <p className="text-xs text-muted">{t("Se muestran los 500 primeros.")}</p>
      ) : null}
    </section>
  );
}

function Name({ row }: { row: { ref: string; title: string; kind: string } }) {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      <span className="mr-2 font-mono text-xs text-muted">{row.ref}</span>
      {row.title}
      {row.kind === "milestone" ? (
        <span className="ml-2 text-xs text-muted">{t("Hito")}</span>
      ) : null}
    </span>
  );
}

/** What else changed besides the dates, in words. */
const besides = (row: ComparedRow) =>
  [longer(row.variance.days), effort(row.variance.minutes)].filter(Boolean).join(" · ");

/** A table where there is room; one card for each below. */
function Changed({ rows }: { rows: ComparedRow[] }) {
  return (
    <>
      <table className="hidden w-full text-left text-sm @2xl:table">
        <caption className="sr-only">{t("Paquetes cambiados")}</caption>
        <thead className="text-xs text-muted">
          <tr className="border-b border-line">
            <th scope="col" className="py-2 pr-3 font-normal">
              {t("Paquete")}
            </th>
            <th scope="col" className="py-2 pr-3 font-normal">
              {t("Entonces")}
            </th>
            <th scope="col" className="py-2 pr-3 font-normal">
              {t("Ahora")}
            </th>
            <th scope="col" className="py-2 font-normal">
              {t("Variación")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.id} className="align-top">
              <th scope="row" className="py-2 pr-3 font-normal">
                <Name row={row} />
              </th>
              <td className="py-2 pr-3 text-muted">{span(row.then)}</td>
              <td className="py-2 pr-3">{span(row.now)}</td>
              <td className="py-2">
                <Variance row={row} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="grid gap-2 @2xl:hidden">
        {rows.map((row) => (
          <li key={row.id} className="grid gap-1 rounded-xl border border-line p-3 text-sm">
            <Name row={row} />
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <dt className="text-muted">{t("Entonces")}</dt>
              <dd>{span(row.then)}</dd>
              <dt className="text-muted">{t("Ahora")}</dt>
              <dd>{span(row.now)}</dd>
              <dt className="text-muted">{t("Variación")}</dt>
              <dd>
                <Variance row={row} />
              </dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function Variance({ row }: { row: ComparedRow }) {
  const { start, finish } = row.variance;
  const more = besides(row);
  return (
    <span className="grid">
      {start === finish ? (
        <span>{lateness(finish)}</span>
      ) : (
        <>
          <span>{t("Empieza: {0}", { 0: lateness(start) })}</span>
          <span>{t("Termina: {0}", { 0: lateness(finish) })}</span>
        </>
      )}
      {more ? <span className="text-xs text-muted">{more}</span> : null}
    </span>
  );
}
