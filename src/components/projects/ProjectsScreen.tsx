import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { projectsList } from "@/server/projects.functions";
import { AroundBoard } from "./around/AroundBoard";
import { ConfigBoard } from "./ConfigBoard";
import { LoadBoard } from "./load/LoadBoard";
import { MyTime } from "./load/MyTime";
import { NoticesTab } from "./NoticesTab";
import { ProjectList } from "./ProjectList";
import { ProjectPage } from "./ProjectPage";
import { TeamsBoard } from "./TeamsBoard";
import { MyWork } from "./views/MyWork";
import { WorkViews } from "./views/WorkViews";
import { PackagePage } from "./work/PackagePage";

type Reach = {
  create: boolean;
  configure: boolean;
  all: boolean;
  load: boolean;
  teams: boolean;
  me: string;
};

const PEOPLE = { kind: "people", query: "" } as const;

/** The window of the projects: their list, one of them, and what is common to all. */
export function ProjectsScreen() {
  const [place, setPlace] = useWindowView("projects");
  const [reach, setReach] = useState<Reach | null>(null);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState(0);
  const load = useCallback(async () => {
    const answer = await projectsList({ data: {} }).catch(() => null);
    if (answer?.ok) setReach({ ...answer.may, teams: answer.teams, me: answer.me });
    setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
  }, []);
  useEffect(() => void load(), [load]);
  useWindowRefresh(() => {
    void load();
    setSeen((count) => count + 1);
  });

  const go = (tab?: string) => setPlace({ kind: "projects", ...(tab ? { tab } : {}) });
  const open = (project: string, tab?: string) =>
    setPlace({ kind: "projects", project, ...(tab ? { tab } : {}) });
  const openWork = (work: string) => setPlace({ kind: "projects", work });
  const around = (graph: string) => setPlace({ kind: "projects", graph });
  if (place?.work)
    return (
      <WindowScreen>
        <PackagePage
          key={place.work}
          workRef={place.work}
          refreshed={seen}
          onOpen={openWork}
          onProject={open}
          onAround={around}
        />
      </WindowScreen>
    );
  if (place?.project)
    return (
      <WindowScreen>
        <ProjectPage
          key={place.project}
          projectRef={place.project}
          refreshed={seen}
          tab={place.tab ?? "resumen"}
          onTab={(tab) => open(place.project!, tab)}
          onOpen={open}
          onWork={openWork}
          onAround={around}
          onBack={() => go()}
        />
      </WindowScreen>
    );
  if (place?.graph)
    return (
      <WindowScreen>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
          <AroundBoard
            key={`${place.graph}-${seen}`}
            center={place.graph}
            onCenter={around}
            onOpen={openWork}
            onProject={open}
            onBack={() => {
              const [kind, id] = [place.graph!.split(":")[0], place.graph!.replace(/^\w+:/, "")];
              if (kind === "project") open(id);
              else if (kind === "package") openWork(id);
              else go();
            }}
          />
        </div>
      </WindowScreen>
    );
  const tabs = [
    { id: "proyectos", label: t("Proyectos") },
    { id: "tareas", label: t("Mis tareas") },
    { id: "vistas", label: t("Todo el trabajo") },
    { id: "tiempo", label: t("Mi tiempo") },
    { id: "relaciones", label: t("Relaciones") },
    { id: "avisos", label: t("Avisos") },
    ...(reach?.load ? [{ id: "carga", label: t("Carga") }] : []),
    { id: "plantillas", label: t("Plantillas") },
    ...(reach?.teams ? [{ id: "equipos", label: t("Equipos") }] : []),
    ...(reach?.configure ? [{ id: "configuracion", label: t("Configuración") }] : []),
  ];
  const tab = tabs.some((one) => one.id === place?.tab) ? place!.tab! : "proyectos";
  return (
    <WindowScreen>
      <Tabs label={t("Proyectos")} tabs={tabs} chosen={tab} onChoose={go} />
      <div key={`${tab}-${seen}`} className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : !reach ? (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        ) : tab === "tareas" ? (
          <MyWork onOpen={openWork} />
        ) : tab === "vistas" ? (
          <WorkViews place="all" projectId={null} title={t("Todo el trabajo")} onOpen={openWork} />
        ) : tab === "tiempo" ? (
          <MyTime me={reach.me} onOpen={openWork} />
        ) : tab === "relaciones" ? (
          <AroundBoard
            center={`person:${reach.me}`}
            onCenter={around}
            onOpen={openWork}
            onProject={open}
          />
        ) : tab === "avisos" ? (
          <NoticesTab />
        ) : tab === "carga" ? (
          <LoadBoard scope={PEOPLE} onOpen={openWork} />
        ) : tab === "equipos" ? (
          <TeamsBoard />
        ) : tab === "configuracion" ? (
          <ConfigBoard />
        ) : (
          <ProjectList reach={reach} templates={tab === "plantillas"} onOpen={open} />
        )}
      </div>
    </WindowScreen>
  );
}

/** Places of a screen: links of a bar, not tabs of the browser's kind, so Tab goes through them. */
export function Tabs({
  label,
  tabs,
  chosen,
  onChoose,
}: {
  label: string;
  tabs: { id: string; label: string }[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  return (
    <nav
      aria-label={label}
      data-ui="project-tabs"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-surface px-3"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-current={tab.id === chosen ? "page" : undefined}
          onClick={() => onChoose(tab.id)}
          className={`h-11 shrink-0 border-b-2 px-3 text-sm ${
            tab.id === chosen
              ? "border-accent font-medium text-fg"
              : "border-transparent text-muted hover:text-fg"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}
