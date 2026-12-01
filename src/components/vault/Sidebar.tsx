import {
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  File,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  House,
  Pin,
  Search,
  Sheet,
  Mail,
  Trash2,
  X,
} from "lucide-react";
import { isTableName } from "@/domain/vault/table";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from "react";
import { extractTags } from "@/domain/vault/links";
import { buildForest, type PortfolioNode } from "@/domain/vault/portfolios";
import type { Document } from "@/domain/vault/types";
import { useUploads } from "@/app/files";
import { usePermissions } from "@/app/permissions";
import { useTableIndex } from "@/app/table-index";
import { useDirectoryPick } from "@/app/directory-pick";
import { useVault } from "@/app/vault/store";
import { PERMISSION } from "@/domain/permissions";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import { useRowMenu, type RowMenuTarget } from "./RowMenu";
import { SharedSection } from "./SharedSection";
import { useSharedView } from "@/app/shared-view";
import { useTrashView } from "@/app/trash-view";
import { useMailAvailable } from "@/app/mail/available";
import { Link } from "@tanstack/react-router";
import { VisibilityMark } from "./visibility";
import { t } from "@/app/i18n";

const PERSONAL_KEY = "grafito.sidebar.personal-open";
const PAD = ["pl-1", "pl-5", "pl-9", "pl-12"] as const;
const DOC_MIME = "application/x-grafito-document";
const PORT_MIME = "application/x-grafito-portfolio";
/** JSON selection keys for dragging multiple Ctrl/Shift-selected items. */
const MANY_MIME = "application/x-grafito-many";

type PickKey = `doc:${string}` | `port:${string}`;

/**
 * Directory multiselection via Ctrl/Cmd or Shift. onPick returns true for selection-only clicks
 * that must not open content.
 */
const PickContext = createContext<{
  picked: Set<string>;
  onPick: (event: MouseEvent, key: PickKey) => boolean;
}>({
  picked: new Set(),
  onPick: () => false,
});

function isVaultDrag(data: DataTransfer): boolean {
  const types = [...data.types];
  return (
    types.includes(DOC_MIME) ||
    types.includes(PORT_MIME) ||
    types.includes(MANY_MIME) ||
    types.includes("text/plain")
  );
}

function readMany(data: DataTransfer): { kind: "document" | "portfolio"; id: string }[] | null {
  try {
    const keys = JSON.parse(data.getData(MANY_MIME) || "null") as string[] | null;
    if (!Array.isArray(keys)) return null;
    return keys.flatMap((key): { kind: "document" | "portfolio"; id: string }[] =>
      key.startsWith("doc:")
        ? [{ kind: "document" as const, id: key.slice(4) }]
        : key.startsWith("port:")
          ? [{ kind: "portfolio" as const, id: key.slice(5) }]
          : [],
    );
  } catch {
    return null;
  }
}

function readDrag(data: DataTransfer): { kind: "document" | "portfolio"; id: string } | null {
  const portfolio = data.getData(PORT_MIME);
  if (portfolio) return { kind: "portfolio", id: portfolio };
  const document = data.getData(DOC_MIME);
  if (document) return { kind: "document", id: document };
  const plain = data.getData("text/plain");
  if (plain.startsWith("port:")) return { kind: "portfolio", id: plain.slice(5) };
  if (plain.startsWith("doc:")) return { kind: "document", id: plain.slice(4) };
  return null;
}

export function Sidebar({
  onOpenNote,
  onInspect,
  onHome,
  onCollapse,
  onOpenShared,
  onOpenTrash,
  onOpenPortfolio,
  holdGraph,
}: {
  onOpenNote: (id: string) => void;
  onOpenShared: () => void;
  onOpenTrash: () => void;
  /** Open a portfolio page in the main area. */
  onOpenPortfolio: (id: string) => void;
  onInspect: (id: string) => void;
  onHome: () => void;
  onCollapse?: () => void;
  holdGraph: boolean;
}) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const activeId = useVault((state) => state.activeId);
  const query = useVault((state) => state.query);
  const tag = useVault((state) => state.tag);
  const selectedId = useVault((state) => state.selectedPortfolioId);
  const can = usePermissions();
  const canManagePortfolios = can(PERMISSION.portfoliosManage);
  const canUpload = can(PERMISSION.filesUpload);
  const canImport = can(PERMISSION.notesCreate);
  const rootPicked = useVault((state) => state.rootPicked);
  // Highlight a folder only when it was the last selected item; see folderPicked.
  const folderPicked = useVault((state) => state.folderPicked);
  const trashShown = useTrashView((state) => state.open);
  // Do not highlight personal entries while trash or shared content is open.
  const elsewhere = useSharedView((state) => state.tree !== null) || trashShown;
  const rootLit = selectedId === null && rootPicked && folderPicked && !elsewhere;
  // Highlight one row: the last-picked folder or the open document.
  const litId = folderPicked || elsewhere ? null : activeId;
  const trashOpen = useTrashView((state) => state.open);
  const mail = useMailAvailable();
  // The personal tree folds like «Compartidos conmigo»; open unless the person folded it.
  const [personalOpen, setPersonalOpen] = useState(() => {
    try {
      return localStorage.getItem(PERSONAL_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const togglePersonal = () =>
    setPersonalOpen((value) => {
      try {
        localStorage.setItem(PERSONAL_KEY, value ? "0" : "1");
      } catch {
        /* Optional preference. */
      }
      return !value;
    });
  const collapsed = useVault((state) => state.collapsed);
  const setQuery = useVault((state) => state.setQuery);
  const setTag = useVault((state) => state.setTag);
  const setActive = useVault((state) => state.setActive);
  const setSelectedPortfolio = useVault((state) => state.setSelectedPortfolio);
  const toggleCollapsed = useVault((state) => state.toggleCollapsed);
  const setDialog = useVault((state) => state.setDialog);
  const moveDocument = useVault((state) => state.moveDocument);
  const movePortfolio = useVault((state) => state.movePortfolio);
  const moveMany = useVault((state) => state.moveMany);
  const [dropOver, setDropOver] = useState<string | null>(null);
  const picked = useDirectoryPick((state) => state.picked);
  const setPicked = useDirectoryPick((state) => state.setPicked);
  const anchor = useDirectoryPick((state) => state.anchor);
  const setAnchor = useDirectoryPick((state) => state.setAnchor);
  const scrolled = useRef<string | null>(null);

  // Esc clears selection; Delete or macOS Backspace requests deletion.
  useEffect(() => {
    if (picked.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Delete" || (event.key === "Backspace" && event.metaKey)) {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest("input, textarea, select, [contenteditable='true']")
        )
          return;
        if (useVault.getState().dialog) return;
        event.preventDefault();
        setDialog({ type: "delete-many", keys: picked });
        return;
      }
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setPicked([]);
      setAnchor(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picked, setDialog, setPicked, setAnchor]);

  // Remove deleted or externally removed items from selection.
  useEffect(() => {
    if (picked.length === 0) return;
    const alive = (key: string) =>
      key.startsWith("doc:")
        ? documents.some((document) => document.id === key.slice(4))
        : portfolios.some((portfolio) => portfolio.id === key.slice(5));
    if (picked.every(alive)) return;
    setPicked((current) => current.filter(alive));
  }, [picked, documents, portfolios, setPicked]);

  const onPick = (event: MouseEvent, key: PickKey): boolean => {
    const toggle = event.ctrlKey || event.metaKey;
    if (!toggle && !event.shiftKey) {
      if (picked.length) setPicked([]);
      setAnchor(key);
      return false;
    }
    event.preventDefault();
    if (event.shiftKey && anchor) {
      // Select ranges in visible order, keeping documents/files separate from portfolios so crossing a folder does not select its whole subtree. Ctrl-click allows mixed selection.
      const kind = anchor.slice(0, anchor.indexOf(":") + 1);
      const order = [...document.querySelectorAll<HTMLElement>("[data-ui='sidebar'] [data-pick]")]
        .map((element) => element.dataset.pick!)
        .filter((item) => item.startsWith(kind) || item === key);
      const from = order.indexOf(anchor);
      const to = order.indexOf(key);
      if (from >= 0 && to >= 0) {
        const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
        setPicked((current) => [...new Set([...(toggle ? current : []), ...range])]);
        return true;
      }
    }
    setPicked((current) => {
      // The first Ctrl-click also includes the previously selected row.
      const base = current.length === 0 && anchor && anchor !== key ? [anchor] : current;
      return base.includes(key) ? base.filter((item) => item !== key) : [...base, key];
    });
    setAnchor(key);
    return true;
  };
  const {
    openMenu: showMenu,
    closeMenu,
    element: menuElement,
  } = useRowMenu(onOpenNote, (target) => {
    useDirectoryPick
      .getState()
      .add(target.kind === "document" ? `doc:${target.id}` : `port:${target.id}`);
  });

  const tableText = useTableIndex((state) => state.text);
  const filtered = documents.filter((document) => {
    if (tag && document.kind === "markdown") {
      if (!extractTags(document.content).some((item) => item.toLowerCase() === tag.toLowerCase()))
        return false;
    } else if (tag) return false;
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return (
      document.title.toLowerCase().includes(needle) ||
      document.file?.name.toLowerCase().includes(needle) ||
      document.content.toLowerCase().includes(needle) ||
      (tableText[document.id] ?? "").toLowerCase().includes(needle)
    );
  });
  const searching = query.trim().length > 0 || Boolean(tag);
  // Reveal the opened document or portfolio row after expanding ancestors.
  const revealKey = elsewhere
    ? null
    : litId
      ? `doc:${litId}`
      : folderPicked && selectedId
        ? `port:${selectedId}`
        : null;
  useEffect(() => {
    if (!revealKey || scrolled.current === revealKey) return;
    const row = document.querySelector(
      `[data-ui="sidebar"] [data-pick="${CSS.escape(revealKey)}"]`,
    );
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    scrolled.current = revealKey;
  }, [revealKey, collapsed]);
  const forest = buildForest(portfolios, documents);

  const open = (id: string) => {
    const document = documents.find((item) => item.id === id);
    if (document?.portfolioId === null) setSelectedPortfolio(null);
    if (holdGraph) onInspect(id);
    else {
      setActive(id);
      onOpenNote(id);
    }
    closeMenu();
  };

  const openContent = (id: string) => {
    const document = documents.find((item) => item.id === id);
    if (document?.portfolioId === null) setSelectedPortfolio(null);
    setActive(id);
    onOpenNote(id);
    closeMenu();
  };

  const openMenu = (event: MouseEvent, next: { x: number; y: number } & RowMenuTarget) => {
    // Context actions on a selected row apply to all selected rows.
    const key =
      next.kind === "document"
        ? `doc:${next.id}`
        : next.kind === "portfolio"
          ? `port:${next.id}`
          : null;
    showMenu(
      event,
      key && picked.length > 1 && picked.includes(key) ? { ...next, many: picked } : next,
    );
  };

  const acceptDrop = (event: DragEvent, key: string) => {
    const external = isExternalFileDrag(event.dataTransfer) && (canUpload || canImport);
    const internal = isVaultDrag(event.dataTransfer) && canManagePortfolios;
    if (!external && (searching || !internal)) return;
    if (
      key === "root" &&
      (event.target as HTMLElement).closest("[data-drop-portfolio], [data-drop-share]")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = external ? "copy" : "move";
    if (dropOver !== key) setDropOver(key);
  };

  const takeExternal = (data: DataTransfer, portfolioId: string | null) => {
    void readDroppedEntries(data).then((files) => {
      if (droppedNothing(files)) return;
      void ingestExternalFiles(files, portfolioId);
    });
  };

  const takeDrop = (event: DragEvent, portfolioId: string | null) => {
    const external = isExternalFileDrag(event.dataTransfer) && (canUpload || canImport);
    const internal = isVaultDrag(event.dataTransfer) && canManagePortfolios;
    if (!external && (searching || !internal)) return;
    if (
      portfolioId === null &&
      (event.target as HTMLElement).closest("[data-drop-portfolio], [data-drop-share]")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setDropOver(null);
    // Folder drops may provide entries without files; do not require a file list.
    if (external) {
      takeExternal(event.dataTransfer, portfolioId);
      return;
    }
    const many = readMany(event.dataTransfer);
    if (many && many.length > 0) {
      const skipped = moveMany(many, portfolioId);
      // Clear the anchor after selection ends so the next Ctrl-click starts fresh.
      setPicked([]);
      setAnchor(null);
      if (skipped.length > 0) {
        setDialog({
          type: "upload-error",
          title: "No se movieron todos",
          message: t("Ya hay un documento con ese nombre en el destino: {0}.", {
            0: skipped.join(", "),
          }),
        });
      }
      return;
    }
    const payload = readDrag(event.dataTransfer);
    if (!payload) return;
    if (payload.kind === "portfolio") movePortfolio(payload.id, portfolioId);
    else moveDocument(payload.id, portfolioId);
  };

  /** Dragging a selected row drags the whole selection. */
  const dragMany = (event: DragEvent, key: string): boolean => {
    if (picked.length < 2 || !picked.includes(key)) return false;
    event.dataTransfer.setData(MANY_MIME, JSON.stringify(picked));
    event.dataTransfer.setData("text/plain", `many:${picked.length}`);
    event.dataTransfer.effectAllowed = "move";
    event.stopPropagation();
    return true;
  };

  const startDrag = (event: DragEvent, id: string) => {
    if (dragMany(event, `doc:${id}`)) return;
    event.dataTransfer.setData(DOC_MIME, id);
    event.dataTransfer.setData("text/plain", `doc:${id}`);
    event.dataTransfer.effectAllowed = "move";
    event.stopPropagation();
  };

  const startPortfolioDrag = (event: DragEvent, id: string) => {
    if (dragMany(event, `port:${id}`)) return;
    event.dataTransfer.setData(PORT_MIME, id);
    event.dataTransfer.setData("text/plain", `port:${id}`);
    event.dataTransfer.effectAllowed = "move";
    event.stopPropagation();
  };

  return (
    <PickContext.Provider value={{ picked: new Set(picked), onPick }}>
      <aside
        data-ui="sidebar"
        className="flex h-full min-h-0 w-full flex-col bg-surface md:w-72 md:border-r md:border-line"
        // Normal clicks elsewhere in the directory clear multiselection. Expansion arrows preserve it while browsing; rows handle selection through onPick.
        onClickCapture={(event) => {
          if (picked.length === 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const target = event.target as HTMLElement;
          if (target.closest("[data-pick], [data-keep-pick], [data-ui='selection']")) return;
          setPicked([]);
          setAnchor(null);
        }}
        onDragOver={(event) => {
          if (!(canUpload || canImport) || !isExternalFileDrag(event.dataTransfer)) return;
          if (
            (event.target as HTMLElement).closest(
              "[data-drop-portfolio], [data-drop-share], [data-drop-root]",
            )
          )
            return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(event) => {
          if (!(canUpload || canImport) || !isExternalFileDrag(event.dataTransfer)) return;
          if (
            (event.target as HTMLElement).closest(
              "[data-drop-portfolio], [data-drop-share], [data-drop-root]",
            )
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          setDropOver(null);
          takeExternal(event.dataTransfer, selectedId);
        }}
      >
        <div className="flex items-center gap-2 px-2 pt-2">
          <label
            data-field
            className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md bg-inset px-3 text-sm text-muted"
          >
            <Search className="size-4 shrink-0" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Filtrar")}
              className="min-w-0 flex-1 bg-transparent pl-1 text-fg outline-none placeholder:text-faint"
            />
            {query ? (
              <button
                type="button"
                aria-label={t("Limpiar filtro")}
                onClick={() => setQuery("")}
                className="text-faint hover:text-fg"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </label>
          {canManagePortfolios ? (
            <button
              type="button"
              aria-label={t("Nuevo portafolio")}
              onClick={() => setDialog({ type: "portfolio", parentId: selectedId })}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-muted hover:text-fg"
            >
              <FolderPlus className="size-4" />
            </button>
          ) : null}
          {onCollapse ? (
            <button
              type="button"
              aria-label={t("Plegar el directorio")}
              title={t("Plegar el directorio")}
              onClick={onCollapse}
              className="grid h-11 w-7 shrink-0 place-items-center rounded-md text-faint hover:text-fg"
            >
              <ChevronsLeft className="size-4" />
            </button>
          ) : null}
        </div>

        {tag ? (
          <div className="px-3 pt-2">
            <button
              type="button"
              onClick={() => setTag(null)}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-elevated px-3 text-xs text-accent"
            >
              #{tag}
              <X className="size-3" />
            </button>
          </div>
        ) : null}

        <div
          className="mt-1 min-h-0 flex-1 overflow-y-auto px-1.5 pb-2"
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropOver(null);
          }}
          onContextMenu={(event) => {
            if ((event.target as HTMLElement).closest("button")) return;
            openMenu(event, { x: event.clientX, y: event.clientY, kind: "root" });
          }}
        >
          {searching ? (
            filtered.length === 0 ? (
              <p className="px-3 py-8 text-center text-sm text-faint">{t("Nada coincide.")}</p>
            ) : (
              <ul>
                {filtered.map((document) => (
                  <li key={document.id}>
                    <DocButton
                      document={document}
                      active={document.id === litId}
                      depth={0}
                      onOpen={open}
                      onOpenContent={openContent}
                      onDragStart={startDrag}
                      onContextMenu={(event, id) =>
                        openMenu(event, {
                          x: event.clientX,
                          y: event.clientY,
                          kind: "document",
                          id,
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            )
          ) : (
            <div
              data-drop-root
              className="flex min-h-full flex-col"
              onDragOver={(event) => acceptDrop(event, "root")}
              onDrop={(event) => takeDrop(event, null)}
            >
              {/* Drawn as «Compartidos conmigo»: one row, one hover; the arrow at its end folds. */}
              <div
                data-ui="personal-row"
                // The design's whole-row hover (design-modern.css), the same as «Compartidos conmigo».
                data-row=""
                onClick={onHome}
                onContextMenu={(event) =>
                  openMenu(event, { x: event.clientX, y: event.clientY, kind: "root" })
                }
                onDragOver={(event) => acceptDrop(event, "root")}
                onDrop={(event) => takeDrop(event, null)}
                className={`flex h-10 w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm ${
                  dropOver === "root"
                    ? "bg-accent/15 text-fg ring-1 ring-accent"
                    : rootLit
                      ? "bg-inset text-fg"
                      : "text-muted hover:bg-elevated hover:text-fg"
                }`}
              >
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onHome();
                  }}
                  className="flex min-w-0 items-center gap-2 text-left"
                >
                  <House className={`size-4 shrink-0 ${rootLit ? "text-accent" : "text-faint"}`} />
                  <span className="truncate font-medium">
                    {dropOver === "root"
                      ? t("Soltar en la Carpeta Personal")
                      : t("Carpeta Personal")}
                  </span>
                </button>
                <button
                  type="button"
                  data-ui="personal-fold"
                  aria-expanded={personalOpen}
                  aria-label={
                    personalOpen
                      ? t("Plegar la Carpeta Personal")
                      : t("Desplegar la Carpeta Personal")
                  }
                  title={
                    personalOpen
                      ? t("Plegar la Carpeta Personal")
                      : t("Desplegar la Carpeta Personal")
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    togglePersonal();
                  }}
                  className="-mr-1 ml-auto grid size-6 shrink-0 place-items-center text-faint"
                >
                  <ChevronRight
                    className={`size-3.5 shrink-0 transition-transform ${personalOpen ? "rotate-90" : ""}`}
                  />
                </button>
              </div>
              {personalOpen || query.trim() ? (
                <>
                  {forest.roots.map((node) => (
                    <PortfolioBranch
                      key={node.portfolio.id}
                      node={node}
                      depth={0}
                      activeId={litId}
                      selectedId={folderPicked && !elsewhere ? selectedId : null}
                      collapsed={collapsed}
                      dropOver={dropOver}
                      onOpen={open}
                      onOpenContent={openContent}
                      onSelect={holdGraph ? setSelectedPortfolio : onOpenPortfolio}
                      onToggle={toggleCollapsed}
                      onDragOver={acceptDrop}
                      onDrop={takeDrop}
                      onDragStart={startDrag}
                      onPortfolioDragStart={startPortfolioDrag}
                      onDocumentMenu={(event, id) =>
                        openMenu(event, {
                          x: event.clientX,
                          y: event.clientY,
                          kind: "document",
                          id,
                        })
                      }
                      onPortfolioMenu={(event, id) =>
                        openMenu(event, {
                          x: event.clientX,
                          y: event.clientY,
                          kind: "portfolio",
                          id,
                        })
                      }
                    />
                  ))}
                  <GroupedDocs
                    documents={forest.loose}
                    scope="root"
                    activeId={litId}
                    depth={0}
                    collapsed={collapsed}
                    onOpen={open}
                    onOpenContent={openContent}
                    onDragStart={startDrag}
                    onToggle={toggleCollapsed}
                    onContextMenu={(event, id) =>
                      openMenu(event, { x: event.clientX, y: event.clientY, kind: "document", id })
                    }
                  />
                </>
              ) : null}
              <SharedSection workspaces onOpen={onOpenShared} />
              <SharedSection onOpen={onOpenShared} />
              {mail ? (
                <Link
                  to="/mail"
                  data-ui="mail-entry"
                  className="mt-1 flex h-10 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm text-muted hover:bg-elevated hover:text-fg"
                >
                  <Mail className="size-4 shrink-0 text-faint" />
                  <span className="truncate font-medium">{t("Correo electrónico")}</span>
                </Link>
              ) : null}
              <button
                type="button"
                onClick={onOpenTrash}
                className={`mt-1 flex h-10 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm ${
                  trashOpen ? "bg-inset text-fg" : "text-muted hover:bg-elevated hover:text-fg"
                }`}
              >
                <Trash2 className={`size-4 shrink-0 ${trashOpen ? "text-accent" : "text-faint"}`} />
                <span className="truncate font-medium">{t("Papelera")}</span>
              </button>
              <div className="min-h-16 flex-1" />
            </div>
          )}
        </div>

        {picked.length > 0 ? (
          <div
            data-ui="selection"
            className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs text-muted"
          >
            <span className="min-w-0 flex-1 truncate">
              {t("{n} seleccionados", { n: picked.length })}
            </span>
            <button
              type="button"
              aria-label={t("Quitar selección")}
              title={t("Quitar selección")}
              onClick={() => {
                setPicked([]);
                setAnchor(null);
              }}
              className="grid size-7 place-items-center rounded text-faint hover:bg-elevated hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}
        <UploadProgress />
        {menuElement}
      </aside>
    </PickContext.Provider>
  );
}

/** Notes and files sorted together by name through buildForest. */
function GroupedDocs({
  documents,
  activeId,
  depth,
  onOpen,
  onOpenContent,
  onDragStart,
  onContextMenu,
}: {
  documents: Document[];
  scope: string;
  activeId: string | null;
  depth: number;
  collapsed: Record<string, boolean>;
  onOpen: (id: string) => void;
  onOpenContent: (id: string) => void;
  onDragStart: (event: DragEvent, id: string) => void;
  onToggle: (id: string) => void;
  onContextMenu: (event: MouseEvent, id: string) => void;
}) {
  if (documents.length === 0) return null;
  return (
    <DocList
      documents={documents}
      activeId={activeId}
      depth={depth}
      onOpen={onOpen}
      onOpenContent={onOpenContent}
      onDragStart={onDragStart}
      onContextMenu={onContextMenu}
    />
  );
}

function DocList({
  documents,
  activeId,
  depth,
  onOpen,
  onOpenContent,
  onDragStart,
  onContextMenu,
}: {
  documents: Document[];
  activeId: string | null;
  depth: number;
  onOpen: (id: string) => void;
  onOpenContent: (id: string) => void;
  onDragStart: (event: DragEvent, id: string) => void;
  onContextMenu: (event: MouseEvent, id: string) => void;
}) {
  return (
    <ul>
      {documents.map((document) => (
        <li key={document.id}>
          <DocButton
            document={document}
            active={document.id === activeId}
            depth={depth}
            onOpen={onOpen}
            onOpenContent={onOpenContent}
            onDragStart={onDragStart}
            onContextMenu={onContextMenu}
          />
        </li>
      ))}
    </ul>
  );
}

function DocButton({
  document,
  active,
  depth,
  onOpen,
  onOpenContent,
  onDragStart,
  onContextMenu,
}: {
  document: Document;
  active: boolean;
  depth: number;
  onOpen: (id: string) => void;
  onOpenContent: (id: string) => void;
  onDragStart: (event: DragEvent, id: string) => void;
  onContextMenu: (event: MouseEvent, id: string) => void;
}) {
  const pad = PAD[Math.min(depth, PAD.length - 1)];
  const Icon =
    document.kind === "file" ? (isTableName(document.file?.name ?? "") ? Sheet : File) : FileText;
  const { picked, onPick } = useContext(PickContext);
  const key = `doc:${document.id}` as const;
  const isPicked = picked.has(key);
  return (
    <button
      type="button"
      data-pick={key}
      aria-selected={isPicked || undefined}
      draggable
      onDragStart={(event) => onDragStart(event, document.id)}
      onContextMenu={(event) => onContextMenu(event, document.id)}
      onClick={(event) => {
        if (!onPick(event, key)) onOpen(document.id);
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        onOpenContent(document.id);
      }}
      aria-current={active ? "page" : undefined}
      className={`relative flex h-9 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-sm select-none ${pad} ${
        isPicked
          ? "bg-accent/15 text-fg ring-1 ring-accent/40 ring-inset"
          : active
            ? "bg-elevated text-fg"
            : "text-muted hover:bg-elevated hover:text-fg"
      }`}
    >
      {active ? <span className="absolute inset-y-1.5 left-0 w-0.5 bg-accent" /> : null}
      <Icon className={`size-3.5 shrink-0 ${active ? "text-accent" : "text-faint"}`} />
      <span className="truncate">{document.title}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <VisibilityMark id={document.id} />
        {document.pinned ? <Pin className="size-3.5 shrink-0 text-accent" /> : null}
      </span>
    </button>
  );
}

function PortfolioBranch({
  node,
  depth,
  activeId,
  selectedId,
  collapsed,
  dropOver,
  onOpen,
  onOpenContent,
  onSelect,
  onToggle,
  onDragOver,
  onDrop,
  onDragStart,
  onPortfolioDragStart,
  onDocumentMenu,
  onPortfolioMenu,
}: {
  node: PortfolioNode;
  depth: number;
  activeId: string | null;
  selectedId: string | null;
  collapsed: Record<string, boolean>;
  dropOver: string | null;
  onOpen: (id: string) => void;
  onOpenContent: (id: string) => void;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onDragOver: (event: DragEvent, key: string) => void;
  onDrop: (event: DragEvent, portfolioId: string | null) => void;
  onDragStart: (event: DragEvent, id: string) => void;
  onPortfolioDragStart: (event: DragEvent, id: string) => void;
  onDocumentMenu: (event: MouseEvent, id: string) => void;
  onPortfolioMenu: (event: MouseEvent, id: string) => void;
}) {
  const isCollapsed = collapsed[node.portfolio.id] ?? false;
  const selected = selectedId === node.portfolio.id;
  const over = dropOver === node.portfolio.id;
  const pad = PAD[Math.min(depth, PAD.length - 1)];
  const menuEvent = (event: MouseEvent) => onPortfolioMenu(event, node.portfolio.id);
  const { picked, onPick } = useContext(PickContext);
  const key = `port:${node.portfolio.id}` as const;
  const isPicked = picked.has(key);
  return (
    <div
      data-drop-portfolio={node.portfolio.id}
      onDragOver={(event) => onDragOver(event, node.portfolio.id)}
      onDrop={(event) => onDrop(event, node.portfolio.id)}
    >
      {/* Flecha y nombre son botones aparte, pero la fila se resalta entera (`data-row`). */}
      <div
        data-row={over || isPicked || selected ? "marked" : ""}
        className={`relative flex h-9 shrink-0 items-center rounded-md ${pad} ${
          over
            ? "bg-accent/15 ring-1 ring-accent"
            : isPicked
              ? "bg-accent/15 ring-1 ring-accent/40 ring-inset"
              : selected
                ? "bg-inset"
                : "hover:bg-elevated"
        }`}
      >
        {selected ? <span className="absolute inset-y-1.5 left-0 w-0.5 bg-accent" /> : null}
        <button
          type="button"
          aria-label={
            isCollapsed
              ? t("Abrir {0}", { 0: node.portfolio.name })
              : t("Cerrar {0}", { 0: node.portfolio.name })
          }
          data-keep-pick
          onClick={() => onToggle(node.portfolio.id)}
          onContextMenu={menuEvent}
          className="grid h-9 w-7 shrink-0 place-items-center text-faint hover:text-fg"
        >
          <ChevronRight
            className={`size-3.5 transition-transform ${isCollapsed ? "" : "rotate-90"}`}
          />
        </button>
        <button
          type="button"
          draggable
          data-pick={key}
          aria-selected={isPicked || undefined}
          onDragStart={(event) => onPortfolioDragStart(event, node.portfolio.id)}
          onClick={(event) => {
            if (!onPick(event, key)) onSelect(node.portfolio.id);
          }}
          onContextMenu={menuEvent}
          className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-1.5 text-left text-sm font-medium text-fg select-none"
        >
          {isCollapsed ? (
            <Folder className={`size-3.5 shrink-0 ${selected ? "text-accent" : "text-faint"}`} />
          ) : (
            <FolderOpen
              className={`size-3.5 shrink-0 ${selected ? "text-accent" : "text-faint"}`}
            />
          )}
          <span className="truncate">{node.portfolio.name}</span>
          <VisibilityMark id={node.portfolio.id} className="ml-auto mr-2" />
        </button>
      </div>
      {isCollapsed ? null : (
        <div>
          {node.children.map((child) => (
            <PortfolioBranch
              key={child.portfolio.id}
              node={child}
              depth={depth + 1}
              activeId={activeId}
              selectedId={selectedId}
              collapsed={collapsed}
              dropOver={dropOver}
              onOpen={onOpen}
              onOpenContent={onOpenContent}
              onSelect={onSelect}
              onToggle={onToggle}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onDragStart={onDragStart}
              onPortfolioDragStart={onPortfolioDragStart}
              onDocumentMenu={onDocumentMenu}
              onPortfolioMenu={onPortfolioMenu}
            />
          ))}
          <GroupedDocs
            documents={node.documents}
            scope={node.portfolio.id}
            activeId={activeId}
            depth={depth + 1}
            collapsed={collapsed}
            onOpen={onOpen}
            onOpenContent={onOpenContent}
            onDragStart={onDragStart}
            onToggle={onToggle}
            onContextMenu={onDocumentMenu}
          />
        </div>
      )}
    </div>
  );
}

/** Collapsed directory rail with an expansion arrow. */
export function SidebarRail({ onExpand }: { onExpand: () => void }) {
  return (
    <div
      data-ui="rail"
      className="flex h-full w-9 shrink-0 flex-col items-center border-r border-line bg-surface pt-2"
    >
      <button
        type="button"
        aria-label={t("Desplegar el directorio")}
        title={t("Desplegar el directorio")}
        onClick={onExpand}
        className="grid h-11 w-7 place-items-center rounded-md text-faint hover:text-fg"
      >
        <ChevronsRight className="size-4" />
      </button>
    </div>
  );
}

/** Active uploads and their progress. */
function UploadProgress() {
  const uploads = useUploads((state) => state.uploads);
  if (uploads.length === 0) return null;
  return (
    <ul className="space-y-2 border-t border-line px-3 py-2" aria-live="polite">
      {uploads.map((upload) => {
        const percent = upload.total > 0 ? Math.round((upload.sent / upload.total) * 100) : 100;
        return (
          <li key={upload.id} className="text-xs text-muted">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{upload.name}</span>
              <span className="shrink-0 tabular-nums">{percent}%</span>
            </span>
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-inset">
              <span
                className="block h-full bg-accent transition-[width]"
                style={{ width: `${percent}%` }}
              />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
