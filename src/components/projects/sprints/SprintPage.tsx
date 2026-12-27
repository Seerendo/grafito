import { ArrowLeft, Pencil, Square, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, PLAIN, showDay, showTime } from "@/app/projects/look";
import { doneText, spanOf, SPRINT_STATE, unitOf } from "@/app/projects/sprints";
import { failed, showMinutes, useWorkNews } from "@/app/projects/work";
import { viewOf } from "@/app/projects/views";
import { toast } from "@/app/toast";
import type { WorkOptions } from "@/server/projects/query";
import type { Sprint, SprintRead } from "@/server/projects/sprints";
import { sprintRead, sprintRetro } from "@/server/sprints.functions";
import { WorkBoard } from "../views/WorkBoard";
import { Prose, Section } from "../work/PackageParts";
import { BurnChart } from "./BurnChart";

/** One sprint: how it goes, its board, what came in after it started, and what was learnt. */
export function SprintPage({
  id,
  options,
  may,
  onBack,
  onEdit,
  onEnd,
  onOpen,
}: {
  id: string;
  options: WorkOptions;
  may: { manage: boolean; work: boolean };
  onBack: () => void;
  onEdit: (sprint: Sprint) => void;
  onEnd: (sprint: Sprint) => void;
  onOpen: (ref: string) => void;
}) {
  const [read, setRead] = useState<SprintRead | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const answer = await sprintRead({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setRead(answer);
  }, [id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === read?.projectId,
    () => void load(),
  );
  const back = (
    <button type="button" onClick={onBack} className={PLAIN}>
      <ArrowLeft className="size-4" />
      {t("Todos los sprints")}
    </button>
  );
  if (!read)
    return (
      <div className="grid justify-items-start gap-4">
        {back}
        <p role={error ? "alert" : "status"} className="text-sm text-muted">
          {error ? t(error) : t("Cargando…")}
        </p>
      </div>
    );
  const { sprint, capacity, after, changes } = read;
  const unit = unitOf(sprint.figures);
  const { minutesLeft } = sprint.figures;
  return (
    <div data-ui="sprint" className="grid gap-6">
      <div className="flex flex-wrap items-center gap-2">
        {back}
        <span className="flex-1" />
        {may.manage && sprint.state !== "done" ? (
          <button type="button" onClick={() => onEdit(sprint)} className={PLAIN}>
            <Pencil className="size-4" />
            {t("Editar")}
          </button>
        ) : null}
        {may.manage && sprint.state === "active" ? (
          <button type="button" onClick={() => onEnd(sprint)} className={PLAIN}>
            <Square className="size-4" />
            {t("Terminar")}
          </button>
        ) : null}
      </div>
      <header className="grid gap-1">
        <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{sprint.name}</h2>
        <p className="text-sm text-muted">
          {t(SPRINT_STATE[sprint.state])} · {spanOf(sprint)} ·{" "}
          {t("Hecho: {0}", { 0: doneText(sprint.figures, unit) })}
          {sprint.capacityPoints !== null
            ? ` · ${t("caben {0} puntos", { 0: sprint.capacityPoints })}`
            : ""}
        </p>
        {sprint.goal ? (
          <p className="max-w-prose text-sm [overflow-wrap:anywhere]">{sprint.goal}</p>
        ) : null}
        {capacity ? (
          <p className="text-sm text-muted">
            {t("Quedan {0} de esfuerzo, y quienes trabajan en él tienen {1} hasta que termine.", {
              0: showMinutes(minutesLeft),
              1: showMinutes(capacity.minutes),
            })}{" "}
            {capacity.without
              ? t("{0} sin calendario: sus horas no se cuentan.", { 0: capacity.without })
              : null}{" "}
            {read.unestimated ? t("{0} sin estimar.", { 0: read.unestimated }) : null}
          </p>
        ) : null}
      </header>
      {sprint.state === "planned" ? null : <BurnChart key={sprint.id} read={read} first={unit} />}
      {after.length ? (
        <Section title={t("Terminan después del sprint")}>
          <p className="flex items-start gap-2 text-sm text-muted">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
            {t("Según el plan, estos paquetes no acaban a tiempo. Aquí no se mueve ninguna fecha.")}
          </p>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {after.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpen(item.ref)}
                  className="flex min-h-11 w-full flex-wrap items-center gap-x-3 px-4 py-2 text-left text-sm hover:underline"
                >
                  <span className="font-mono text-xs text-muted">{item.ref}</span>
                  <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{item.title}</span>
                  <span className="text-muted">{showDay(item.endDate)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section title={t("Tablero")}>
        <WorkBoard
          view={viewOf(
            "board",
            {
              projects: [read.projectId],
              where: [{ field: "sprintId", op: "is", value: [id] }],
              sort: [],
            },
            { group: "statusId", columns: ["storyPoints", "assigneeId", "priorityId"] },
          )}
          options={options}
          projectId={read.projectId}
          savedId=""
          limits={false}
          onLayout={() => undefined}
          onOpen={onOpen}
        />
      </Section>
      {sprint.state === "planned" ? null : (
        <Section title={t("Cambios desde que empezó")}>
          {changes.length ? (
            <ul data-ui="sprint-changes" className="grid gap-2 text-sm">
              {changes.map((change) => (
                <li key={`${change.at} ${change.packageId} ${change.into}`}>
                  <button
                    type="button"
                    onClick={() => onOpen(change.ref)}
                    className="min-h-6 text-left [overflow-wrap:anywhere] hover:underline"
                  >
                    {change.into
                      ? t("Entró {0} {1}", { 0: change.ref, 1: change.title })
                      : t("Salió {0} {1}", { 0: change.ref, 1: change.title })}
                  </button>
                  <span className="block text-xs text-muted">
                    {change.by} · {showTime(change.at)}
                  </span>
                </li>
              ))}
              {read.moreChanges ? (
                <li className="text-muted">{t("Hay más, que no se muestran.")}</li>
              ) : null}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t("Nada ha entrado ni salido.")}</p>
          )}
        </Section>
      )}
      {sprint.state === "planned" ? null : <Retro read={read} may={may.work} onSaved={load} />}
      {sprint.state === "done" ? (
        <p className="text-xs text-muted">{t("Sus cifras son las del día en que terminó.")}</p>
      ) : null}
    </div>
  );
}

function Retro({
  read,
  may,
  onSaved,
}: {
  read: SprintRead;
  may: boolean;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ text: string; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !draft) return;
    setBusy(true);
    // On the version it was opened with: what somebody else wrote meanwhile is not lost.
    const answer = await sprintRetro({
      data: { id: read.sprint.id, version: draft.version, text: draft.text },
    }).catch(() => null);
    setBusy(false);
    setError(answer?.ok ? "" : failed(answer).error);
    if (!answer?.ok) return;
    setDraft(null);
    toast(t("Cambios guardados"));
    await onSaved();
  };
  return (
    <Section
      title={t("Retrospectiva")}
      action={
        may && !draft ? (
          <button
            type="button"
            onClick={() => setDraft({ text: read.retro, version: read.sprint.version })}
            className={PLAIN}
          >
            <Pencil className="size-4" />
            {read.retro ? t("Editar") : t("Escribir")}
          </button>
        ) : null
      }
    >
      {draft ? (
        <form data-ui="sprint-retro" onSubmit={(event) => void save(event)} className="grid gap-2">
          <textarea
            autoFocus
            rows={6}
            maxLength={50_000}
            aria-label={t("Retrospectiva")}
            value={draft.text}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            className={AREA}
          />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {t(error)}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setError("");
              }}
              className={PLAIN}
            >
              {t("Cancelar")}
            </button>
            <button type="submit" disabled={busy} className={PLAIN}>
              {busy ? t("Guardando…") : t("Guardar")}
            </button>
          </div>
        </form>
      ) : read.retro ? (
        <div className="text-sm">
          <Prose source={read.retro} title={t("Retrospectiva")} />
        </div>
      ) : (
        <p className="text-sm text-muted">
          {t("Qué fue bien, qué no y qué se cambia. La escribe quien trabaja en el proyecto.")}
        </p>
      )}
    </Section>
  );
}
