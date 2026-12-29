import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { t } from "@/app/i18n";
import { useWindowRefresh, useWindowView } from "@/app/window-context";
import { DetailContext, type Detail } from "@/app/projects/detail";
import { openProjectSettings } from "@/app/projects/settings";
import { useOrigin } from "@/app/projects/origin";
import { MenuButton } from "@/components/ui/MenuButton";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { projectsList } from "@/server/projects.functions";
import { AroundBoard } from "./around/AroundBoard";
import { LoadBoard } from "./load/LoadBoard";
import { MyTime } from "./load/MyTime";
import { NoProjects } from "./NoProjects";
import { NoticesTab } from "./NoticesTab";
import { ProjectList } from "./ProjectList";
import { ProjectPage } from "./ProjectPage";
import { ReportBoard } from "./reports/ReportBoard";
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
  /** They are in no project: there is nothing to show of any. */
  none: boolean;
};

/** What only says something of the projects there are. */
const OF_PROJECTS = new Set(["tareas", "vistas", "informes", "tiempo", "relaciones", "carga"]);
/** From this width there is room for the detail of a package beside its list. */
const BESIDE = 860;
const PEOPLE = { kind: "people", query: "" } as const;

/** The window of the projects: their list, one of them, and what is common to all. */
export function ProjectsScreen() {
  const [place, setPlace] = useWindowView("projects");
  const [reach, setReach] = useState<Reach | null>(null);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState(0);
  const load = useCallback(async () => {
    const answer = await projectsList({ data: {} }).catch(() => null);
    if (answer?.ok) {
      const none = !answer.projects.length;
      setReach({ ...answer.may, teams: answer.teams, me: answer.me, none });
    }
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
  const around = (graph: string) => setPlace({ kind: "projects", graph });
  const screen = useRef<HTMLDivElement>(null);
  const origin = useOrigin(screen, place);
  const openWork = (work: string) => {
    // From one package to another, the way back is still that of the first.
    origin.leave(place?.work ? null : (place ?? { kind: "projects" }), work, place?.work);
    setPlace({ kind: "projects", work });
  };
  // The detail is of what was being looked at: it goes away with it.
  const here = `${place?.project ?? ""} ${place?.tab ?? ""}`;
  const [beside, setBeside] = useState<{ ref: string; at: string } | null>(null);
  const detail: Detail = {
    ref: beside?.at === here ? beside.ref : null,
    show: (ref) => {
      if (ref && (screen.current?.clientWidth ?? 0) < BESIDE) openWork(ref);
      else setBeside(ref ? { ref, at: here } : null);
    },
    page: (ref, { onOpen, onClose, onWhole }) => (
      <PackagePage
        key={ref}
        workRef={ref}
        refreshed={seen}
        onOpen={onOpen}
        onProject={open}
        onAround={around}
        panel={{ onClose, onWhole }}
      />
    ),
  };
  /** What lists packages, with the detail of one at its side. */
  const withDetail = (page: ReactNode) => (
    <DetailContext.Provider value={detail}>
      <WindowScreen ref={screen}>
        <div className="flex min-h-0 flex-1">
          <div className="@container relative flex min-w-0 flex-1 flex-col">{page}</div>
          {detail.ref ? (
            <aside
              data-ui="work-detail"
              aria-label={t("Detalle de {0}", { 0: detail.ref })}
              onKeyDown={(event) => {
                // Not that of a dialog opened from it, which is drawn elsewhere.
                if (!event.currentTarget.contains(event.target as Node)) return;
                if (event.key === "Escape" && !event.defaultPrevented) setBeside(null);
              }}
              className="@container relative flex w-[clamp(22rem,36%,32rem)] shrink-0 flex-col border-l border-line bg-surface"
            >
              <PackagePage
                key={detail.ref}
                workRef={detail.ref}
                refreshed={seen}
                onOpen={(ref) => setBeside({ ref, at: here })}
                onProject={open}
                onAround={around}
                panel={{
                  onClose: () => setBeside(null),
                  onWhole: () => openWork(detail.ref!),
                }}
              />
            </aside>
          ) : null}
        </div>
      </WindowScreen>
    </DetailContext.Provider>
  );
  // The settings were a tab here: its links open them where they are now.
  const settings = reach?.configure && /^configuracion(:|$)/.test(place?.tab ?? "");
  useEffect(() => {
    if (!settings) return;
    openProjectSettings(place?.tab?.split(":")[1] ?? "");
    go();
    // Once for each link: `go` is another on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  if (place?.work)
    return (
      <WindowScreen ref={screen}>
        <PackagePage
          key={`${place.work} ${place.tab ?? ""}`}
          workRef={place.work}
          first={place.tab === "actividad" ? "talk" : undefined}
          refreshed={seen}
          onOpen={openWork}
          onProject={open}
          onAround={around}
          {...origin.back(place.work, (to) => setPlace(to))}
        />
      </WindowScreen>
    );
  if (place?.project)
    return withDetail(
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
        onCalendar={reach?.configure ? () => openProjectSettings("calendario") : null}
      />,
    );
  if (place?.graph)
    return (
      <WindowScreen ref={screen}>
        <div className="relative min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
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
    { id: "informes", label: t("Informes") },
    { id: "tiempo", label: t("Mi tiempo") },
    { id: "relaciones", label: t("Relaciones") },
    { id: "avisos", label: t("Avisos") },
    ...(reach?.load ? [{ id: "carga", label: t("Carga") }] : []),
    { id: "plantillas", label: t("Plantillas") },
    ...(reach?.teams ? [{ id: "equipos", label: t("Equipos") }] : []),
  ];
  const asked = place?.tab ?? "";
  const tab = tabs.some((one) => one.id === asked) ? asked : "proyectos";
  return withDetail(
    <>
      <Tabs label={t("Proyectos")} tabs={tabs} chosen={tab} onChoose={go} />
      <div key={`${tab}-${seen}`} className="relative min-h-0 flex-1 overflow-y-auto p-4 @3xl:p-6">
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : !reach ? (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        ) : reach.none && OF_PROJECTS.has(tab) ? (
          <NoProjects create={reach.create} onProjects={() => go()} />
        ) : tab === "tareas" ? (
          <MyWork onOpen={openWork} onProjects={() => go()} />
        ) : tab === "vistas" ? (
          <WorkViews
            place="all"
            projectId={null}
            title={t("Todo el trabajo")}
            onReport={() => go("informes")}
            onOpen={openWork}
          />
        ) : tab === "informes" ? (
          <ReportBoard
            place="all"
            projectId={null}
            title={t("Todo el trabajo")}
            onOpen={openWork}
          />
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
        ) : (
          <ProjectList reach={reach} templates={tab === "plantillas"} onOpen={open} />
        )}
      </div>
    </>,
  );
}

const TAB = "h-11 border-b-2 px-3 text-sm whitespace-nowrap";
const MORE = "flex shrink-0 items-center gap-1";
/** Between one and the next. */
const TAB_GAP = 4;

/** The tabs there is room for, in their order; the open one is always there, at the end if it has to. */
function fitting<One extends { id: string }>(
  all: One[],
  /** How many are of every day; those after them are seen only when open. */
  usual: number,
  chosen: string,
  room: { bar: number; more: number; of: number[] },
): One[] {
  const wide = (index: number) => (room.of[index] ?? 0) + TAB_GAP;
  const open = all.findIndex((one) => one.id === chosen);
  const wanted = all.map((_, index) => index).filter((index) => index < usual || index === open);
  const total = wanted.reduce((sum, index) => sum + wide(index), 0);
  if (total + (wanted.length < all.length ? room.more : 0) <= room.bar)
    return wanted.map((index) => all[index]!);
  let left = room.bar - room.more - (open < 0 ? 0 : wide(open));
  const kept: number[] = [];
  for (const index of wanted) {
    if (index === open) continue;
    if (wide(index) > left) break;
    left -= wide(index);
    kept.push(index);
  }
  if (open >= 0) kept.push(open);
  return kept.sort((a, b) => a - b).map((index) => all[index]!);
}

/** Places of a screen: links of a bar, not tabs of the browser's kind, so Tab goes through them. */
export function Tabs({
  label,
  tabs,
  more = [],
  chosen,
  ui = "project-tabs",
  onChoose,
}: {
  label: string;
  /** `count` goes after its name, quieter. */
  tabs: { id: string; label: string; count?: number }[];
  /** Those of now and then, in a menu; the one that is open is seen outside it. */
  more?: { id: string; label: string; count?: number }[];
  chosen: string;
  ui?: string;
  onChoose: (id: string) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ bar: number; more: number; of: number[] } | null>(null);
  const all = [...tabs, ...more];
  const names = all.map((one) => `${one.label} ${one.count ?? ""}`).join("\n");
  useLayoutEffect(() => {
    const [nav, row] = [bar.current, ruler.current];
    if (!nav || !row) return;
    const measure = () => {
      // As laid out, not as seen: a window that comes back from the taskbar is drawn smaller meanwhile.
      const [last, ...of] = [...row.children].map(
        (one) => parseFloat(getComputedStyle(one).width) || 0,
      );
      const style = getComputedStyle(nav);
      const inside =
        nav.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const next = { bar: inside, more: last ?? 0, of };
      setRoom((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    measure();
    // The row also changes when the letters come.
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    observer.observe(row);
    return () => observer.disconnect();
  }, [names]);
  const shown = room
    ? fitting(all, tabs.length, chosen, room)
    : [...tabs, ...more.filter((one) => one.id === chosen)];
  const rest = all.filter((one) => !shown.includes(one));
  return (
    <nav
      ref={bar}
      aria-label={label}
      data-ui={ui}
      className="relative flex shrink-0 border-b border-line bg-surface px-3"
    >
      <div className="flex min-w-0 gap-1">
        {shown.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-current={tab.id === chosen ? "page" : undefined}
            onClick={() => onChoose(tab.id)}
            className={`${TAB} ${
              tab.id === chosen
                ? "min-w-0 truncate border-accent font-medium text-fg"
                : "shrink-0 border-transparent text-muted hover:text-fg"
            }`}
          >
            {tab.label}
            <Count of={tab.count} />
          </button>
        ))}
      </div>
      {rest.length ? (
        <MenuButton
          // Two bars may be on the screen, each with its own.
          label={t("Más de {0}", { 0: label })}
          items={() => rest.map((one) => ({ label: one.label, onClick: () => onChoose(one.id) }))}
          className={`${TAB} ${MORE} border-transparent text-muted hover:text-fg`}
        >
          {t("Más")}
          <ChevronDown aria-hidden="true" className="size-4" />
        </MenuButton>
      ) : null}
      {/* What each one takes, to know which ones there is room for. */}
      <div aria-hidden="true" className="invisible absolute inset-0 overflow-hidden">
        <div ref={ruler} className="flex w-max">
          <span className={`${TAB} ${MORE}`}>
            {t("Más")}
            <ChevronDown className="size-4" />
          </span>
          {all.map((one) => (
            <span key={one.id} className={`${TAB} shrink-0 font-medium`}>
              {one.label}
              <Count of={one.count} />
            </span>
          ))}
        </div>
      </div>
    </nav>
  );
}

function Count({ of }: { of?: number }) {
  return of ? <span className="ml-1.5 text-xs text-muted tabular-nums">{of}</span> : null;
}
