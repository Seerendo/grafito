import { Pencil, Play, Plus, Square, Trash2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { doneText, spanOf, SPRINT_STATE, unitOf } from "@/app/projects/sprints";
import { ICON_BUTTON } from "@/app/projects/setup";
import { failed, localDay, tried, useWorkNews } from "@/app/projects/work";
import { viewOf } from "@/app/projects/views";
import { Sure } from "@/components/chat/Sure";
import { addDays, dayNumber } from "@/domain/calendar/time";
import { doneOf, scopeOf } from "@/domain/projects/sprint";
import type { WorkOptions } from "@/server/projects/query";
import type { ReadProject } from "@/server/projects/projects";
import type { Sprint, Sprints } from "@/server/projects/sprints";
import { sprintRemove, sprintsList, sprintStart } from "@/server/sprints.functions";
import { workOptions } from "@/server/work-views.functions";
import { WorkBoard } from "../views/WorkBoard";
import { EndDialog, SprintDialog } from "./Dialogs";
import { SprintPage } from "./SprintPage";

type Dialog = { kind: "edit"; sprint: Sprint | null } | { kind: "end" | "remove"; sprint: Sprint };

/** The day after the last one, for as long as it was; the first, two weeks from today. */
function proposed(sprints: readonly Sprint[]) {
  const today = localDay();
  const last = sprints
    .filter((one) => one.startDate && one.endDate)
    .sort((a, b) => (a.endDate! < b.endDate! ? 1 : -1))[0];
  const after = last && addDays(last.endDate!, 1);
  const startDate = after && after > today ? after : today;
  const length = last ? dayNumber(last.endDate!) - dayNumber(last.startDate!) : 13;
  return {
    name: t("Sprint {0}", { 0: sprints.length + 1 }),
    startDate,
    endDate: addDays(startDate, length),
  };
}

/** The sprints of a project, and its backlog beside them: a package is taken from one to another. */
export function SprintsTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [found, setFound] = useState<Sprints | null>(null);
  const [options, setOptions] = useState<WorkOptions | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [answer, choices] = await Promise.all([
      sprintsList({ data: { projectId: project.id } }).catch(() => null),
      workOptions({ data: { projectId: project.id } }).catch(() => null),
    ]);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setFound(answer);
    if (choices?.ok) setOptions(choices);
  }, [project.id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === project.id,
    () => void load(),
  );
  if (!found || !options)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const { sprints, velocity, backlog, may } = found;
  const live = sprints.filter((one) => one.state !== "done");
  const ended = sprints.filter((one) => one.state === "done");
  const active = live.find((one) => one.state === "active");
  const done = () => {
    setDialog(null);
    void load();
  };
  const dialogs =
    dialog?.kind === "edit" ? (
      <SprintDialog
        projectId={project.id}
        sprint={dialog.sprint}
        next={proposed(sprints)}
        onClose={() => setDialog(null)}
        onSaved={done}
      />
    ) : dialog?.kind === "end" ? (
      <EndDialog
        sprint={dialog.sprint}
        planned={live.filter((one) => one.state === "planned")}
        onClose={() => setDialog(null)}
        onDone={done}
      />
    ) : dialog ? (
      <Sure
        title={t("¿Quitar {0}?", { 0: dialog.sprint.name })}
        text={t("Sus paquetes no se borran: vuelven al backlog.")}
        action={t("Quitar")}
        onClose={() => setDialog(null)}
        onYes={async () => {
          await tried(sprintRemove({ data: { id: dialog.sprint.id } }));
          done();
        }}
      />
    ) : null;
  const shown = sprints.find((one) => one.id === open);
  if (shown)
    return (
      <>
        <SprintPage
          key={shown.id}
          id={shown.id}
          options={options}
          may={may}
          onBack={() => setOpen(null)}
          onEdit={(sprint) => setDialog({ kind: "edit", sprint })}
          onEnd={(sprint) => setDialog({ kind: "end", sprint })}
          onOpen={onOpen}
        />
        {dialogs}
      </>
    );
  return (
    <div data-ui="sprints" className="grid gap-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <p className="mr-auto">
          {velocity
            ? t(
                "Lo que termina el equipo por sprint, de media (sprints contados: {2}): puntos, {0}; paquetes, {1}.",
                {
                  0: velocity.points,
                  1: velocity.packages,
                  2: velocity.sprints,
                },
              )
            : t("Cuando termine algún sprint, aquí se dirá cuánto termina el equipo en cada uno.")}
        </p>
        {may.manage ? (
          <button
            type="button"
            onClick={() => setDialog({ kind: "edit", sprint: null })}
            className={live.length ? PLAIN : PRIMARY}
          >
            <Plus className="size-4" />
            {t("Nuevo sprint")}
          </button>
        ) : null}
      </div>
      {live.length ? (
        <ul className="grid gap-3 @4xl:grid-cols-2">
          {live.map((sprint) => (
            <SprintCard
              key={sprint.id}
              sprint={sprint}
              manages={may.manage}
              starts={!active}
              onOpen={() => setOpen(sprint.id)}
              onEdit={() => setDialog({ kind: "edit", sprint })}
              onEnd={() => setDialog({ kind: "end", sprint })}
              onRemove={() => setDialog({ kind: "remove", sprint })}
              onStart={async () => {
                await tried(sprintStart({ data: { id: sprint.id, version: sprint.version } }));
                void load();
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("No hay ningún sprint en marcha ni por empezar.")}</p>
      )}
      <section aria-labelledby="sprint-share" className="grid gap-2">
        <h2 id="sprint-share" className="text-base font-semibold">
          {t("Repartir el trabajo")}
        </h2>
        <p className="text-sm text-muted">
          {t("En el backlog: {0}, {1} sin puntos.", {
            0: backlog.packages === 1 ? t("1 abierto") : t("{0} abiertos", { 0: backlog.packages }),
            1: backlog.unpointed,
          })}{" "}
          {may.work
            ? t("Lleva cada paquete a su sprint, o cambia el orden dentro de una columna.")
            : null}
        </p>
        <WorkBoard
          view={viewOf(
            "board",
            {
              projects: [project.id],
              where: [{ field: "closed", op: "is", value: false }],
              sort: [],
            },
            { group: "sprintId", columns: ["storyPoints", "assigneeId", "priorityId"] },
          )}
          options={options}
          projectId={project.id}
          savedId=""
          limits={false}
          onLayout={() => undefined}
          onOpen={onOpen}
        />
      </section>
      {ended.length ? (
        <section aria-labelledby="sprint-ended" className="grid gap-2">
          <h2 id="sprint-ended" className="text-base font-semibold">
            {t("Terminados")}
          </h2>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {ended.map((sprint) => (
              <li key={sprint.id}>
                <button
                  type="button"
                  onClick={() => setOpen(sprint.id)}
                  className="flex min-h-12 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-left text-sm hover:bg-elevated"
                >
                  <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{sprint.name}</span>
                  <span className="text-muted">{spanOf(sprint)}</span>
                  <span className="tabular-nums">
                    {doneText(sprint.figures, unitOf(sprint.figures))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {dialogs}
    </div>
  );
}

function SprintCard({
  sprint,
  manages,
  starts,
  onOpen,
  onEdit,
  onEnd,
  onRemove,
  onStart,
}: {
  sprint: Sprint;
  manages: boolean;
  /** Only one is under way at a time. */
  starts: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onEnd: () => void;
  onRemove: () => void;
  onStart: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const unit = unitOf(sprint.figures);
  const scope = scopeOf(sprint.figures, unit);
  const percent = scope ? Math.floor((doneOf(sprint.figures, unit) / scope) * 100) : 0;
  const over = sprint.capacityPoints !== null && sprint.figures.points > sprint.capacityPoints;
  const late = sprint.state === "active" && !!sprint.endDate && sprint.endDate < localDay();
  return (
    <li
      data-sprint={sprint.id}
      className="grid content-start gap-2 rounded-xl border border-line bg-surface p-4 text-sm"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpen}
            className="min-h-6 text-left text-base font-semibold [overflow-wrap:anywhere] hover:underline"
          >
            {sprint.name}
          </button>
          <p className="text-muted">
            {t(SPRINT_STATE[sprint.state])} · {spanOf(sprint)}
          </p>
        </div>
        {manages ? (
          <button
            type="button"
            onClick={onEdit}
            aria-label={t("Editar {0}", { 0: sprint.name })}
            title={t("Editar")}
            className={ICON_BUTTON}
          >
            <Pencil className="size-4" />
          </button>
        ) : null}
        {manages && sprint.state === "planned" ? (
          <button
            type="button"
            onClick={onRemove}
            aria-label={t("Quitar {0}", { 0: sprint.name })}
            title={t("Quitar")}
            className={ICON_BUTTON}
          >
            <Trash2 className="size-4" />
          </button>
        ) : null}
      </div>
      {sprint.goal ? <p className="[overflow-wrap:anywhere]">{sprint.goal}</p> : null}
      {scope ? (
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      <p className="text-muted">
        {scope
          ? t("Hecho: {0}", { 0: doneText(sprint.figures, unit) })
          : t("Todavía no tiene paquetes.")}
        {sprint.capacityPoints !== null
          ? ` · ${t("caben {0} puntos", { 0: sprint.capacityPoints })}`
          : ""}
      </p>
      {over || late ? (
        <p className="flex items-center gap-2 text-danger">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          {late ? t("Ya pasó su último día.") : t("Tiene más puntos de los que caben.")}
        </p>
      ) : null}
      {manages && sprint.state === "active" ? (
        <button type="button" onClick={onEnd} className={`${PLAIN} justify-self-start`}>
          <Square className="size-4" />
          {t("Terminar")}
        </button>
      ) : manages && starts ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onStart().finally(() => setBusy(false));
          }}
          className={`${PLAIN} justify-self-start`}
        >
          <Play className="size-4" />
          {t("Empezar")}
        </button>
      ) : null}
    </li>
  );
}
