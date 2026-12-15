import {
  Briefcase,
  Copy,
  FileText,
  Folder,
  LayoutGrid,
  Minus,
  Search,
  Shield,
  Square,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { create } from "zustand";
import { t } from "@/app/i18n";
import { useDesktopLayout } from "@/app/desktop-layout";
import { useDesktopWindows } from "@/app/desktop-windows";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { useTrashView } from "@/app/trash-view";
import { useVault } from "@/app/vault/store";
import { usePermissions } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { iconKind } from "@/domain/vault/desktop";
import { taskbarAction, type DesktopWindow, type WindowView } from "@/domain/vault/windows";
import { AdminScreen } from "@/components/admin/AdminScreen";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import { AccountMenu } from "@/components/chrome/ChromeHeader";
import { Mark } from "@/components/brand/Mark";
import type { SharedTree } from "@/server/share";
import { IconGrid, PersonalDesktop, SharedFolderDesktop, ShareListDesktop } from "./Desktop";
import { ICONS, TINT, usePlaceLayout, useStartIcons } from "./desktop-icons";
import { PendingSignatures } from "./SignatureDialog";
import { TrashBoard } from "./TrashBoard";

/**
 * The desktop with floating windows: the start icons on the background, folders, shares,
 * documents and the trash in windows that move, resize, minimize and maximize, and a taskbar
 * with one button per window. Only one personal document is edited at a time (the vault has one
 * active document): its window shows the editor and the others wait for a click. The same goes
 * for shared documents.
 */

/** Shared trees the windows show, fetched once per share. */
const useShareTrees = create<{
  trees: Record<string, SharedTree | "missing">;
  put: (tree: SharedTree) => void;
  load: (shareId: string, fresh?: boolean) => Promise<SharedTree | null>;
}>((set, get) => ({
  trees: {},
  put: (tree) => set((state) => ({ trees: { ...state.trees, [tree.share.id]: tree } })),
  load: async (shareId, fresh = false) => {
    const known = get().trees[shareId];
    if (known && known !== "missing" && !fresh) return known;
    const tree = await fetchSharedTree(shareId, fresh).catch(() => null);
    set((state) => ({ trees: { ...state.trees, [shareId]: tree ?? "missing" } }));
    return tree;
  },
}));

function useShareTree(shareId: string | null): SharedTree | "missing" | null {
  const tree = useShareTrees((state) => (shareId ? state.trees[shareId] : undefined));
  useEffect(() => {
    if (shareId && !tree) void useShareTrees.getState().load(shareId);
  }, [shareId, tree]);
  return tree ?? null;
}

/** Close a window, letting go of the document it was editing or showing. */
function closeWindow(window: DesktopWindow) {
  const view = window.view;
  if (view.kind === "document" && useVault.getState().activeId === view.docId) {
    useVault.getState().closeActive();
  }
  if (view.kind === "shared-doc") {
    const shared = useSharedView.getState();
    if (shared.docId === view.docId && shared.tree?.share.id === view.shareId) shared.closeShared();
  }
  useDesktopWindows.getState().close(window.id);
}

export function WindowDesktop({
  onOpenNote,
  renderEditor,
  renderShared,
  onSearch,
}: {
  onOpenNote: (id: string) => void;
  /** The search, from the taskbar. */
  onSearch: () => void;
  /** The editor of the vault's active document, closing with `onClose`. */
  renderEditor: (onClose: () => void) => ReactNode;
  /** The viewer of the shared document open in the shared view. */
  renderShared: () => ReactNode;
}) {
  const owner = useVault((state) => state.owner);
  const can = usePermissions();
  const canUpload = can(PERMISSION.filesUpload) || can(PERMISSION.notesCreate);
  const activeId = useVault((state) => state.activeId);
  const documents = useVault((state) => state.documents);
  const windows = useDesktopWindows((state) => state.windows);
  const order = useDesktopWindows((state) => state.order);
  const focused = useDesktopWindows((state) => state.focused);
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number } | null>(null);
  const closeTabMenu = useCallback(() => setTabMenu(null), []);
  const trashOpen = useTrashView((state) => state.open);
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
    if (!activeId) return;
    useDesktopWindows.getState().open({ kind: "document", docId: activeId });
  }, [activeId, owner]);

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
          if (!tree) return;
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
  useEffect(() => {
    if (!sharedTree) return;
    useShareTrees.getState().put(sharedTree);
    const shareId = sharedTree.share.id;
    if (sharedDoc) {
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

  const mailLink = useRef<HTMLAnchorElement>(null);
  const icons = useStartIcons();
  const [selected, setSelected] = useState<string[]>([]);
  const startLayout = usePlaceLayout("start");
  const arranged = Boolean(startLayout.layout);
  const open = useDesktopWindows((state) => state.open);
  const openPlace = (key: string) => {
    if (key === "place:personal") open({ kind: "folder", folderId: null });
    else if (key === "place:shared") open({ kind: "shares", workspaces: false });
    else if (key === "place:spaces") open({ kind: "shares", workspaces: true });
    else if (key === "place:mail") mailLink.current?.click();
    else if (key === "place:trash") open({ kind: "trash" });
    else if (key === "place:admin") open({ kind: "admin" });
  };

  return (
    <div data-ui="window-desktop" className="flex h-full min-h-0 flex-col rounded-[inherit]">
      <div
        ref={surface}
        data-ui="desktop"
        className="group/desk relative min-h-0 flex-1 overflow-hidden bg-bg [border-top-left-radius:inherit] [border-top-right-radius:inherit]"
      >
        <div className="absolute inset-0 overflow-y-auto p-4">
          <Link to="/mail" ref={mailLink} className="hidden" tabIndex={-1} aria-hidden />
          <div className="mb-3 empty:hidden">
            <PendingSignatures onOpenNote={onOpenNote} />
          </div>
          <IconGrid
            icons={icons}
            selected={selected}
            onSelect={(keys) => setSelected(keys)}
            onOpen={openPlace}
            label={t("Escritorio")}
            vertical
            // Files dropped on the desktop itself land in the Carpeta Personal.
            acceptsDrop={(data) => canUpload && isExternalFileDrag(data)}
            onDropBackground={(data) => {
              if (!isExternalFileDrag(data)) return false;
              void readDroppedEntries(data).then((files) => {
                if (!droppedNothing(files)) void ingestExternalFiles(files, null);
              });
              return true;
            }}
            {...startLayout}
          />
        </div>
        {order.map((id, index) => {
          const window = windows.find((item) => item.id === id);
          if (!window) return null;
          return (
            <WindowFrame
              key={window.id}
              window={window}
              focused={window.id === focused}
              z={10 + index}
            >
              <WindowBody
                window={window}
                focused={window.id === focused}
                onOpenNote={onOpenNote}
                renderEditor={renderEditor}
                renderShared={renderShared}
              />
            </WindowFrame>
          );
        })}
      </div>
      <nav
        data-ui="taskbar"
        aria-label={t("Barra de tareas")}
        className="flex h-14 shrink-0 items-center gap-1.5 border-t border-line bg-surface px-2"
      >
        <StartMenu icons={icons} onOpen={openPlace} />
        <button
          type="button"
          data-ui="taskbar-search"
          onClick={onSearch}
          className="flex h-10 w-56 shrink-0 items-center gap-2 rounded-full bg-inset px-3 text-left text-sm text-muted hover:text-fg lg:w-72"
        >
          <Search className="size-4 shrink-0" />
          <span className="truncate">{t("Buscar")}</span>
          <span className="ml-auto hidden text-xs text-faint xl:inline">{t("Ctrl K")}</span>
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1">
          {windows.map((window) => (
            <TaskbarButton
              key={window.id}
              window={window}
              focused={focused}
              onMenu={(x) => setTabMenu({ id: window.id, x })}
            />
          ))}
        </div>
        {tabMenu ? (
          <TabMenu
            window={windows.find((window) => window.id === tabMenu.id) ?? null}
            others={windows.filter((window) => window.id !== tabMenu.id)}
            x={tabMenu.x}
            onClose={closeTabMenu}
          />
        ) : null}
        {arranged ? (
          <button
            type="button"
            data-ui="desktop-autoarrange"
            title={t("Ordenar automáticamente")}
            aria-label={t("Ordenar automáticamente")}
            onClick={() => useDesktopLayout.getState().setLayout("start", null)}
            className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <LayoutGrid className="size-4" />
          </button>
        ) : null}
        <AccountMenu up withAdmin={false} />
        {/* Windows' corner: a click shows the desktop, again brings the windows back. */}
        <button
          type="button"
          data-ui="show-desktop"
          title={t("Mostrar el escritorio")}
          aria-label={t("Mostrar el escritorio")}
          onClick={() => useDesktopWindows.getState().showDesktop()}
          className="h-10 w-2 shrink-0 rounded-sm border-l border-line hover:bg-elevated"
        />
      </nav>
    </div>
  );
}

/** A window's title and icon, from what it shows. */
function useWindowLabel(view: WindowView): { title: string; icon: LucideIcon; tint: string } {
  const document = useVault((state) =>
    view.kind === "document"
      ? (state.documents.find((item) => item.id === view.docId) ?? null)
      : null,
  );
  const folder = useVault((state) =>
    view.kind === "folder" && view.folderId
      ? (state.portfolios.find((item) => item.id === view.folderId) ?? null)
      : null,
  );
  const tree = useShareTrees((state) =>
    view.kind === "share" || view.kind === "shared-doc" ? state.trees[view.shareId] : undefined,
  );
  const shared = tree && tree !== "missing" ? tree : null;
  switch (view.kind) {
    case "folder":
      return {
        title: folder?.name ?? t("Carpeta Personal"),
        icon: Folder,
        tint: TINT.folder ?? "",
      };
    case "shares":
      return view.workspaces
        ? { title: t("Espacios de trabajo"), icon: Briefcase, tint: TINT.folder ?? "" }
        : { title: t("Compartidos conmigo"), icon: Users, tint: TINT.folder ?? "" };
    case "share": {
      const name = view.portfolioId
        ? shared?.portfolios.find((item) => item.id === view.portfolioId)?.name
        : undefined;
      return {
        title: name ?? shared?.share.title ?? t("Cargando…"),
        icon: Folder,
        tint: TINT.folder ?? "",
      };
    }
    case "document": {
      const kind = document ? iconKind(document) : "note";
      return {
        title: document?.title || t("Sin título"),
        icon: ICONS[kind],
        tint: TINT[kind] ?? "text-muted",
      };
    }
    case "shared-doc": {
      const item = shared?.documents.find((entry) => entry.id === view.docId);
      return { title: item?.title ?? t("Cargando…"), icon: FileText, tint: "text-muted" };
    }
    case "trash":
      return { title: t("Papelera"), icon: Trash2, tint: "text-muted" };
    case "admin":
      return { title: t("Administración"), icon: Shield, tint: "text-muted" };
  }
}

/** The Grafito mark opens the places of the vault, like a start menu. */
function StartMenu({
  icons,
  onOpen,
}: {
  icons: ReturnType<typeof useStartIcons>;
  onOpen: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: globalThis.MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const item =
    "flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated";
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        data-ui="start"
        aria-label={t("Inicio")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-10 items-center gap-1 rounded-md px-2 text-fg hover:bg-elevated ${open ? "bg-elevated" : ""}`}
      >
        <Mark />
        <span className="hidden font-semibold tracking-tight select-none sm:inline">
          {t("Grafito")}
        </span>
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={t("Inicio")}
          data-ui="start-menu"
          className="absolute bottom-full left-0 z-[60] mb-2 w-72 rounded-xl border border-line bg-surface p-2 shadow-2xl"
        >
          {icons.map((icon) => {
            const Icon = icon.icon ?? ICONS[icon.kind];
            return (
              <button
                key={icon.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onOpen(icon.key);
                }}
                className={item}
              >
                <Icon className={`size-5 shrink-0 ${TINT[icon.kind] ?? "text-muted"}`} />
                {icon.name}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function TaskbarButton({
  window,
  focused,
  onMenu,
}: {
  window: DesktopWindow;
  focused: string | null;
  /** A right click: the window's menu, at this distance from the left of the screen. */
  onMenu: (x: number) => void;
}) {
  const { title, icon: Icon, tint } = useWindowLabel(window.view);
  const front = window.id === focused && !window.minimized;
  return (
    <div
      className={`group/tab relative flex h-10 w-44 min-w-0 shrink items-center rounded-md border text-sm transition-colors ${
        front
          ? "border-line bg-elevated text-fg shadow-sm"
          : window.minimized
            ? "border-transparent text-faint hover:bg-elevated/60 hover:text-fg"
            : "border-transparent text-muted hover:bg-elevated/60 hover:text-fg"
      }`}
    >
      <button
        type="button"
        data-window-tab={window.id}
        aria-pressed={front}
        title={title}
        onClick={() => {
          const windows = useDesktopWindows.getState();
          if (taskbarAction(window, focused) === "minimize") windows.minimize(window.id);
          else windows.focus(window.id);
        }}
        // A middle click closes it, as on a browser tab.
        onAuxClick={(event) => {
          if (event.button === 1) closeWindow(window);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu(event.clientX);
        }}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 pr-8 pl-3 text-left"
      >
        <Icon className={`size-5 shrink-0 ${tint}`} />
        <span className="truncate">{title}</span>
      </button>
      <button
        type="button"
        data-ui="tab-close"
        aria-label={t("Cerrar ventana")}
        title={t("Cerrar ventana")}
        onClick={() => closeWindow(window)}
        className={`absolute right-1 grid size-7 place-items-center rounded text-muted hover:bg-danger/80 hover:text-white focus-visible:opacity-100 ${
          front ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100"
        }`}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** A taskbar button's right-click menu: show or minimize, maximize, close it or the others. */
function TabMenu({
  window,
  others,
  x,
  onClose,
}: {
  window: DesktopWindow | null;
  others: DesktopWindow[];
  x: number;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (event: globalThis.MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    globalThis.addEventListener("mousedown", away);
    globalThis.addEventListener("keydown", onKey);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      globalThis.removeEventListener("mousedown", away);
      globalThis.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  if (!window) return null;
  const windows = useDesktopWindows.getState();
  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const item =
    "flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-fg hover:bg-elevated focus-visible:bg-elevated outline-none disabled:opacity-40 disabled:hover:bg-transparent";
  const left = Math.max(8, Math.min(x - 24, globalThis.innerWidth - 232));
  return (
    <div
      ref={root}
      role="menu"
      data-ui="tab-menu"
      aria-label={t("Ventana")}
      className="fixed bottom-16 z-[60] w-56 rounded-xl border border-line bg-surface p-1.5 shadow-2xl"
      style={{ left }}
    >
      {window.minimized ? (
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={act(() => windows.focus(window.id))}
        >
          <Square className="size-4 text-muted" />
          {t("Mostrar")}
        </button>
      ) : (
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={act(() => windows.minimize(window.id))}
        >
          <Minus className="size-4 text-muted" />
          {t("Minimizar")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => {
          windows.toggleMaximize(window.id);
          windows.focus(window.id);
        })}
      >
        {window.maximized ? (
          <Copy className="size-4 text-muted" />
        ) : (
          <Square className="size-4 text-muted" />
        )}
        {window.maximized ? t("Restaurar") : t("Maximizar")}
      </button>
      <div className="my-1 border-t border-line" />
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => closeWindow(window))}
      >
        <X className="size-4 text-muted" />
        {t("Cerrar ventana")}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={others.length === 0}
        className={item}
        onClick={act(() => others.forEach(closeWindow))}
      >
        <span className="size-4" />
        {t("Cerrar las demás")}
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        onClick={act(() => [window, ...others].forEach(closeWindow))}
      >
        <span className="size-4" />
        {t("Cerrar todas")}
      </button>
    </div>
  );
}

/** A window: its title bar (drag to move, double click to maximize), its buttons, a resize grip. */
function WindowFrame({
  window,
  focused,
  z,
  children,
}: {
  window: DesktopWindow;
  focused: boolean;
  z: number;
  children: ReactNode;
}) {
  const { title, icon: Icon, tint } = useWindowLabel(window.view);
  const windows = useDesktopWindows.getState;
  const grab = useRef<{
    mode: "move" | "resize";
    x: number;
    y: number;
    frame: { x: number; y: number; width: number; height: number };
  } | null>(null);

  const start = (event: PointerEvent<HTMLElement>, mode: "move" | "resize") => {
    if (event.button !== 0 || window.maximized) return;
    if (mode === "move" && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    grab.current = {
      mode,
      x: event.clientX,
      y: event.clientY,
      frame: { x: window.x, y: window.y, width: window.width, height: window.height },
    };
  };
  const drag = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    if (!held) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (held.mode === "move") {
      windows().move(window.id, { ...held.frame, x: held.frame.x + dx, y: held.frame.y + dy });
    } else {
      windows().resize(window.id, {
        ...held.frame,
        width: held.frame.width + dx,
        height: held.frame.height + dy,
      });
    }
  };
  const drop = () => {
    grab.current = null;
  };

  return (
    <section
      data-ui="window"
      data-window={window.id}
      data-kind={window.view.kind}
      data-focused={focused || undefined}
      aria-label={title}
      onPointerDownCapture={() => {
        if (!focused) windows().focus(window.id);
      }}
      className={`absolute flex flex-col overflow-hidden bg-surface ${
        // Maximized, it has no frame of its own: the desktop's border and corners show instead.
        window.maximized
          ? "[border-top-left-radius:inherit] [border-top-right-radius:inherit]"
          : "rounded-lg border border-line shadow-2xl"
      } ${window.minimized ? "hidden" : ""}`}
      style={{
        // Solid whatever the design: the modern one clears backgrounds inside the workspace.
        backgroundColor: "var(--color-surface)",
        zIndex: z,
        ...(window.maximized
          ? { inset: 0 }
          : { left: window.x, top: window.y, width: window.width, height: window.height }),
      }}
    >
      <header
        data-ui="window-title"
        onPointerDown={(event) => start(event, "move")}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={drop}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          windows().toggleMaximize(window.id);
        }}
        className={`flex h-10 shrink-0 items-center gap-2 border-b border-line pr-1 pl-3 select-none ${
          focused ? "bg-elevated" : "bg-surface"
        }`}
      >
        <Icon className={`size-4 shrink-0 ${tint}`} aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{title}</h2>
        <button
          type="button"
          data-ui="window-minimize"
          aria-label={t("Minimizar")}
          title={t("Minimizar")}
          onClick={() => windows().minimize(window.id)}
          className="grid size-8 place-items-center rounded text-muted hover:bg-bg hover:text-fg"
        >
          <Minus className="size-4" />
        </button>
        <button
          type="button"
          data-ui="window-maximize"
          aria-label={window.maximized ? t("Restaurar") : t("Maximizar")}
          title={window.maximized ? t("Restaurar") : t("Maximizar")}
          onClick={() => windows().toggleMaximize(window.id)}
          className="grid size-8 place-items-center rounded text-muted hover:bg-bg hover:text-fg"
        >
          {window.maximized ? <Copy className="size-3.5" /> : <Square className="size-3.5" />}
        </button>
        <button
          type="button"
          data-ui="window-close"
          aria-label={t("Cerrar ventana")}
          title={t("Cerrar ventana")}
          onClick={() => closeWindow(window)}
          className="grid size-8 place-items-center rounded text-muted hover:bg-danger/80 hover:text-white"
        >
          <X className="size-4" />
        </button>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
      {window.maximized ? null : (
        <div
          data-ui="window-resize"
          aria-hidden
          onPointerDown={(event) => start(event, "resize")}
          onPointerMove={drag}
          onPointerUp={drop}
          onPointerCancel={drop}
          className="absolute right-0 bottom-0 z-10 size-4 cursor-se-resize"
        />
      )}
    </section>
  );
}

/** What a window shows. */
function WindowBody({
  window,
  focused,
  onOpenNote,
  renderEditor,
  renderShared,
}: {
  window: DesktopWindow;
  focused: boolean;
  onOpenNote: (id: string) => void;
  renderEditor: (onClose: () => void) => ReactNode;
  renderShared: () => ReactNode;
}) {
  const view = window.view;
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
          }}
        />
      );
    case "shares":
      return (
        <ShareListDesktop
          workspaces={view.workspaces}
          windowed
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
            refresh: () => void useShareTrees.getState().load(view.shareId, true),
          }}
        />
      );
    case "document":
      if (!exists) return <Waiting text={t("Este documento ya no está.")} />;
      if (activeId === view.docId) return renderEditor(() => closeWindow(window));
      return <Waiting text={t("Haz clic para seguir con este documento.")} />;
    case "shared-doc":
      return sharedOpen ? renderShared() : <Waiting text={t("Cargando…")} />;
    case "trash":
      return (
        <div className="h-full overflow-y-auto">
          <TrashBoard />
        </div>
      );
    case "admin":
      return <AdminScreen embedded />;
  }
}

function Waiting({ text }: { text: string }) {
  return (
    <div data-ui="window-waiting" className="grid h-full place-items-center p-6">
      <p className="text-center text-sm text-faint">{text}</p>
    </div>
  );
}
