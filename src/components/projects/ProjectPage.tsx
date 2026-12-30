import { usePluginEnabled } from "@/app/plugins";
import { Archive, ArrowLeft, Link2, MessagesSquare, Plus, Waypoints } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useCallsAvailable } from "@/app/calls/available";
import { t } from "@/app/i18n";
import { KINDS, METHOD_NAME, PLAIN, showDay, showTime } from "@/app/projects/look";
import { leavePaper } from "@/app/projects/paper";
import { usePanel } from "@/app/projects/panel";
import { toast } from "@/app/toast";
import { openChat } from "@/app/chat/open";
import { projectChat } from "@/server/links.functions";
import { copyText } from "@/lib/clipboard";
import { LEVEL_LABEL } from "@/domain/classification";
import { projectChanges, projectState } from "@/server/projects.functions";
import type { ProjectChange, ReadProject } from "@/server/projects/projects";
import { ProjectPlans } from "@/components/calls/Plans";
import { NewProject } from "./NewProject";
import { ProjectMenu } from "./ProjectMenu";
import { ProjectMembers } from "./ProjectMembers";
import { ProjectProgress } from "./ProjectProgress";
import { LoadBoard } from "./load/LoadBoard";
import { GanttTab } from "./plan/GanttTab";
import { PlanTab } from "./plan/PlanTab";
import { ProjectSettings } from "./ProjectSettings";
import { DeskTab } from "./desk/DeskTab";
import { ImportTab } from "./imports/ImportTab";
import { FindingsTab } from "./findings/FindingsTab";
import { ReportsTab } from "./reports/ReportsTab";
import { RulesTab } from "./rules/RulesTab";
import { Tabs } from "./ProjectsScreen";
import { SprintsTab } from "./sprints/SprintsTab";
import { VersionsTab } from "./versions/VersionsTab";
import { Dot } from "./parts";
import { FirstSteps } from "./FirstSteps";
import { Counts } from "./views/Counts";
import { NextSteps } from "./NextSteps";
import { NewPackage } from "./work/NewPackage";
import { WorkList } from "./work/WorkList";
import { WorkTab } from "./work/WorkTab";

const PANEL_KEY = "grafito.projects.menu.panel";
/** Those with lists of their own, that take the place of the menu while they are seen. */
const LISTED = new Set(["trabajo", "tableros"]);

const MarkdownView = lazy(() =>
  import("@/components/vault/MarkdownView").then((part) => ({ default: part.MarkdownView })),
);

/** One project: what it is, who is in it, what happened, and its settings for who runs it. */
export function ProjectPage({
  projectRef,
  refreshed,
  tab,
  onTab,
  onOpen,
  onWork,
  onAround,
  onBack,
  onCalendar,
}: {
  projectRef: string;
  refreshed: number;
  tab: string;
  onTab: (tab: string) => void;
  onOpen: (id: string) => void;
  onWork: (ref: string) => void;
  onAround: (center: string) => void;
  onBack: () => void;
  /** The working days of all, for who configures the projects. */
  onCalendar: (() => void) | null;
}) {
  const [found, setFound] = useState<{ project: ReadProject; me: string } | null>(null);
  const [error, setError] = useState("");
  const calls = useCallsAvailable();
  const desk = usePluginEnabled("mesa");
  const [panel, turn] = usePanel(PANEL_KEY);
  /** The menu was asked for from the lists of the work. */
  const [menu, setMenu] = useState(false);
  const load = useCallback(async () => {
    const answer = await projectState({ data: { ref: projectRef } }).catch(() => null);
    if (answer?.ok) setFound({ project: answer.project, me: answer.me });
    // What is no longer theirs is not left on the screen.
    else if (answer?.code === "missing" || answer?.code === "forbidden") setFound(null);
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, [projectRef]);
  useEffect(() => void load(), [load, refreshed]);
  const [chat, setChat] = useState<{ id: string; name: string } | null>(null);
  const id = found?.project.id;
  useEffect(() => {
    if (!id) return;
    let live = true;
    void projectChat({ data: { projectId: id } })
      .catch(() => null)
      .then((answer) => live && setChat(answer?.ok ? answer.chat : null));
    return () => {
      live = false;
    };
    // Read again with the project: it may have been linked in its settings.
  }, [id, found]);

  if (!found)
    return (
      <div className="grid flex-1 place-content-center justify-items-center gap-4 p-6 text-center">
        <p role={error ? "alert" : "status"} className="text-sm text-muted">
          {error ? t(error) : t("Cargando…")}
        </p>
        {error ? (
          <button type="button" onClick={onBack} className={PLAIN}>
            <ArrowLeft className="size-4" />
            {t("Volver a proyectos")}
          </button>
        ) : null}
      </div>
    );
  const { project, me } = found;
  const manages = project.level === 3;
  const tabs = [
    { id: "resumen", label: t("Resumen") },
    { id: "trabajo", label: t("Trabajo") },
    { id: "tableros", label: t("Tableros") },
    { id: "plan", label: t("Planificación") },
    { id: "gantt", label: t("Gantt") },
    { id: "sprints", label: t("Sprints") },
    { id: "versiones", label: t("Versiones") },
    { id: "tracker", label: t("Tracker") },
    { id: "informes", label: t("Informes") },
  ];
  // What is not of every day waits under «Más».
  const more = [
    ...(manages ? [{ id: "carga", label: t("Carga") }] : []),
    ...(desk && (manages || project.desk) ? [{ id: "soporte", label: t("Soporte") }] : []),
    ...(calls ? [{ id: "videollamadas", label: t("Videollamadas") }] : []),
    { id: "participantes", label: t("Participantes") },
    { id: "historial", label: t("Historial") },
    ...(manages ? [{ id: "reglas", label: t("Reglas") }] : []),
    ...(manages ? [{ id: "hallazgos", label: t("Hallazgos") }] : []),
    ...(manages ? [{ id: "importar", label: t("Importar") }] : []),
    ...(manages ? [{ id: "ajustes", label: t("Ajustes") }] : []),
  ];
  // «vistas» was a tab of its own: its links still open the work.
  // A part comes after the name: «ajustes:calendario».
  const [name = "", part] = tab.split(":");
  const asked = name === "vistas" ? "trabajo" : name;
  const chosen = [...tabs, ...more].some((one) => one.id === asked) ? asked : "resumen";
  const lists = LISTED.has(chosen) && panel && !menu;
  const side = lists ? { onBack: () => setMenu(true), onTurn: turn } : null;
  const doors = { all: onCalendar, own: manages ? () => onTab("ajustes:calendario") : null };
  const share = () => {
    const link = `${window.location.origin}/projects?project=${project.code}`;
    void copyText(link).then((done) => toast(done ? t("Enlace copiado") : link));
  };
  return (
    <>
      <header className="flex shrink-0 items-start gap-2 bg-surface px-3 pt-3">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("Volver a proyectos")}
          title={t("Volver a proyectos")}
          className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 data-ui="project-name" className="text-lg font-semibold [overflow-wrap:anywhere]">
            {project.name}
          </h1>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span className="font-mono text-xs">{project.code}</span>
            {project.template ? <span>{t("Plantilla")}</span> : <Dot tag={project.state} />}
            {project.parent ? (
              <button
                type="button"
                onClick={() => onOpen(project.parent!.id)}
                className="underline-offset-4 hover:text-fg hover:underline"
              >
                {t("En {0}", { 0: project.parent.name })}
              </button>
            ) : null}
          </p>
        </div>
        {chat ? (
          <button
            type="button"
            onClick={() => openChat(chat.id)}
            aria-label={t("Abrir el chat {0}", { 0: chat.name })}
            title={t("Abrir el chat {0}", { 0: chat.name })}
            className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <MessagesSquare className="size-4" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onAround(`project:${project.id}`)}
          aria-label={t("Ver sus relaciones")}
          title={t("Ver sus relaciones")}
          className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Waypoints className="size-4" />
        </button>
        <button
          type="button"
          onClick={share}
          aria-label={t("Copiar enlace")}
          title={t("Copiar enlace")}
          className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Link2 className="size-4" />
        </button>
      </header>
      {project.archived ? (
        <p
          role="status"
          className="flex shrink-0 items-center gap-2 bg-surface px-4 pt-2 text-sm text-muted"
        >
          <Archive aria-hidden="true" className="size-4 shrink-0" />
          {t("Está archivado: se puede ver, pero no cambiar.")}
        </p>
      ) : null}
      <div className="hidden h-3 shrink-0 bg-surface @5xl:block" />
      <div className="@5xl:hidden">
        <Tabs label={project.name} tabs={tabs} more={more} chosen={chosen} onChoose={onTab} />
      </div>
      <div className="flex min-h-0 flex-1 border-line @5xl:border-t">
        {lists ? null : (
          <ProjectMenu
            label={t("Menú de {0}", { 0: project.name })}
            places={[...tabs, ...more]}
            chosen={chosen}
            open={panel}
            onTurn={turn}
            onChoose={(id) => {
              setMenu(false);
              onTab(id);
            }}
          />
        )}
        <div className="@container relative min-h-0 min-w-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
          {error ? (
            <p role="alert" className="mb-4 text-sm text-danger">
              {t(error)}
            </p>
          ) : null}
          {chosen === "trabajo" ? (
            <WorkTab
              project={project}
              me={me}
              side={side}
              onReport={() => onTab("informes")}
              onOpen={onWork}
            />
          ) : chosen === "tableros" ? (
            <WorkTab
              key="board"
              board
              project={project}
              me={me}
              side={side}
              onReport={() => onTab("informes")}
              onOpen={onWork}
            />
          ) : chosen === "plan" ? (
            <PlanTab projectId={project.id} doors={doors} onOpen={onWork} />
          ) : chosen === "gantt" ? (
            <GanttTab
              project={project}
              doors={doors}
              onDesign={() => {
                leavePaper(project.id, "gantt");
                onTab("informes:pdf");
              }}
              onOpen={onWork}
            />
          ) : chosen === "sprints" ? (
            <SprintsTab project={project} onOpen={onWork} />
          ) : chosen === "informes" ? (
            <ReportsTab
              project={project}
              paper={part === "pdf"}
              onPaper={(paper) => onTab(paper ? "informes:pdf" : "informes")}
              onOpen={onWork}
            />
          ) : chosen === "versiones" ? (
            <VersionsTab project={project} onOpen={onWork} />
          ) : chosen === "tracker" ? (
            <WorkList
              project={project}
              me={me}
              tracker
              onAll={() => onTab("trabajo")}
              onOpen={onWork}
            />
          ) : chosen === "carga" ? (
            <LoadBoard scope={{ kind: "project", projectId: project.id }} onOpen={onWork} />
          ) : chosen === "reglas" ? (
            <RulesTab project={project} onOpen={onWork} />
          ) : chosen === "soporte" ? (
            <DeskTab project={project} onOpen={onWork} />
          ) : chosen === "importar" ? (
            <ImportTab project={project} onOpen={onWork} />
          ) : chosen === "hallazgos" ? (
            <FindingsTab project={project} onOpen={onWork} />
          ) : chosen === "videollamadas" ? (
            <ProjectPlans project={project} may={project.level >= 2 && !project.archived} />
          ) : chosen === "participantes" ? (
            <ProjectMembers project={project} me={me} onChange={load} onLeft={onBack} />
          ) : chosen === "historial" ? (
            <History key={project.version} id={project.id} />
          ) : chosen === "ajustes" ? (
            <ProjectSettings part={part} project={project} onChange={load} onGone={onBack} />
          ) : (
            <Summary project={project} me={me} onOpen={onOpen} onWork={onWork} onTab={onTab} />
          )}
        </div>
      </div>
    </>
  );
}

function Summary({
  project,
  me,
  onOpen,
  onWork,
  onTab,
}: {
  project: ReadProject;
  me: string;
  onOpen: (id: string) => void;
  onWork: (ref: string) => void;
  onTab: (tab: string) => void;
}) {
  const [making, setMaking] = useState(false);
  const [adding, setAdding] = useState(false);
  const facts: [string, React.ReactNode][] = [
    [t("Qué es"), t(KINDS[project.kind])],
    [t("Organización"), project.orgName],
    [t("Lo dirige"), project.leadName || "—"],
    [t("Prioridad"), project.priority ? <Dot tag={project.priority} /> : "—"],
    [t("Empieza"), showDay(project.startDate) || "—"],
    [t("Termina"), showDay(project.endDate) || "—"],
    [t("Clasificación"), t(LEVEL_LABEL[project.classification])],
    [
      t("Quién lo ve"),
      project.visibility === "org" ? t("Toda la organización") : t("Solo quien participa"),
    ],
  ];
  const texts = [
    { title: t("Descripción"), text: project.description },
    { title: t("Objetivos"), text: project.goals },
    { title: t("Alcance"), text: project.scope },
  ].filter((part) => part.text);
  const holds = project.level === 3 && !project.template && !project.archived;
  return (
    <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_20rem] @7xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="grid min-w-0 gap-6">
        <ProjectProgress projectId={project.id} />
        <Counts
          projectId={project.id}
          onOpen={() => onTab("trabajo")}
          empty={<FirstSteps project={project} onCreate={() => setAdding(true)} onTab={onTab} />}
          create={
            project.level >= 2 && !project.archived ? (
              <button
                type="button"
                onClick={() => setAdding(true)}
                title={t("Crear una tarea, una incidencia u otro trabajo")}
                className={PLAIN}
              >
                <Plus className="size-4" />
                {t("Nuevo paquete")}
              </button>
            ) : null
          }
        />
        {project.begun?.any ? <NextSteps project={project} onTab={onTab} /> : null}
        {adding ? (
          <NewPackage
            projectId={project.id}
            me={me}
            onClose={() => setAdding(false)}
            onMade={onWork}
          />
        ) : null}
        {texts.length ? (
          texts.map((part) => (
            <section key={part.title} className="max-w-[90ch]">
              <h2 className="mb-2 text-base font-semibold">{part.title}</h2>
              <Suspense fallback={<p className="text-sm whitespace-pre-wrap">{part.text}</p>}>
                <MarkdownView
                  source={part.text}
                  title={part.title}
                  onWiki={() => undefined}
                  onTag={() => undefined}
                  noteExists={() => false}
                  externalImages={false}
                />
              </Suspense>
            </section>
          ))
        ) : (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line p-4 text-sm text-muted">
            <p className="min-w-0 flex-1 basis-60">
              {project.level === 3 && !project.archived
                ? t("Falta contar para qué es, qué se busca y hasta dónde llega.")
                : t("Todavía no tiene descripción.")}
            </p>
            {project.level === 3 && !project.archived ? (
              <button type="button" onClick={() => onTab("ajustes:datos")} className={PLAIN}>
                {t("Escribirlo en Ajustes")}
              </button>
            ) : null}
          </div>
        )}
        {project.children.length || holds ? (
          <section>
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{t("Proyectos dentro")}</h2>
              {holds ? (
                <button type="button" onClick={() => setMaking(true)} className={PLAIN}>
                  <Plus className="size-4" />
                  {t("Añadir")}
                </button>
              ) : null}
            </div>
            {project.children.length ? (
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                {project.children.map((child) => (
                  <li key={child.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(child.id)}
                      className="flex min-h-12 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-left text-sm hover:bg-elevated"
                    >
                      <span className="font-mono text-xs text-muted">{child.code}</span>
                      <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{child.name}</span>
                      <Dot tag={child.state} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("Ninguno.")}</p>
            )}
          </section>
        ) : null}
      </div>
      <aside className="grid gap-4 rounded-xl border border-line bg-surface p-4">
        <dl className="grid gap-3 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4">
              <dt className="shrink-0 text-muted">{label}</dt>
              <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        {project.labels.length ? (
          <ul aria-label={t("Etiquetas")} className="flex flex-wrap gap-1.5">
            {project.labels.map((label) => (
              <li key={label} className="rounded-full bg-elevated px-3 py-1 text-xs">
                {label}
              </li>
            ))}
          </ul>
        ) : null}
      </aside>
      {making ? (
        <NewProject
          template={false}
          parent={project}
          onClose={() => setMaking(false)}
          onMade={onOpen}
        />
      ) : null}
    </div>
  );
}

const SAYS: Record<string, string> = {
  created: "{0} creó el proyecto",
  updated: "{0} cambió el proyecto",
  archived: "{0} archivó el proyecto",
  restored: "{0} recuperó el proyecto",
  "member-added": "{0} añadió a {1} como {2}",
  "member-changed": "{0} cambió el papel de {1} a {2}",
  "member-removed": "{0} sacó a {1} del proyecto",
  "flow-moved": "{0} pasó los paquetes de tipo {1} a la versión {2} de su flujo",
  "version-saved": "{0} guardó la versión {1}",
  "view-saved": "{0} guardó la vista {1}",
  "view-removed": "{0} quitó la vista {1}",
  "version-removed": "{0} quitó la versión {1}",
  "sprint-saved": "{0} guardó el sprint {1}",
  "sprint-started": "{0} empezó el sprint {1}",
  "sprint-ended": "{0} terminó el sprint {1}",
  "sprint-removed": "{0} quitó el sprint {1}",
  "sprint-retro": "{0} escribió la retrospectiva de {1}",
  "rule-saved": "{0} guardó la regla {1}",
  "rule-on": "{0} encendió la regla {1}",
  "rule-off": "{0} apagó la regla {1}",
  "rule-paused": "{0} paró la regla {1}",
  "rule-removed": "{0} eliminó la regla {1}",
  "repo-linked": "{0} enlazó el repositorio {1}",
  "repo-changed": "{0} cambió el repositorio {1}",
  "repo-unlinked": "{0} quitó el repositorio {1}",
  "chat-linked": "{0} enlazó un chat",
  "chat-unlinked": "{0} quitó el chat enlazado",
  "proposal-applied": "{0} aplicó la propuesta {1}",
  "source-saved": "{0} guardó el analizador {1}",
  "source-removed": "{0} quitó el analizador {1}",
  "queue-saved": "{0} guardó la cola {1}",
  "import-started": "{0} empezó a traer «{1}»",
  "import-undone": "{0} deshizo lo que trajo de «{1}»",
  "queue-sla": "{0} cambió los plazos de la cola {1}",
  "queue-on": "{0} encendió la cola {1}",
  "queue-off": "{0} apagó la cola {1}",
  "requester-erased": "{0} borró los datos de un solicitante",
  "baseline-made": "{0} guardó la línea base {1}",
  "baseline-removed": "{0} eliminó la línea base {1}",
  "shown-to-hub": "{0} mostró el proyecto al Hub",
  "hidden-from-hub": "{0} dejó de mostrar el proyecto al Hub",
};

/** What fills the sentence of each kind: by the field of the change, or the subject and role. */
function varsOf(entry: ProjectChange): Record<string, string> {
  const of = (field: string) => {
    const change = entry.changes.find((one) => one.field === field);
    return shown(field, change?.to ?? change?.from);
  };
  if (entry.kind.startsWith("member-")) {
    const [subject, role] = entry.changes;
    return { 1: shown("", subject?.to), 2: shown("", role?.to) };
  }
  if (entry.kind === "flow-moved") return { 1: of("typeId"), 2: of("flow") };
  if (/^(version|baseline|view|sprint|rule|repo|source|queue)-/.test(entry.kind))
    return { 1: of("name") };
  return {};
}

const FIELDS: Record<string, string> = {
  name: "Nombre",
  code: "Código",
  kind: "Qué es",
  orgId: "Organización",
  parentId: "Dentro de",
  description: "Descripción",
  goals: "Objetivos",
  scope: "Alcance",
  stateId: "Estado",
  priorityId: "Prioridad",
  leadId: "Lo dirige",
  visibility: "Quién lo ve",
  classification: "Clasificación",
  startDate: "Empieza",
  endDate: "Termina",
  labels: "Etiquetas",
  progressMethod: "Cómo se mide el avance",
  approvesTime: "Aprobar las horas apuntadas",
  progressManual: "Avance escrito a mano",
};

/** Long texts say that they changed; the rest, from what to what. */
const LONG = new Set(["description", "goals", "scope"]);

function shown(field: string, value: ProjectChange["changes"][number]["to"]): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? t("Sí") : t("No");
  if (typeof value === "number") return String(value);
  if (field === "progressMethod") return t(METHOD_NAME[value as keyof typeof METHOD_NAME] ?? value);
  if (Array.isArray(value)) return value.join(", ") || "—";
  if (field === "kind") return t(KINDS[value as keyof typeof KINDS] ?? value);
  if (field === "classification") return t(LEVEL_LABEL[value as keyof typeof LEVEL_LABEL] ?? value);
  if (field === "visibility")
    return value === "org" ? t("Toda la organización") : t("Solo quien participa");
  if (field === "startDate" || field === "endDate") return showDay(value);
  return ["stateId", "priorityId", "typeId"].includes(field) ? t(value) : value;
}

function History({ id }: { id: string }) {
  const [changes, setChanges] = useState<ProjectChange[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(
    async (before?: number) => {
      const answer = await projectChanges({ data: { id, before } }).catch(() => null);
      setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
      if (!answer?.ok) return;
      setChanges((old) => (before && old ? [...old, ...answer.changes] : answer.changes));
      setMore(answer.more);
    },
    [id],
  );
  useEffect(() => void load(), [load]);
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t(error)}
      </p>
    );
  if (!changes) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  return (
    <div className="grid grid-cols-1 gap-4">
      <ol data-ui="project-history" className="grid gap-4">
        {changes.map((entry) => (
          <li key={entry.id} className="border-l-2 border-line pl-4 text-sm">
            <p>
              {t(SAYS[entry.kind] ?? "{0} hizo un cambio", {
                0: entry.actorName || t("Alguien"),
                ...varsOf(entry),
              })}
            </p>
            <time className="text-xs text-muted">{showTime(entry.at)}</time>
            {entry.kind === "updated" ? (
              <ul className="mt-1 grid gap-0.5 text-muted">
                {entry.changes.map((change) => (
                  <li key={change.field} className="[overflow-wrap:anywhere]">
                    {t(FIELDS[change.field] ?? change.field)}
                    {LONG.has(change.field)
                      ? null
                      : `: ${shown(change.field, change.from)} → ${shown(change.field, change.to)}`}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {more ? (
        <button type="button" onClick={() => void load(changes.at(-1)?.id)} className={PLAIN}>
          {t("Ver anteriores")}
        </button>
      ) : null}
    </div>
  );
}
