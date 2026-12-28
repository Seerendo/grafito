import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { t } from "@/app/i18n";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { useOrigin } from "@/app/projects/origin";
import { useContextMenu } from "@/components/ui/use-context-menu";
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
  const screen = useRef<HTMLDivElement>(null);
  const origin = useOrigin(screen, place);
  const openWork = (work: string) => {
    // From one package to another, the way back is still that of the first.
    origin.leave(place?.work ? null : (place ?? { kind: "projects" }), work, place?.work);
    setPlace({ kind: "projects", work });
  };
  const around = (graph: string) => setPlace({ kind: "projects", graph });
  if (place?.work)
    return (
      <WindowScreen ref={screen}>
        <PackagePage
          key={place.work}
          workRef={place.work}
          refreshed={seen}
          onOpen={openWork}
          onProject={open}
          onAround={around}
          {...origin.back(place.work, (to) => setPlace(to))}
        />
      </WindowScreen>
    );
  if (place?.project)
    return (
      <WindowScreen ref={screen}>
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
          onCalendar={reach?.configure ? () => go("configuracion:calendario") : null}
        />
      </WindowScreen>
    );
  if (place?.graph)
    return (
      <WindowScreen ref={screen}>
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
  // A part of the configuration comes after its name: «configuracion:calendario».
  const [asked = "", part] = (place?.tab ?? "").split(":");
  const tab = tabs.some((one) => one.id === asked) ? asked : "proyectos";
  return (
    <WindowScreen ref={screen}>
      <Tabs label={t("Proyectos")} tabs={tabs} chosen={tab} onChoose={go} />
      <div key={`${tab}-${seen}`} className="min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : !reach ? (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        ) : tab === "tareas" ? (
          <MyWork onOpen={openWork} onProjects={() => go()} />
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
          <ConfigBoard part={part} onPart={(next) => go(`configuracion:${next}`)} />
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
  more = [],
  chosen,
  onChoose,
}: {
  label: string;
  tabs: { id: string; label: string }[];
  /** Those of now and then, in a menu; the one that is open is seen outside it. */
  more?: { id: string; label: string }[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const menu = useContextMenu();
  const bar = useRef<HTMLDivElement>(null);
  // Narrow, the bar slides: the one that is open is in sight.
  useEffect(() => {
    const nav = bar.current;
    const open = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && open)
      nav.scrollLeft = open.offsetLeft - nav.offsetLeft - (nav.clientWidth - open.offsetWidth) / 2;
  }, [chosen]);
  const extra = more.find((one) => one.id === chosen);
  return (
    <nav
      aria-label={label}
      data-ui="project-tabs"
      className="flex shrink-0 border-b border-line bg-surface px-3"
    >
      <div ref={bar} data-ui="tabs-slide" className="flex min-w-0 gap-1 overflow-x-auto">
        {[...tabs, ...(extra ? [extra] : [])].map((tab) => (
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
      </div>
      {more.length ? (
        <button
          type="button"
          aria-haspopup="menu"
          onClick={(event) => {
            const at = event.currentTarget.getBoundingClientRect();
            menu.openAt(
              at.left,
              at.bottom,
              more.map((one) => ({ label: one.label, onClick: () => onChoose(one.id) })),
            );
          }}
          className="flex h-11 shrink-0 items-center gap-1 border-b-2 border-transparent px-3 text-sm text-muted hover:text-fg"
        >
          {t("Más")}
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
      ) : null}
      {menu.element}
    </nav>
  );
}
