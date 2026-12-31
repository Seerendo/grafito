import { ResearchButton } from "./DiscoveryPanel";
import { CalendarClock, Monitor, Search } from "lucide-react";
import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { t } from "@/app/i18n";
import { dateKey } from "@/app/calendar/dates";
import { keepOAuthReturn, launchView, type Launch } from "@/app/desktop-launch";
import { frontGraph, openGraphWindow, useDesktopWindows } from "@/app/desktop-windows";
import { useShareTree, useShareTrees } from "@/app/share-trees";
import { useSharedView } from "@/app/shared-view";
import { useTrashView } from "@/app/trash-view";
import { useVault } from "@/app/vault/store";
import { useWindowInfo } from "@/app/window-context";
import { refreshDesktop, refreshWindow } from "@/app/window-refresh";
import { usePermissions } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { MODULE_SCREENS } from "@/app/module-windows";
import { isModuleWindow } from "@/domain/modules/windows";
import type { DesktopWindow, WindowView } from "@/domain/vault/windows";
import { CalendarNotices } from "@/components/calendar/CalendarNotices";
import { IncomingCalls } from "@/components/calls/IncomingCalls";
import { NewVersion } from "@/components/notices/NewVersion";
import { Stopping } from "@/components/notices/Stopping";
import { ChatButton, ChatNotices } from "@/components/chat/ChatPresence";
import { Bell, FreshNotices } from "@/components/notices/Bell";
import { AccountMenu } from "@/components/chrome/ChromeHeader";
import { Contained } from "@/components/ui/Failure";
import { Toaster } from "@/components/ui/Toaster";
import { useContextMenu } from "@/components/ui/use-context-menu";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import { IconGrid, PersonalDesktop, SharedFolderDesktop, ShareListDesktop } from "./Desktop";
import { backgroundItems, usePlaceLayout, useStartIcons } from "./desktop-icons";
import { useRowMenu } from "./RowMenu";
import { PendingSignatures } from "./SignatureDialog";
import { StartMenu, TabMenu, TaskbarButton } from "./Taskbar";
import { TrashBoard } from "./TrashBoard";
import { WindowFrame } from "./WindowFrame";
import { closeWindow } from "./window-label";

// Each its own download: whoever never opens one never gets it, and one that is off neither.
const AccountScreen = lazy(() =>
  import("@/components/account/AccountScreen").then((module) => ({
    default: module.AccountScreen,
  })),
);
const AdminScreen = lazy(() =>
  import("@/components/admin/AdminScreen").then((module) => ({ default: module.AdminScreen })),
);
const CalendarScreen = lazy(() =>
  import("@/components/calendar/CalendarScreen").then((module) => ({
    default: module.CalendarScreen,
  })),
);
const MailScreen = lazy(() =>
  import("@/components/mail/MailScreen").then((module) => ({ default: module.MailScreen })),
);
const ChatScreen = lazy(() =>
  import("@/components/chat/ChatScreen").then((module) => ({ default: module.ChatScreen })),
);

// With LiveKit's library, only for whoever opens the calls.
const ProjectsScreen = lazy(() =>
  import("@/components/projects/ProjectsScreen").then((module) => ({
    default: module.ProjectsScreen,
  })),
);
const CallsScreen = lazy(() =>
  import("@/components/calls/CallsScreen").then((module) => ({ default: module.CallsScreen })),
);

/** While its code arrives. */
const later = (screen: ReactNode) => (
  <Suspense fallback={<Waiting text={t("Cargando…")} />}>{screen}</Suspense>
);

/**
 * The desktop with floating windows: the start icons on the background; folders, shares,
 * documents, the trash, the mail, the account and the administration in windows that move,
 * resize, minimize and maximize; and a taskbar with one button per window. Only one personal
 * document is edited at a time (the vault has one active document): its window shows the editor
 * and the others wait for a click. The same goes for shared documents. On a phone the windows
 * fill the screen.
 */

/** The start icons that are folders: they may have several windows. */
const FOLDERS: Record<string, WindowView> = {
  "place:personal": { kind: "folder", folderId: null },
  "place:shared": { kind: "shares", workspaces: false },
  "place:spaces": { kind: "shares", workspaces: true },
};

export function WindowDesktop({
  onOpenNote,
  renderEditor,
  renderShared,
  renderGraph,
  onSearch,
  onGraph,
  phone = false,
}: {
  onOpenNote: (id: string) => void;
  /** The search, from the taskbar. */
  onSearch?: () => void;
  /** The graph of the vault, from the start menu. */
  onGraph?: () => void;
  /** A narrow screen: windows fill it and the taskbar shows only icons. */
  phone?: boolean;
  /** The editor of the vault's active document, closing with `onClose`. */
  renderEditor: (onClose: () => void) => ReactNode;
  /** The viewer of the shared document open in the shared view. */
  renderShared: () => ReactNode;
  /** The graph of the personal vault (null) or of a share. */
  renderGraph: (shareId: string | null) => ReactNode;
}) {
  const owner = useVault((state) => state.owner);
  const can = usePermissions();
  const canRead = can(PERMISSION.notesRead);
  const calendar = can(PERMISSION.calendarUse);
  const [agendaOwner, setAgendaOwner] = useState<string | null>(null);
  const agenda = calendar && !!owner && agendaOwner === owner;
  const trigger = useRef<HTMLButtonElement>(null);
  const closeAgenda = () => {
    setAgendaOwner(null);
    trigger.current?.focus();
  };
  const canUpload = can(PERMISSION.filesUpload) || can(PERMISSION.notesCreate);
  const activeId = useVault((state) => state.activeId);
  const documents = useVault((state) => state.documents);
  const windows = useDesktopWindows((state) => state.windows);
  const order = useDesktopWindows((state) => state.order);
  const focused = useDesktopWindows((state) => state.focused);
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number } | null>(null);
  const closeTabMenu = useCallback(() => setTabMenu(null), []);
  const trashOpen = useTrashView((state) => state.open);
  const trees = useShareTrees((state) => state.trees);
  const sharedTree = useSharedView((state) => state.tree);
  const sharedDoc = useSharedView((state) => state.docId);
  const sharedPortfolio = useSharedView((state) => state.portfolioId);
  const surface = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (owner) useDesktopWindows.getState().restore(owner);
  }, [owner]);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const measure = () =>
      useDesktopWindows
        .getState()
        .setSurface({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A document opened from anywhere (search, a link, a new note) gets its window. The one the
  // vault had open when it loaded does not: the saved windows say what shows on arrival.
  const loadedFor = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (loadedFor.current !== owner) {
      loadedFor.current = owner;
      return;
    }
    // While the graph covers the desktop, picking a node only selects it.
    if (!activeId || useVault.getState().graph) return;
    useDesktopWindows.getState().open({ kind: "document", docId: activeId });
  }, [activeId, owner]);

  // The graph opens in its window; while that window is in front, picking a node only selects it.
  const graph = useVault((state) => state.graph);
  useEffect(() => {
    if (graph && !frontGraph()) openGraphWindow();
  }, [graph]);
  const graphFront = useDesktopWindows((state) => {
    const window = state.windows.find((item) => item.id === state.focused);
    return window?.view.kind === "graph" && !window.minimized;
  });
  useEffect(() => {
    if (useVault.getState().graph !== graphFront) useVault.setState({ graph: graphFront });
  }, [graphFront]);

  // The focused window decides which document is edited.
  useEffect(() => {
    const window = useDesktopWindows.getState().windows.find((item) => item.id === focused);
    if (!window) return;
    const view = window.view;
    if (view.kind === "document") {
      if (useVault.getState().activeId !== view.docId) useVault.getState().setActive(view.docId);
    } else if (view.kind === "shared-doc") {
      void useShareTrees
        .getState()
        .load(view.shareId)
        .then((tree) => {
          const shared = useSharedView.getState();
          // While it was loading the person may have gone to another window: that one stays in front.
          if (!tree || useDesktopWindows.getState().focused !== focused) return;
          if (shared.tree?.share.id !== view.shareId || shared.docId !== view.docId) {
            shared.openShared(tree, view.docId);
          }
        });
    }
  }, [focused]);

  // The trash, opened from elsewhere, opens as a window.
  useEffect(() => {
    if (!trashOpen) return;
    useTrashView.getState().setOpen(false);
    useDesktopWindows.getState().open({ kind: "trash" });
  }, [trashOpen]);

  // A shared document or folder opened from elsewhere (a link, a notice) gets its window.
  const lastShared = useRef("");
  useEffect(() => {
    if (!sharedTree) {
      lastShared.current = "";
      return;
    }
    useShareTrees.getState().put(sharedTree);
    const shareId = sharedTree.share.id;
    if (sharedDoc) {
      // The same document read again does not come to the front.
      const key = `${shareId}:${sharedDoc}`;
      if (lastShared.current === key) return;
      lastShared.current = key;
      useDesktopWindows.getState().open({ kind: "shared-doc", shareId, docId: sharedDoc });
      return;
    }
    useSharedView.getState().closeShared();
    useDesktopWindows.getState().open({ kind: "share", shareId, portfolioId: sharedPortfolio });
  }, [sharedTree, sharedDoc, sharedPortfolio]);

  // Documents deleted or moved to the trash take their windows with them.
  useEffect(() => {
    const here = new Set(documents.map((document) => document.id));
    useDesktopWindows
      .getState()
      .closeWhere((view) => view.kind === "document" && !here.has(view.docId));
  }, [documents]);

  // So do shared ones.
  useEffect(() => {
    useDesktopWindows.getState().closeWhere((view) => {
      if (view.kind !== "shared-doc") return false;
      const tree = trees[view.shareId];
      return Boolean(
        tree && tree !== "missing" && !tree.documents.some((item) => item.id === view.docId),
      );
    });
  }, [trees]);

  // What the address asks for (/mail, /account?section=…, /admin) opens, and the address clears.
  const launch = useSearch({ strict: false }) as Launch;
  const navigate = useNavigate();
  useEffect(() => {
    if (!owner) return;
    const view = launchView(launch);
    if (!view) return;
    keepOAuthReturn(launch);
    const windows = useDesktopWindows.getState();
    const id = windows.open(view);
    // Asked for a place inside it, a window that was already open goes there.
    // /mail is the inbox and /mail/calendar the Agenda, also when its window shows another place.
    if (
      view.kind === "mail" ||
      view.kind === "calendar" ||
      view.kind === "chat" ||
      view.kind === "calls" ||
      view.kind === "projects" ||
      view.kind === "module" ||
      Object.values(launch).filter(Boolean).length > 1
    )
      windows.setView(id, view);
    void navigate({ to: "/", search: {}, replace: true });
  }, [launch, owner, navigate]);

  const icons = useStartIcons();
  const [selected, setSelected] = useState<string[]>([]);
  const startLayout = usePlaceLayout("start");
  const arranged = Boolean(startLayout.layout);
  const open = useDesktopWindows((state) => state.open);
  const openPlace = (key: string) => {
    const folder = FOLDERS[key];
    if (folder) open(folder);
    else if (key === "place:mail") open({ kind: "mail" });
    else if (key === "place:calendar") open({ kind: "calendar" });
    else if (key === "place:chat") open({ kind: "chat" });
    else if (key === "place:calls") open({ kind: "calls" });
    else if (key === "place:projects") open({ kind: "projects" });
    else if (key === "place:trash") open({ kind: "trash" });
    else if (key === "place:admin") open({ kind: "admin" });
    else {
      const id = key.slice("place:".length);
      if (isModuleWindow(id)) open({ kind: "module", id });
    }
  };

  const vaultMenu = useRowMenu(onOpenNote);
  const menu = useContextMenu();

  return (
    <div data-ui="window-desktop" className="flex h-full min-h-0 flex-col rounded-[inherit]">
      <div className="relative flex min-h-0 flex-1 flex-col [border-top-left-radius:inherit] [border-top-right-radius:inherit]">
        <div
          ref={surface}
          data-ui="desktop"
          className={`group/desk relative min-h-0 flex-1 overflow-hidden bg-bg [border-top-left-radius:inherit] [border-top-right-radius:inherit] ${agenda ? "lg:mr-96" : ""}`}
        >
          <div className="absolute inset-0 overflow-y-auto p-4">
            <div className="mb-3 empty:hidden">
              <PendingSignatures onOpenNote={onOpenNote} />
            </div>
            <IconGrid
              icons={icons}
              selected={selected}
              onSelect={(keys) => setSelected(keys)}
              onOpen={openPlace}
              label={t("Escritorio")}
              into={t("Carpeta Personal")}
              vertical
              // Files dropped on the desktop itself land in the Carpeta Personal.
              acceptsDrop={(data) => canUpload && isExternalFileDrag(data)}
              onMenu={(event, key) => {
                const background = backgroundItems("start", arranged, refreshDesktop);
                if (!key) {
                  if (canRead) vaultMenu.openMenu(event, { kind: "root", background });
                  else menu.open(event, background);
                  return;
                }
                const folder = FOLDERS[key];
                menu.open(event, [
                  { label: t("Abrir"), onClick: () => openPlace(key) },
                  ...(folder
                    ? [
                        {
                          label: t("Abrir en una ventana nueva"),
                          onClick: () => void open(folder, { fresh: true }),
                        },
                      ]
                    : []),
                ]);
              }}
              onDropBackground={(data) => {
                if (!isExternalFileDrag(data)) return false;
                void readDroppedEntries(data).then((files) => {
                  if (!droppedNothing(files)) void ingestExternalFiles(files, null);
                });
                return true;
              }}
              {...startLayout}
            />
            {vaultMenu.element}
            {menu.element}
          </div>
          {order.map((id, index) => {
            const window = windows.find((item) => item.id === id);
            if (!window) return null;
            return (
              <WindowFrame
                key={window.id}
                window={window}
                focused={window.id === focused}
                phone={phone}
                z={10 + index}
              >
                <Contained of={window.view}>
                  <WindowBody
                    window={window}
                    focused={window.id === focused}
                    onOpenNote={onOpenNote}
                    renderEditor={renderEditor}
                    renderShared={renderShared}
                    renderGraph={renderGraph}
                  />
                </Contained>
              </WindowFrame>
            );
          })}
        </div>
        {agenda ? (
          <aside
            id="desktop-agenda"
            data-ui="agenda-dock"
            aria-label={t("Agenda lateral")}
            className="absolute top-0 right-0 bottom-0 z-40 w-full max-w-96 border-l border-line bg-surface shadow-xl lg:shadow-none"
          >
            <Contained of="agenda" onFail={closeAgenda}>
              {later(
                <CalendarScreen
                  dock={{
                    close: closeAgenda,
                    expand: (date) => {
                      closeAgenda();
                      const view = { kind: "calendar", view: "day", date: dateKey(date) } as const;
                      useDesktopWindows.getState().setView(open(view), view);
                    },
                  }}
                />,
              )}
            </Contained>
          </aside>
        ) : null}
      </div>
      <NewVersion />
      <Stopping />
      <nav
        data-ui="taskbar"
        aria-label={t("Barra de tareas")}
        className="flex h-14 shrink-0 items-center gap-0.5 border-t border-line bg-surface px-1 sm:gap-1.5 sm:px-2"
      >
        <StartMenu icons={icons} onOpen={openPlace} onGraph={onGraph} />
        {onSearch ? (
          <button
            type="button"
            data-ui="taskbar-search"
            aria-label={phone ? t("Buscar") : undefined}
            aria-keyshortcuts="Control+K"
            onClick={onSearch}
            className={`flex h-10 shrink-0 items-center gap-2 rounded-full bg-inset px-3 text-left text-sm text-muted hover:text-fg ${
              phone ? "" : "w-56 lg:w-72"
            }`}
          >
            <Search className="size-4 shrink-0" />
            {phone ? null : <span className="truncate">{t("Buscar")}</span>}
            <span className="ml-auto hidden text-xs text-muted xl:inline">{t("Ctrl K")}</span>
          </button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1">
          {windows.map((window) => (
            <TaskbarButton
              key={window.id}
              window={window}
              focused={focused}
              compact={phone}
              onMenu={(x) => setTabMenu({ id: window.id, x })}
            />
          ))}
        </div>
        {tabMenu ? (
          <TabMenu
            window={windows.find((window) => window.id === tabMenu.id) ?? null}
            others={windows.filter((window) => window.id !== tabMenu.id)}
            x={tabMenu.x}
            phone={phone}
            onClose={closeTabMenu}
          />
        ) : null}
        {calendar ? (
          <button
            type="button"
            data-ui="agenda-toggle"
            ref={trigger}
            aria-label={t("Agenda lateral")}
            title={t("Agenda lateral")}
            aria-expanded={agenda}
            aria-controls={agenda ? "desktop-agenda" : undefined}
            onClick={() => setAgendaOwner(agenda ? null : owner)}
            className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated aria-expanded:bg-accent/15 aria-expanded:text-accent"
          >
            <CalendarClock className="size-5" />
          </button>
        ) : null}
        <ResearchButton />
        <ChatButton />
        <Bell />
        <AccountMenu
          up
          withAdmin={false}
          onAccount={() => open({ kind: "account", section: null })}
        />
        {/* Windows' corner: a click shows the desktop, again brings the windows back. */}
        <button
          type="button"
          data-ui="show-desktop"
          title={t("Mostrar el escritorio")}
          aria-label={t("Mostrar el escritorio")}
          onClick={() => useDesktopWindows.getState().showDesktop()}
          className={
            phone
              ? "grid size-10 shrink-0 place-items-center rounded-md text-muted"
              : "h-10 w-6 shrink-0 rounded-sm border-l border-line hover:bg-elevated"
          }
        >
          {phone ? <Monitor className="size-5" /> : null}
        </button>
      </nav>
      {/* One corner for both, so they never cover each other. */}
      <div className="pointer-events-none fixed right-4 bottom-18 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 *:pointer-events-auto">
        <IncomingCalls />
        <ChatNotices />
        <FreshNotices />
        <CalendarNotices />
      </div>
      <Toaster />
    </div>
  );
}

/** What a window shows. */
function WindowBody({
  window,
  focused,
  onOpenNote,
  renderEditor,
  renderShared,
  renderGraph,
}: {
  window: DesktopWindow;
  focused: boolean;
  onOpenNote: (id: string) => void;
  renderEditor: (onClose: () => void) => ReactNode;
  renderShared: () => ReactNode;
  renderGraph: (shareId: string | null) => ReactNode;
}) {
  const view = window.view;
  const { refreshed } = useWindowInfo();
  const windows = useDesktopWindows.getState;
  const back = window.history.length > 0 ? () => windows().back(window.id) : null;
  const activeId = useVault((state) => state.activeId);
  const exists = useVault((state) =>
    view.kind === "document" ? state.documents.some((item) => item.id === view.docId) : true,
  );
  const sharedOpen = useSharedView(
    (state) =>
      view.kind === "shared-doc" &&
      state.docId === view.docId &&
      state.tree?.share.id === view.shareId,
  );
  const tree = useShareTree(view.kind === "share" ? view.shareId : null);

  switch (view.kind) {
    case "folder":
      return (
        <PersonalDesktop
          onOpenNote={onOpenNote}
          windowed={{
            folderId: view.folderId,
            openFolder: (folderId) => windows().navigate(window.id, { kind: "folder", folderId }),
            back,
            focused: focused && !window.minimized,
            refresh: () => refreshWindow(window),
          }}
        />
      );
    case "shares":
      return (
        <ShareListDesktop
          workspaces={view.workspaces}
          onChanged={(shareId) => void useShareTrees.getState().load(shareId, true)}
          onOpenShare={async (shareId) => {
            const opened = await useShareTrees.getState().load(shareId, true);
            if (!opened) return false;
            if (opened.share.kind === "portfolio") {
              windows().navigate(window.id, { kind: "share", shareId, portfolioId: null });
            } else if (opened.documents[0]) {
              windows().open({ kind: "shared-doc", shareId, docId: opened.documents[0].id });
            }
            return true;
          }}
        />
      );
    case "share":
      if (tree === "missing") return <Waiting text={t("No se pudo abrir lo compartido.")} />;
      if (!tree) return <Waiting text={t("Cargando…")} />;
      return (
        <SharedFolderDesktop
          tree={tree}
          portfolioId={view.portfolioId}
          windowed={{
            folderId: view.portfolioId,
            openFolder: (portfolioId) =>
              windows().navigate(window.id, { kind: "share", shareId: view.shareId, portfolioId }),
            back,
            openDocument: (docId) =>
              windows().open({ kind: "shared-doc", shareId: view.shareId, docId }),
            refresh: () => refreshWindow(window),
          }}
        />
      );
    case "document":
      if (!exists) return <Waiting text={t("Este documento ya no está.")} />;
      if (activeId === view.docId)
        return <Fragment key={refreshed}>{renderEditor(() => closeWindow(window))}</Fragment>;
      return <Waiting text={t("Haz clic para seguir con este documento.")} />;
    case "shared-doc":
      return sharedOpen ? renderShared() : <Waiting text={t("Cargando…")} />;
    case "trash":
      return (
        <div className="h-full overflow-y-auto">
          <TrashBoard key={refreshed} />
        </div>
      );
    case "admin":
      return later(<AdminScreen />);
    case "calendar":
      return later(<CalendarScreen />);
    case "chat":
      return later(<ChatScreen />);
    case "calls":
      return (
        <Suspense fallback={<Waiting text={t("Cargando…")} />}>
          <CallsScreen />
        </Suspense>
      );
    case "projects":
      return (
        <Suspense fallback={<Waiting text={t("Cargando…")} />}>
          <ProjectsScreen />
        </Suspense>
      );
    case "module": {
      const Screen = MODULE_SCREENS[view.id].screen;
      return (
        <Suspense fallback={<Waiting text={t("Cargando…")} />}>
          <Screen />
        </Suspense>
      );
    }
    case "mail":
      return later(<MailScreen />);
    case "account":
      return later(<AccountScreen key={refreshed} />);
    case "graph":
      return <Fragment key={refreshed}>{renderGraph(view.shareId)}</Fragment>;
  }
}

function Waiting({ text }: { text: string }) {
  return (
    <div data-ui="window-waiting" className="grid h-full place-items-center p-6">
      <p className="text-center text-sm text-faint">{text}</p>
    </div>
  );
}
