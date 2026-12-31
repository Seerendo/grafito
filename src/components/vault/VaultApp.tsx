import { useDiscoverySync } from "@/app/discovery";
import { PanelRight } from "lucide-react";
import { clearStrayCaret, releaseFocus } from "@/app/blank-click";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/Modal";
import { listPlugins } from "@/server/admin.functions";
import { pluginEnabled, pluginFlagsFresh, setPluginFlags } from "@/app/plugins";
import { useCan } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { TableIndexSync } from "./TableIndexSync";
import { VaultMirror } from "./VaultMirror";
import { VaultSync } from "./VaultSync";
import { useSharedView } from "@/app/shared-view";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopLayoutSync } from "@/app/desktop-layout";
import { WindowDesktop } from "./DesktopWindows";
import { toggleGraphWindow } from "./window-label";
import { frontGraph, useDesktopWindows } from "@/app/desktop-windows";
import { useShareTree } from "@/app/share-trees";
import { SharedViewer } from "@/components/share/SharedViewer";
import {
  asDocuments,
  canEditSharedPortfolio,
  orderDocuments,
  rootParent,
} from "@/components/share/shared-tree";
import { SignatureDialog } from "./SignatureDialog";
import { ShareDialog } from "./ShareDialog";
import { ToWorkspaceDialog } from "./ToWorkspaceDialog";
import { TransferDialog } from "./TransferDialog";
import { GitDialog } from "./GitDialog";
import { DocumentAccessDialog } from "./DocumentAccessDialog";
import { SpaceDialog } from "./SpaceDialog";
import { commitSharedLink, sharedCandidates, useSharedLinkCheck } from "@/app/shared-links";
import {
  deletePortfolioFromShared,
  newSharedPortfolio,
  report,
  uploadFolderToShared,
} from "@/app/shared-actions";
import { ShareMirror } from "./ShareMirror";
import { VisibilityProvider } from "./visibility";
import { useVault } from "@/app/vault/store";
import type { ManualKind, ViewMode } from "@/domain/vault/types";
import { CommandPalette } from "./CommandPalette";
import { ContextPane, ContextRail } from "./ContextPane";
import { PropertiesDialog, SharedPropertiesDialog } from "./DesktopExplorer";
import { EditorPane } from "./EditorPane";
import { GraphView } from "./GraphView";
import { NotePdfHost } from "./NotePdf";
import { PrintNotice } from "./PrintButton";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import { t } from "@/app/i18n";
import { useFullscreen, watchFullscreen } from "@/app/fullscreen";
import { treeVersion, useGraphAvailable } from "@/app/graph";

function useIsMobile() {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const apply = () => setMobile(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return mobile;
}

/**
 * Render the signed-in user's vault only after the store has loaded that owner, preventing
 * display or replication of another user's data.
 */
export function VaultApp() {
  const userId = useCurrentUser()?.id;
  const owner = useVault((state) => state.owner);
  // Remove shared-target links after confirmed access loss.
  useSharedLinkCheck();

  useEffect(() => {
    if (userId) useVault.getState().openVaultFor(userId);
  }, [userId]);

  const canRead = useCan(PERMISSION.notesRead);

  if (!userId || owner !== userId) return null;
  if (!canRead) return <NoReadAccess />;
  return <VaultWorkspace />;
}

/** Without reading the vault the desktop still has the mail, the account and the administration. */
function NoReadAccess() {
  const phone = useIsMobile();
  return (
    <div data-ui="shell" className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <p className="shrink-0 border-b border-line px-6 py-3 text-center text-sm text-muted">
        {t("Tu rol no tiene permiso para leer notas.")}
      </p>
      <div data-ui="panes" className="flex min-h-0 flex-1">
        <div data-ui="workspace" className="min-h-0 min-w-0 flex-1">
          <WindowDesktop
            onOpenNote={() => undefined}
            renderEditor={() => null}
            renderShared={() => null}
            renderGraph={() => null}
            phone={phone}
          />
        </div>
      </div>
    </div>
  );
}

function VaultWorkspace() {
  const owner = useVault((state) => state.owner);
  const phone = useIsMobile();
  const graph = useVault((state) => state.graph);
  const sharedTree = useSharedView((state) => state.tree);
  const sharedDoc = useSharedView((state) => state.docId);
  const sharedPortfolio = useSharedView((state) => state.portfolioId);
  const setGraph = useVault((state) => state.setGraph);
  const setPalette = useVault((state) => state.setPalette);
  // The graph needs the permission, the Grafo plugin and Grafeno answering.
  const canGraph = useGraphAvailable();
  const canDiscover = useCan(PERMISSION.discoveryUse);
  useDiscoverySync(owner, canGraph && canDiscover);
  const graphOnRef = useRef(canGraph);
  graphOnRef.current = canGraph;
  useEffect(() => {
    if (canGraph) return;
    if (useVault.getState().graph) setGraph(false);
    useDesktopWindows.getState().closeWhere((view) => view.kind === "graph");
  }, [canGraph, setGraph]);
  const canCreate = useCan(PERMISSION.notesCreate);
  const canAddFiles = useCan(PERMISSION.filesUpload) || canCreate;
  useDesktopLayoutSync(owner);

  const openNote = (id: string) => {
    if (id) {
      useVault.getState().setActive(id);
      // DesktopWindows.tsx follows changes of the active document; one that already was active
      // (open when the vault loaded, or minimized) changes nothing, so its window is asked for.
      useDesktopWindows.getState().open({ kind: "document", docId: id });
    }
    setGraph(false);
  };

  // The graph of a shared portfolio or workspace, or of the personal vault, in its window.
  const renderGraph = (shareId: string | null) =>
    shareId ? <SharedGraph shareId={shareId} /> : <GraphView onOpenNote={openNote} />;

  const inspect = (id: string) => {
    if (id) useVault.getState().selectInGraph(id);
  };

  const sharedPane = sharedTree ? (
    <div className="flex h-full min-h-0 flex-col">
      <SharedViewer
        tree={sharedTree}
        docId={sharedDoc}
        portfolioId={sharedPortfolio}
        index={false}
        onOpenDoc={(id) => useSharedView.getState().openShared(sharedTree, id)}
        onOpenPortfolio={(id) => useSharedView.getState().openSharedPortfolio(sharedTree, id)}
        onChange={(next, id) =>
          id || sharedDoc
            ? useSharedView.getState().openShared(next, id ?? sharedDoc)
            : useSharedView.getState().openSharedPortfolio(next, sharedPortfolio)
        }
      />
    </div>
  ) : null;

  // Clear stray filter carets when returning from account or administration.
  useEffect(() => {
    clearStrayCaret();
    const frame = requestAnimationFrame(clearStrayCaret);
    return () => cancelAnimationFrame(frame);
  }, []);

  // Extensions pause while their service is down and come back with it: ask again every
  // minute and when the page comes back to the front.
  useEffect(() => {
    const refresh = (force: boolean) => {
      if (!force && pluginFlagsFresh()) return;
      void listPlugins()
        .then((flags) => {
          if (Object.keys(flags).length > 0) setPluginFlags(flags);
        })
        .catch(() => undefined);
    };
    refresh(false);
    const onFocus = () => refresh(false);
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => refresh(true), 60_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (useFullscreen.getState().on && !useVault.getState().dialog) {
          useFullscreen.getState().exit();
          return;
        }
        const state = useVault.getState();
        if (state.palette) {
          state.setPalette(false);
          return;
        }
        if (state.dialog) {
          state.setDialog(null);
          return;
        }
        // Whoever had the focus already did something with it, and says where the focus is.
        if (event.defaultPrevented) return;
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
        ) {
          target.blur();
          return;
        }
        // Over the desktop, Esc only closes the graph's window; the others stay.
        const graphWindow = frontGraph();
        if (graphWindow) useDesktopWindows.getState().close(graphWindow.id);
        releaseFocus();
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (!meta) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        const state = useVault.getState();
        state.setPalette(!state.palette);
      } else if (key === "n") {
        event.preventDefault();
        useVault.getState().createDocument();
      } else if (key === "e" && !event.shiftKey) {
        event.preventDefault();
        const mode = useVault.getState().mode;
        const narrow = window.matchMedia("(max-width: 767px)").matches;
        const next: ViewMode =
          mode === "read" ? "edit" : mode === "edit" && !narrow ? "split" : "read";
        useVault.getState().setMode(next);
      } else if (key === "g") {
        event.preventDefault();
        if (!graphOnRef.current) return;
        toggleGraphWindow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const blockNavigate = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer || !isExternalFileDrag(event.dataTransfer)) return;
      event.preventDefault();
    };
    window.addEventListener("dragover", blockNavigate);
    window.addEventListener("drop", blockNavigate);
    return () => {
      window.removeEventListener("dragover", blockNavigate);
      window.removeEventListener("drop", blockNavigate);
    };
  }, []);

  const fullscreen = useFullscreen((state) => state.on);
  useEffect(() => watchFullscreen(), []);
  // Without an open item, fullscreen has no content.
  const nothingOpen = useVault((state) => !state.activeId) && !sharedPane;
  useEffect(() => {
    if (fullscreen && nothingOpen) useFullscreen.getState().exit();
  }, [fullscreen, nothingOpen]);

  const onFilter = () => setPalette(true);
  const detailProps = { onOpenNote: openNote, onInspect: inspect, holdGraph: graph, onFilter };

  return (
    <VisibilityProvider>
      <div data-ui="shell" className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
        <div data-ui="panes" className="flex min-h-0 flex-1">
          <div data-ui="workspace" className="relative min-h-0 min-w-0 flex-1">
            <FileDrop enabled={canAddFiles}>
              {fullscreen ? (
                // Fullscreen shows only the open document; see app/fullscreen.ts.
                (sharedPane ?? (
                  <EditorPane
                    mobile={phone}
                    onOpenNote={openNote}
                    onFilter={onFilter}
                    onClose={() => useVault.getState().closeActive()}
                  />
                ))
              ) : (
                <>
                  <div className="h-full">
                    <WindowDesktop
                      onOpenNote={openNote}
                      onSearch={() => setPalette(true)}
                      onGraph={canGraph ? () => setGraph(true) : undefined}
                      phone={phone}
                      renderEditor={(onClose) => (
                        <WindowDetails subject="own" {...detailProps}>
                          <EditorPane
                            mobile={phone}
                            onOpenNote={openNote}
                            onFilter={onFilter}
                            onClose={onClose}
                          />
                        </WindowDetails>
                      )}
                      renderGraph={renderGraph}
                      renderShared={() =>
                        sharedPane ? (
                          <WindowDetails subject="shared" {...detailProps}>
                            {sharedPane}
                          </WindowDetails>
                        ) : null
                      }
                    />
                  </div>
                </>
              )}
            </FileDrop>
          </div>
        </div>

        <CommandPalette onOpenNote={openNote} onInspect={inspect} holdGraph={graph} />
        <VaultDialogs />
        <VaultMirror />
        <TableIndexSync ownerId={owner} />
        <VaultSync />
        <ShareMirror />
        <NotePdfHost />
        <PrintNotice />
        <FileDropShield enabled={canAddFiles} />
      </div>
    </VisibilityProvider>
  );
}

type DropTarget =
  | {
      kind: "shared";
      shareId: string;
      portfolioId: string | null;
      name: string;
      ok: boolean;
    }
  | { kind: "personal"; portfolioId: string | null; name: string; ok: true };

/** Destination of a file drop on the open workspace, shared with the fullscreen shield. */
function dropDestination(): DropTarget {
  const view = useSharedView.getState();
  const tree = view.tree;
  if (tree && tree.share.kind !== "portfolio") {
    return {
      kind: "shared",
      shareId: tree.share.id,
      portfolioId: null,
      name: tree.share.title,
      ok: false,
    };
  }
  if (tree?.share.kind === "portfolio") {
    const root =
      tree.portfolios.find((portfolio) => portfolio.parentId === rootParent(tree))?.id ?? null;
    const fromDoc = view.docId
      ? (tree.documents.find((document) => document.id === view.docId)?.portfolioId ?? null)
      : null;
    const portfolioId = view.docId
      ? fromDoc && tree.portfolios.some((portfolio) => portfolio.id === fromDoc)
        ? fromDoc
        : root
      : view.portfolioId && tree.portfolios.some((portfolio) => portfolio.id === view.portfolioId)
        ? view.portfolioId
        : root;
    const name =
      tree.portfolios.find((portfolio) => portfolio.id === portfolioId)?.name ?? tree.share.title;
    return {
      kind: "shared",
      shareId: tree.share.id,
      portfolioId,
      name,
      ok: canEditSharedPortfolio(tree, portfolioId),
    };
  }
  const state = useVault.getState();
  const active = state.documents.find((document) => document.id === state.activeId);
  const wanted = active ? active.portfolioId : state.selectedPortfolioId;
  // A folder gone meanwhile (deleted, or another person's) is no destination: the root then.
  const portfolioId =
    wanted && state.portfolios.some((portfolio) => portfolio.id === wanted) ? wanted : null;
  const name =
    state.portfolios.find((portfolio) => portfolio.id === portfolioId)?.name ??
    t("Carpeta Personal");
  return { kind: "personal", portfolioId, name, ok: true };
}

/** Read the drop at once: webkitGetAsEntry is cleared after the handler yields. */
function ingestAt(data: DataTransfer) {
  const target = dropDestination();
  void readDroppedEntries(data).then((files) => {
    if (droppedNothing(files)) return;
    if (target.kind === "shared") {
      if (!target.ok) {
        report(t("No puedes añadir nada a ese portafolio."));
        return;
      }
      void uploadFolderToShared(target.shareId, target.portfolioId, files).then(report);
      return;
    }
    void ingestExternalFiles(files, target.portfolioId);
  });
}

/**
 * Full-viewport drop target. Large windows and fullscreen leave the document, its iframe and
 * transformed text layers as the hit target, so the drag never reaches the workspace. The shield
 * is portaled to body, outside backdrop-filter panes, and steps aside over the directory so a
 * folder drop still lands there.
 */
function FileDropShield({ enabled }: { enabled: boolean }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const nodeRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    setRoot(document.body);
  }, []);

  useEffect(() => {
    const node = nodeRef.current;
    if (!node || !root) return;
    let hideTimer = 0;

    // A folder's window, or the desktop: a dashed border around it, and where the files go.
    const outline = (hit: Element | null) => {
      const frame = zoneRef.current;
      if (!frame) return;
      const zone = dropZone(hit);
      frame.hidden = !zone;
      if (!zone) return;
      const box = (zone.parentElement ?? zone).getBoundingClientRect();
      Object.assign(frame.style, {
        left: `${box.left + 4}px`,
        top: `${box.top + 4}px`,
        width: `${box.width - 8}px`,
        height: `${box.height - 8}px`,
      });
      const into = hit?.closest<HTMLElement>("[data-drop-into]") ?? zone;
      const elsewhere = dropDestination();
      const refused = into.dataset.dropInto ? into.dataset.dropClosed !== undefined : !elsewhere.ok;
      frame.firstElementChild!.textContent = refused
        ? t("No puedes añadir nada a ese portafolio.")
        : `${t("Soltar para agregar a")} ${into.dataset.dropInto ?? elsewhere.name}`;
    };

    const show = (visible: boolean) => {
      if (!visible) outline(null);
      if (visible) {
        node.classList.remove("hidden", "invisible");
        node.classList.add("grid");
      } else {
        node.classList.add("hidden");
        node.classList.remove("grid", "invisible");
        node.style.pointerEvents = "none";
      }
    };

    const arm = () => {
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => show(false), 300);
    };

    const placeLabel = () => {
      const target = dropDestination();
      const label = labelRef.current;
      if (!label) return;
      label.textContent = target.ok
        ? `${t("Soltar para agregar a")} ${target.name}`
        : t("No puedes añadir nada a ese portafolio.");
    };

    // Hit-test with the shield out of the way, then cover everything except the directory.
    const overTree = (x: number, y: number) => {
      // A drag event without coordinates cannot be hit-tested: step aside and let the element
      // it was dispatched on (a directory row, say) take the drop.
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        node.style.pointerEvents = "none";
        node.classList.add("invisible");
        outline(null);
        return true;
      }
      node.style.pointerEvents = "none";
      const hit = document.elementFromPoint(x, y);
      outline(hit);
      // The directory, and the desktop's icons (a folder window, the desktop itself), take
      // their own drops: on a folder icon, into that folder; on the background, where it is.
      const tree =
        hit instanceof Element &&
        Boolean(
          hit.closest("[data-ui='sidebar']") ||
          takesDrops(hit) ||
          (hit.closest("[data-ui='rail']") && !hit.closest("[data-ui='context-slot']")),
        );
      if (tree) {
        node.style.pointerEvents = "none";
        node.classList.add("invisible");
      } else {
        node.style.pointerEvents = "auto";
        node.classList.remove("invisible");
      }
      return tree;
    };

    const external = (event: globalThis.DragEvent) =>
      Boolean(event.dataTransfer && isExternalFileDrag(event.dataTransfer));

    const onEnter = (event: globalThis.DragEvent) => {
      if (!external(event)) return;
      if (!enabledRef.current) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      show(true);
      placeLabel();
      arm();
      if (!overTree(event.clientX, event.clientY)) event.stopPropagation();
    };

    const onOver = (event: globalThis.DragEvent) => {
      if (!external(event)) return;
      event.preventDefault();
      if (!enabledRef.current) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      show(true);
      placeLabel();
      arm();
      if (!overTree(event.clientX, event.clientY)) event.stopPropagation();
    };

    const onLeave = (event: globalThis.DragEvent) => {
      const outside =
        event.clientX <= 0 ||
        event.clientY <= 0 ||
        event.clientX >= window.innerWidth ||
        event.clientY >= window.innerHeight;
      if (!outside) return;
      window.clearTimeout(hideTimer);
      show(false);
    };

    let handing = false;
    const onDrop = (event: globalThis.DragEvent) => {
      if (handing || !external(event) || !event.dataTransfer) return;
      window.clearTimeout(hideTimer);
      const aside = node.style.pointerEvents === "none";
      show(false);
      if (!enabledRef.current) {
        event.preventDefault();
        return;
      }
      if (aside) {
        // On the bar or the edges of a folder's window: to its icons, as if dropped on them.
        const hit = event.target instanceof Element ? event.target : null;
        const zone = dropZone(hit);
        if (!zone || zone.contains(hit)) return;
        event.preventDefault();
        event.stopPropagation();
        const drop = new DragEvent("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(drop, "dataTransfer", { value: event.dataTransfer });
        handing = true;
        zone.dispatchEvent(drop);
        handing = false;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      ingestAt(event.dataTransfer);
    };

    const onEnd = () => {
      window.clearTimeout(hideTimer);
      show(false);
    };

    // A drag that enters straight into the Office editor's frame never reaches this document,
    // which is how fullscreen loses drops: the frame covers the whole window. The editor is on
    // Grafito's own address, so the frame's document can raise the shield; once it covers the
    // frame, the rest of the drag and the drop come here.
    const fromFrame = (event: globalThis.DragEvent) => {
      if (!external(event)) return;
      event.preventDefault();
      if (!enabledRef.current) return;
      show(true);
      placeLabel();
      arm();
      node.style.pointerEvents = "auto";
    };
    const watched = new WeakSet<Document>();
    const hook = (frame: HTMLIFrameElement) => {
      try {
        const inner = frame.contentDocument;
        if (!inner || watched.has(inner)) return;
        watched.add(inner);
        inner.addEventListener("dragenter", fromFrame, true);
        inner.addEventListener("dragover", fromFrame, true);
      } catch {
        // An editor on an address of its own cannot be reached; the window edges still work.
      }
    };
    const frames = new Set<HTMLIFrameElement>();
    const watch = (frame: HTMLIFrameElement) => {
      if (frames.has(frame)) return;
      frames.add(frame);
      frame.addEventListener("load", () => hook(frame));
      hook(frame);
    };
    document.querySelectorAll("iframe").forEach(watch);
    const added = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((added) => {
          if (added instanceof HTMLIFrameElement) watch(added);
          else if (added instanceof Element) added.querySelectorAll("iframe").forEach(watch);
        });
      }
    });
    added.observe(document.body, { childList: true, subtree: true });

    document.addEventListener("dragenter", onEnter, true);
    document.addEventListener("dragover", onOver, true);
    document.addEventListener("dragleave", onLeave, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("dragend", onEnd, true);
    return () => {
      window.clearTimeout(hideTimer);
      added.disconnect();
      document.removeEventListener("dragenter", onEnter, true);
      document.removeEventListener("dragover", onOver, true);
      document.removeEventListener("dragleave", onLeave, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("dragend", onEnd, true);
    };
  }, [root]);

  if (!root) return null;
  return createPortal(
    <>
      <div
        ref={nodeRef}
        data-ui="drop-shield"
        className="pointer-events-none fixed inset-0 z-[45] hidden place-items-center bg-bg/80 p-6 text-center text-sm text-fg"
      >
        <div className="pointer-events-none max-w-md rounded-lg border-2 border-dashed border-accent bg-bg px-4 py-3">
          <span ref={labelRef} />
        </div>
      </div>
      <div
        ref={zoneRef}
        hidden
        data-ui="drop-zone"
        className="pointer-events-none fixed z-[45] rounded-lg border-2 border-dashed border-accent bg-accent/10 text-sm text-fg"
      >
        <span className="absolute bottom-3 left-1/2 line-clamp-2 w-max max-w-[90%] -translate-x-1/2 rounded-md bg-surface px-3 py-1.5 text-center break-words shadow-lg" />
      </div>
    </>,
    root,
  );
}

const FOLDER_DROPS = "[data-ui='desktop-grid'], [data-ui='desktop-list']";

/** The icons that take what is dropped here: all of a folder's window is that folder. */
function dropZone(hit: Element | null): HTMLElement | null {
  return (
    hit?.closest<HTMLElement>(FOLDER_DROPS) ??
    hit?.closest("[data-ui='window-content']")?.querySelector<HTMLElement>(FOLDER_DROPS) ??
    null
  );
}

/** Folders, the desktop and a message being written take their own drops. */
const takesDrops = (hit: Element) =>
  Boolean(hit.closest("[data-ui='mail-compose']") || dropZone(hit));

function FileDrop({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const place = dropDestination;
  const idle = useRef(0);

  // A drop taken by a folder, or by the page, never reaches this element, and a drag that leaves
  // the browser over another window may say nothing: the notice goes with either, and by itself
  // when no drag moves over the page any more.
  useEffect(() => {
    if (!over) return;
    const hide = () => setOver(false);
    const wait = () => {
      window.clearTimeout(idle.current);
      idle.current = window.setTimeout(hide, 400);
    };
    wait();
    window.addEventListener("dragover", wait, true);
    window.addEventListener("drop", hide, true);
    window.addEventListener("dragend", hide, true);
    return () => {
      window.clearTimeout(idle.current);
      window.removeEventListener("dragover", wait, true);
      window.removeEventListener("drop", hide, true);
      window.removeEventListener("dragend", hide, true);
    };
  }, [over]);

  const own = (event: React.DragEvent) => takesDrops(event.target as HTMLElement);

  return (
    <div
      className="relative h-full min-h-0 min-w-0"
      onDragEnter={(event) => {
        if (!enabled || !isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        setOver(!own(event));
      }}
      onDragOver={(event) => {
        if (!enabled || !isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(!own(event));
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        if (!enabled || !isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        ingestAt(event.dataTransfer);
      }}
    >
      {children}
      {over ? (
        <div className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-bg/80 text-sm text-fg">
          {place().ok ? (
            <>
              {t("Soltar para agregar a")} {place().name}
            </>
          ) : (
            t("No puedes añadir nada a ese portafolio.")
          )}
        </div>
      ) : null}
    </div>
  );
}

type LinkCandidate = {
  key: string;
  targetId: string;
  target?: "portfolio";
  shareId?: string;
  title: string;
  detail: string;
};

function VaultDialogs() {
  const dialog = useVault((state) => state.dialog);
  const setDialog = useVault((state) => state.setDialog);
  const createPortfolio = useVault((state) => state.createPortfolio);
  const deleteDocument = useVault((state) => state.deleteDocument);
  const deletePortfolio = useVault((state) => state.deletePortfolio);
  const rename = useVault((state) => state.rename);
  const renamePortfolio = useVault((state) => state.renamePortfolio);
  const resolveMove = useVault((state) => state.resolveMove);
  const addManualLink = useVault((state) => state.addManualLink);
  const reset = useVault((state) => state.reset);
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const [name, setName] = useState("");
  const [renameError, setRenameError] = useState("");
  const [kind, setKind] = useState<ManualKind>("referencia");
  const [query, setQuery] = useState("");
  const [linkError, setLinkError] = useState("");
  const [linking, setLinking] = useState(false);
  const [shared, setShared] = useState<Awaited<ReturnType<typeof sharedCandidates>>>([]);
  const openTree = useSharedView((state) => state.tree);

  useEffect(() => {
    if (dialog?.type === "portfolio") setName("");
    if (dialog?.type === "shared-portfolio") {
      setName("");
      setRenameError("");
    }
    if (dialog?.type === "rename-document") {
      setName(useVault.getState().documents.find((item) => item.id === dialog.id)?.title ?? "");
      setRenameError("");
    }
    if (dialog?.type === "rename-portfolio") {
      setName(useVault.getState().portfolios.find((item) => item.id === dialog.id)?.name ?? "");
      setRenameError("");
    }
    if (dialog?.type === "link") {
      setKind("referencia");
      setQuery("");
      setLinkError("");
      setLinking(false);
      // Workspace link targets belong to that workspace; personal targets may also include shared items.
      setShared([]);
      if (!dialog.shareId) void sharedCandidates().then(setShared);
    }
  }, [dialog]);

  /** Owned notes, files and portfolios plus shared targets. */
  const candidates = useMemo(() => {
    if (dialog?.type !== "link") return [];
    const needle = query.trim().toLowerCase();
    if (dialog.shareId) {
      const tree = openTree?.share.id === dialog.shareId ? openTree : null;
      const here: LinkCandidate[] = [
        ...(tree?.documents ?? []).map((document) => ({
          key: document.id,
          targetId: document.id,
          title: document.title,
          detail: document.kind === "file" ? t("archivo") : t("nota"),
        })),
        ...(tree?.portfolios ?? []).map((portfolio) => ({
          key: `p:${portfolio.id}`,
          targetId: portfolio.id,
          target: "portfolio" as const,
          title: portfolio.name,
          detail: t("portafolio"),
        })),
      ];
      return here
        .filter((item) => item.targetId !== dialog.sourceId)
        .filter((item) => !needle || item.title.toLowerCase().includes(needle))
        .slice(0, 40);
    }
    const all: LinkCandidate[] = [
      ...documents.map((document) => ({
        key: document.id,
        targetId: document.id,
        title: document.title,
        detail: document.kind === "file" ? t("archivo") : t("nota"),
      })),
      ...portfolios.map((portfolio) => ({
        key: `p:${portfolio.id}`,
        targetId: portfolio.id,
        target: "portfolio" as const,
        title: portfolio.name,
        detail: t("portafolio"),
      })),
      ...shared.map((item) => ({
        key: `s:${item.shareId}:${item.targetId}`,
        targetId: item.targetId,
        target: item.target,
        shareId: item.shareId,
        title: item.title,
        detail: `${item.kind === "portfolio" ? t("portafolio") : item.kind === "file" ? t("archivo") : t("nota")} · ${item.ownerName}`,
      })),
    ];
    return all
      .filter((item) => item.targetId !== dialog.sourceId)
      .filter((item) => !needle || item.title.toLowerCase().includes(needle))
      .slice(0, 12);
  }, [dialog, documents, portfolios, shared, query, openTree]);

  if (!dialog) return null;

  if (dialog.type === "signatures") {
    if (!pluginEnabled("firmas")) return null;
    return (
      <SignatureDialog
        docId={dialog.docId}
        shareId={dialog.shareId}
        onClose={() => setDialog(null)}
      />
    );
  }

  if (dialog.type === "share") {
    return (
      <ShareDialog
        kind={dialog.kind}
        id={dialog.id}
        via={dialog.shareId}
        name={dialog.name}
        onClose={() => setDialog(null)}
      />
    );
  }

  if (dialog.type === "transfer")
    return <TransferDialog keys={dialog.keys} onClose={() => setDialog(null)} />;

  if (dialog.type === "to-workspace")
    return (
      <ToWorkspaceDialog keys={dialog.keys} start={dialog.start} onClose={() => setDialog(null)} />
    );

  if (dialog.type === "shared-portfolio") {
    return (
      <Modal title={t("Nuevo portafolio")} onClose={() => setDialog(null)}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const clean = name.trim();
            if (!clean) return;
            void newSharedPortfolio(dialog.shareId, dialog.parentId, clean).then((error) => {
              if (error) setRenameError(error);
              else setDialog(null);
            });
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            aria-label={t("Nombre del portafolio")}
            className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
          />
          {renameError ? <p className="mt-2 text-sm text-danger">{t(renameError)}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
            <Primary type="submit">{t("Crear")}</Primary>
          </div>
        </form>
      </Modal>
    );
  }

  if (dialog.type === "space") {
    return (
      <SpaceDialog
        portfolioId={dialog.portfolioId}
        shareId={dialog.shareId}
        onClose={() => setDialog(null)}
      />
    );
  }

  if (dialog.type === "document-access") {
    return (
      <DocumentAccessDialog
        docId={dialog.docId}
        shareId={dialog.shareId}
        onClose={() => setDialog(null)}
      />
    );
  }

  if (dialog.type === "git") {
    return <GitDialog portfolioId={dialog.portfolioId} onClose={() => setDialog(null)} />;
  }

  if (dialog.type === "portfolio") {
    const parent = portfolios.find((item) => item.id === dialog.parentId);
    return (
      <Modal title={t("Nuevo portafolio")} onClose={() => setDialog(null)}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            createPortfolio(dialog.parentId, name);
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={parent ? t("Dentro de {0}", { 0: parent.name }) : t("Nombre")}
            className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
          />
          <div className="mt-4 flex justify-end gap-2">
            <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
            <Primary type="submit">{t("Crear")}</Primary>
          </div>
        </form>
      </Modal>
    );
  }

  if (dialog.type === "properties") {
    const close = () => setDialog(null);
    return dialog.shareId ? (
      <SharedPropertiesDialog
        shareId={dialog.shareId}
        kind={dialog.kind}
        id={dialog.id}
        onClose={close}
      />
    ) : (
      <PropertiesDialog kind={dialog.kind} id={dialog.id} onClose={close} />
    );
  }

  if (dialog.type === "rename-document" || dialog.type === "rename-portfolio") {
    const current =
      dialog.type === "rename-document"
        ? documents.find((item) => item.id === dialog.id)?.title
        : portfolios.find((item) => item.id === dialog.id)?.name;
    return (
      <Modal title={t("Renombrar")} onClose={() => setDialog(null)}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) {
              setRenameError(t("Escribe un nombre."));
              return;
            }
            const ok =
              dialog.type === "rename-document"
                ? rename(dialog.id, name)
                : renamePortfolio(dialog.id, name);
            if (!ok) {
              setRenameError(t("Ese nombre ya está en este lugar."));
              setName(current ?? "");
              return;
            }
            setDialog(null);
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setRenameError("");
            }}
            aria-label={t("Nombre")}
            className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
          />
          {renameError ? <p className="mt-2 text-xs text-danger">{t(renameError)}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
            <Primary type="submit">{t("Guardar")}</Primary>
          </div>
        </form>
      </Modal>
    );
  }

  if (dialog.type === "move-conflict") {
    const source = documents.find((item) => item.id === dialog.id);
    const place =
      portfolios.find((item) => item.id === dialog.portfolioId)?.name ?? t("Carpeta Personal");
    return (
      <Modal title={t("Mismo nombre")} onClose={() => setDialog(null)}>
        <p className="text-sm text-muted">
          {t(
            "Ya hay un «{0}» en {1}. Reemplazar borra el que ya estaba. Renombrar mueve este con otro nombre.",
            {
              0: source?.title ?? t("documento"),
              1: place,
            },
          )}
        </p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
          <Primary type="button" onClick={() => resolveMove("rename")}>
            {t("Renombrar")}
          </Primary>
          <Danger onClick={() => resolveMove("replace")}>{t("Reemplazar")}</Danger>
        </div>
      </Modal>
    );
  }

  if (dialog.type === "delete-document") {
    const document = documents.find((item) => item.id === dialog.id);
    return (
      <Modal title={t("Eliminar documento")} onClose={() => setDialog(null)}>
        <p className="text-sm text-muted">
          {t("«{0}» irá a la papelera.", { 0: document?.title ?? t("Este documento") })}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
          <Danger onClick={() => deleteDocument(dialog.id)}>{t("Eliminar")}</Danger>
        </div>
      </Modal>
    );
  }

  if (dialog.type === "delete-portfolio") {
    const portfolio = portfolios.find((item) => item.id === dialog.id);
    const shareId = dialog.shareId;
    return (
      <Modal title={t("Eliminar portafolio")} onClose={() => setDialog(null)}>
        <p className="text-sm text-muted">
          {t("«{0}» y todo lo que contiene irán a la papelera.", {
            0: dialog.name ?? portfolio?.name ?? t("Este portafolio"),
          })}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
          <Danger
            onClick={() => {
              if (!shareId) return deletePortfolio(dialog.id);
              setDialog(null);
              void deletePortfolioFromShared(shareId, dialog.id).then(report);
            }}
          >
            {t("Eliminar portafolio")}
          </Danger>
        </div>
      </Modal>
    );
  }

  if (dialog.type === "delete-many") {
    const folders = dialog.keys.filter((key) => key.startsWith("port:")).length;
    const docs = dialog.keys.length - folders;
    const parts = [
      folders ? (folders === 1 ? t("1 portafolio") : t("{n} portafolios", { n: folders })) : "",
      docs ? (docs === 1 ? t("1 documento") : t("{n} documentos", { n: docs })) : "",
    ].filter(Boolean);
    return (
      <Modal
        title={t("Eliminar {n} elementos", { n: dialog.keys.length })}
        onClose={() => setDialog(null)}
      >
        <p className="text-sm text-muted">
          {t("{0} irán a la papelera (los portafolios, con todo lo que contienen).", {
            0: parts.join(t(" y ")),
          })}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
          <Danger onClick={() => useVault.getState().deleteMany(dialog.keys)}>
            {t("Eliminar")}
          </Danger>
        </div>
      </Modal>
    );
  }

  if (dialog.type === "link") {
    return (
      <Modal title={t("Vincular")} onClose={() => setDialog(null)}>
        {dialog.anchor ? (
          <p className="mb-3 rounded-md bg-inset px-3 py-2 text-sm">
            «{dialog.anchor.exact}»
            <span className="text-faint">
              {" · "}
              {t("pág. {0}", { 0: dialog.anchor.page })}
            </span>
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <KindButton
            active={kind === "referencia"}
            label={t("Referencia")}
            onClick={() => setKind("referencia")}
          />
          <KindButton
            active={kind === "llama"}
            label={t("Invoca")}
            onClick={() => setKind("llama")}
          />
        </div>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Buscar destino")}
          className="mt-3 h-11 w-full rounded-md border border-line bg-inset px-3 text-sm outline-none"
        />
        <ul className="mt-2 max-h-56 overflow-y-auto">
          {candidates.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                disabled={linking}
                onClick={() => {
                  if (!dialog.shareId) {
                    addManualLink(dialog.sourceId, item.targetId, kind, dialog.anchor, {
                      target: item.target,
                      shareId: item.shareId,
                    });
                    return;
                  }
                  setLinking(true);
                  setLinkError("");
                  void commitSharedLink(dialog.shareId, dialog.sourceId, {
                    add: {
                      targetId: item.targetId,
                      kind,
                      ...(item.target ? { target: item.target } : {}),
                      ...(dialog.anchor ? { anchor: dialog.anchor } : {}),
                    },
                  }).then((error) => {
                    if (error) {
                      setLinkError(error);
                      setLinking(false);
                      return;
                    }
                    setDialog(null);
                  });
                }}
                className="flex h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-elevated disabled:opacity-50"
              >
                <span className="truncate">{item.title}</span>
                <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-faint">
                  {item.detail}
                </span>
              </button>
            </li>
          ))}
          {candidates.length === 0 ? (
            <li className="px-2 py-3 text-sm text-faint">{t("No hay destinos.")}</li>
          ) : null}
        </ul>
        {linkError ? <p className="mt-2 text-sm text-danger">{t(linkError)}</p> : null}
      </Modal>
    );
  }

  if (dialog.type === "upload-error") {
    return (
      <Modal title={t(dialog.title ?? "No se pudo subir")} onClose={() => setDialog(null)}>
        <p className="whitespace-pre-line text-sm text-muted">{t(dialog.message)}</p>
        <div className="mt-4 flex justify-end">
          <Primary onClick={() => setDialog(null)}>{t("Entendido")}</Primary>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t("Restaurar el ejemplo")} onClose={() => setDialog(null)}>
      <p className="text-sm text-muted">
        {t(
          "Esto sustituye la bóveda actual por los portafolios de ejemplo, incluido Inicio. Lo que hayas escrito aquí se pierde.",
        )}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Ghost onClick={() => setDialog(null)}>{t("Cancelar")}</Ghost>
        <Danger onClick={reset}>{t("Restaurar")}</Danger>
      </div>
    </Modal>
  );
}

function KindButton({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-11 rounded-md text-sm ${active ? "bg-accent text-accent-fg" : "bg-inset text-muted hover:text-fg"}`}
    >
      {label}
    </button>
  );
}

function Ghost({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
    >
      {children}
    </button>
  );
}

function Primary({
  children,
  type = "button",
  onClick,
}: {
  children: ReactNode;
  type?: "button" | "submit";
  onClick?: () => void;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
    >
      {children}
    </button>
  );
}

function Danger({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-11 rounded-md bg-danger px-4 text-sm font-medium text-accent-fg"
    >
      {children}
    </button>
  );
}

/** A document window: the document, and its details pane inside the same window. */
function WindowDetails({
  subject,
  children,
  onOpenNote,
  onInspect,
  holdGraph,
  onFilter,
}: {
  subject: "own" | "shared";
  children: ReactNode;
  onOpenNote: (id: string) => void;
  onInspect: (id: string) => void;
  holdGraph: boolean;
  onFilter: () => void;
}) {
  const details = useDesktopView((state) => state.details);
  // A narrow window has no room beside the document: its details open over it.
  const [over, setOver] = useState(false);
  return (
    <div className="group/details @container relative flex h-full min-h-0">
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
      {over ? (
        <div
          data-ui="window-details-over"
          className="absolute inset-y-0 right-0 z-30 w-80 max-w-full border-l border-line bg-surface shadow-2xl @3xl:hidden"
        >
          <ContextPane
            subject={subject}
            onOpenNote={onOpenNote}
            onInspect={onInspect}
            holdGraph={holdGraph}
            onFilter={onFilter}
            onCollapse={() => setOver(false)}
          />
        </div>
      ) : (
        <button
          type="button"
          data-ui="window-details-open"
          aria-label={t("Detalles")}
          title={t("Detalles")}
          onClick={() => setOver(true)}
          // Office and drawings keep buttons of their own in that corner: there it is a tab on the edge.
          className={`absolute right-3 bottom-3 z-20 grid size-10 place-items-center rounded-full border border-line bg-surface text-muted shadow-lg hover:text-fg @3xl:hidden ${[
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:top-1/2",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:right-0",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:bottom-auto",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:h-12",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:w-7",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:-translate-y-1/2",
            "group-has-[[data-ui=office],[data-ui=drawing]]/details:rounded-r-none",
          ].join(" ")}`}
        >
          <PanelRight className="size-4" />
        </button>
      )}
      <div data-ui="window-details" className="hidden h-full @3xl:block">
        {details ? (
          <ContextPane
            subject={subject}
            onOpenNote={onOpenNote}
            onInspect={onInspect}
            holdGraph={holdGraph}
            onFilter={onFilter}
            onCollapse={() => useDesktopView.getState().setDetails(false)}
          />
        ) : (
          <ContextRail onExpand={() => useDesktopView.getState().setDetails(true)} />
        )}
      </div>
    </div>
  );
}

/** The graph of a shared portfolio or workspace: picking a node opens its document in a window. */
function SharedGraph({ shareId }: { shareId: string }) {
  const tree = useShareTree(shareId);
  const sharedDoc = useSharedView((state) =>
    state.tree?.share.id === shareId ? state.docId : null,
  );
  if (tree === "missing")
    return (
      <p className="p-6 text-center text-sm text-faint">{t("No se pudo abrir lo compartido.")}</p>
    );
  if (!tree) return <p className="p-6 text-center text-sm text-faint">{t("Cargando…")}</p>;
  const openDoc = (id: string) =>
    useDesktopWindows.getState().open({ kind: "shared-doc", shareId, docId: id });
  return (
    <GraphView
      onOpenNote={openDoc}
      source={{
        name: tree.share.title,
        documents: asDocuments(orderDocuments(tree)),
        portfolios: tree.portfolios,
        activeId: sharedDoc,
        onSelect: () => undefined,
        scope: { shareId },
        version: treeVersion(tree),
      }}
    />
  );
}
