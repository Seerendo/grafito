import { isOn } from "@/app/places";
import { usePluginEnabled } from "@/app/plugins";
import { PlaceTrail, type PlaceStep } from "./PlaceTrail";
import { trailTo } from "@/domain/vault/desktop";
import { useDesktopWindows } from "@/app/desktop-windows";
import {
  BadgeCheck,
  Bold,
  BookOpen,
  Code,
  Columns2,
  Copy,
  Download,
  Heading2,
  Highlighter,
  Image as ImageIcon,
  ListTree,
  Workflow,
  History,
  Italic,
  Lightbulb,
  Link,
  Link2,
  Share2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  MoreHorizontal,
  PenLine,
  Pin,
  Plus,
  Quote,
  Strikethrough,
  Table,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { readingLabel, unclosedWiki, wordCount } from "@/domain/vault/links";
import { useActiveDocument, useVault } from "@/app/vault/store";
import { useCanLink } from "@/app/manual-links";
import { usePermissions } from "@/app/permissions";
import { PERMISSION, deletePermission, exportPermission } from "@/domain/permissions";
import { downloadFile } from "@/app/files";
import { keepMine, keepTheirs, syncVault } from "@/app/vault/sync";
import { useNotePresence } from "@/app/presence";
import { useFullscreen } from "@/app/fullscreen";
import { isPdfFile } from "@/domain/signature-box";
import { FileView } from "./FileView";
import { useSearchPlace } from "./use-search-place";
import { HistoryDialog } from "./HistoryDialog";
import { editsInPlace } from "@/app/viewers";
import { ViewersNow } from "./ViewersNow";
import { FileToolsSlot } from "./file-tools";
import { FullscreenButton } from "./FullscreenButton";
import { PrintButton } from "./PrintButton";
import { VisibilityMark } from "./visibility";
import { MarkdownView } from "./MarkdownView";
import { fileByName } from "@/domain/vault/links";
import { HighlightLayer } from "./HighlightLayer";
import { RemoteCarets } from "./RemoteCarets";
import { useVisibility } from "@/app/visibility";
import { carryCaret } from "@/domain/vault/live";
import { emptyHistory, record, redo, undo, type UndoHistory } from "@/domain/vault/undo";
import { exportNote } from "@/app/export";
import { usePrint, usePrintKey } from "@/app/print";
import { intl, t } from "@/app/i18n";

function wrapSelection(value: string, start: number, end: number, before: string, after: string) {
  const selected = value.slice(start, end) || t("texto");
  const next = value.slice(0, start) + before + selected + after + value.slice(end);
  const from = start + before.length;
  const to = from + selected.length;
  return { next, start: from, end: to };
}

function blockInsert(value: string, start: number, end: number, snippet: string, cursorAt: number) {
  const lead = start > 0 && value[start - 1] !== "\n" ? "\n" : "";
  const next = value.slice(0, start) + lead + snippet + value.slice(end);
  const cursor = start + lead.length + cursorAt;
  return { next, start: cursor, end: cursor };
}

function prefixLines(value: string, start: number, end: number, prefix: string) {
  const from = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const newline = value.indexOf("\n", Math.max(end, start));
  const to = newline === -1 ? value.length : newline;
  const block = value.slice(from, to);
  const lines = (block.length === 0 ? [""] : block.split("\n")).map((line) =>
    line.startsWith(prefix) ? line : `${prefix}${line}`,
  );
  const nextBlock = lines.join("\n");
  const next = value.slice(0, from) + nextBlock + value.slice(to);
  const cursor = from + nextBlock.length;
  return { next, start: cursor, end: cursor };
}

const TABLE = "| Columna | Columna |\n| --- | --- |\n|  |  |\n";
/** Editor textarea and highlight layer must share font, margins and wrapping to stay aligned. */
const EDITOR_TEXT =
  "px-4 pt-1.5 pb-3 font-sans text-sm leading-normal whitespace-pre-wrap break-words [scrollbar-gutter:stable] [tab-size:4] sm:px-5";
const TABLE_AT = "| Columna | Columna |\n| --- | --- |\n| ".length;

export function EditorPane({
  mobile,
  onOpenNote,
  onFilter,
  onClose,
}: {
  mobile: boolean;
  onOpenNote: (id: string) => void;
  onFilter: () => void;
  onClose: () => void;
}) {
  const document = useActiveDocument();
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const mode = useVault((state) => state.mode);
  const setMode = useVault((state) => state.setMode);
  const updateContent = useVault((state) => state.updateContent);
  const rename = useVault((state) => state.rename);
  const togglePin = useVault((state) => state.togglePin);
  const toggleTask = useVault((state) => state.toggleTask);
  const openTitle = useVault((state) => state.openTitle);
  const setTag = useVault((state) => state.setTag);
  const duplicate = useVault((state) => state.duplicate);
  const setDialog = useVault((state) => state.setDialog);
  const conflicts = useVault((state) => state.conflicts);
  const can = usePermissions();
  const canLink = useCanLink();
  const canEdit = can(PERMISSION.notesEdit);
  const signs = usePluginEnabled("firmas") && isOn(PERMISSION.signaturesUse);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const readRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLPreElement>(null);
  const noteText = document?.kind === "markdown" ? document.content : null;
  useSearchPlace(document?.id ?? null, noteText, readRef, areaRef, layerRef);
  const docId = document?.id ?? null;
  // A note prints from here; a file, with its viewer.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const printFile = usePrint(docId);
  const print =
    document?.kind === "markdown"
      ? can(PERMISSION.notesExport)
        ? () => void exportNote(document, "print")
        : null
      : printFile;
  usePrintKey(print);
  const shared = useVisibility(docId ?? "") !== "private";
  const noteEditing = canEdit && (mode === "edit" || mode === "split");
  // Who else is in the note and where; a newer version comes through the synchronization.
  const people = useNotePresence({
    docId: document?.kind === "markdown" ? document.id : null,
    editing: noteEditing,
    shared,
    area: areaRef,
    known: document?.base?.updatedAt ?? document?.updatedAt ?? 0,
    onNewer: () => {
      const { owner } = useVault.getState();
      if (owner) void syncVault(owner);
      return true;
    },
  });
  // With somebody else in it, what is typed goes out sooner.
  const together = people.length > 0;
  const content = document?.content;
  useEffect(() => {
    if (!together) return;
    const timer = window.setTimeout(() => {
      const { owner } = useVault.getState();
      if (owner) void syncVault(owner);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [together, content]);
  // Per-note custom undo/redo; see domain/vault/undo.ts.
  const undoRef = useRef<{ docId: string; history: UndoHistory; value: string }>({
    docId: "",
    history: emptyHistory(),
    value: "",
  });
  // Caret position before the last keystroke; input events already contain updated text.
  const lastSelection = useRef({ start: 0, end: 0 });
  // Text that somebody else changed: the caret stays by the same words.
  useLayoutEffect(() => {
    const state = undoRef.current;
    const area = areaRef.current;
    if (!area || !document || state.docId !== document.id) return;
    if (state.value === document.content || window.document.activeElement !== area) return;
    const { start, end } = lastSelection.current;
    const moved = {
      start: carryCaret(state.value, document.content, start),
      end: carryCaret(state.value, document.content, end),
    };
    area.setSelectionRange(moved.start, moved.end);
    lastSelection.current = moved;
  }, [document]);
  // Reset undo history on document changes or external updates so undo never reverts another person's work.
  useEffect(() => {
    const state = undoRef.current;
    if (!document || document.kind !== "markdown") return;
    if (state.docId !== document.id || state.value !== document.content) {
      undoRef.current = { docId: document.id, history: emptyHistory(), value: document.content };
    }
  }, [document]);
  const menuRef = useRef<HTMLDivElement>(null);
  const insertRef = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState("");
  const [titleError, setTitleError] = useState("");
  const [menu, setMenu] = useState(false);
  const [history, setHistory] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    setTitle(document?.title ?? "");
    setTitleError("");
    setMenu(false);
    setHistory(false);
    setInsertOpen(false);
  }, [document?.id, document?.title]);

  useEffect(() => {
    if (!menu && !insertOpen) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menu && !menuRef.current?.contains(target)) setMenu(false);
      if (insertOpen && !insertRef.current?.contains(target)) setInsertOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!menu && !insertOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(false);
      setInsertOpen(false);
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu, insertOpen]);

  if (!document) return null;

  const place: PlaceStep[] = [
    { id: null, name: t("Carpeta Personal") },
    ...trailTo(portfolios, document.portfolioId),
  ];
  const isFile = document.kind === "file";
  // Without edit permission, always use reading mode regardless of saved preferences.
  const viewMode = canEdit ? mode : "read";
  const showEditor = !isFile && (viewMode === "edit" || (viewMode === "split" && !mobile));
  const showPreview =
    isFile || viewMode === "read" || viewMode === "split" || (mobile && viewMode !== "edit");
  const wiki = showEditor ? unclosedWiki(document.content, cursor) : null;
  const suggestions = wiki
    ? documents
        .filter(
          (item) =>
            item.id !== document.id &&
            item.title.toLowerCase().includes(wiki.query.trim().toLowerCase()),
        )
        .slice(0, 6)
    : [];
  const words = wordCount(document.content);
  const edited = new Intl.DateTimeFormat(intl(), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(document.updatedAt);

  const commitTitle = () => {
    const ok = rename(document.id, title);
    if (!ok) {
      setTitleError(t("Ya hay un documento con ese nombre."));
      setTitle(document.title);
      return;
    }
    setTitleError("");
  };

  /** Record the current text before applying an edit. */
  const remember = (next: string, typing: boolean, area = areaRef.current) => {
    const state = undoRef.current;
    if (state.docId !== document.id) return;
    const before = {
      value: document.content,
      start: area?.selectionStart ?? 0,
      end: area?.selectionEnd ?? 0,
    };
    state.history = record(
      state.history,
      typing ? { ...before, ...lastSelection.current } : before,
      next,
      typing,
    );
    state.value = next;
  };
  const restore = (direction: "undo" | "redo") => {
    const area = areaRef.current;
    const state = undoRef.current;
    if (!area || state.docId !== document.id) return;
    const current = { value: document.content, start: area.selectionStart, end: area.selectionEnd };
    const step = direction === "undo" ? undo(state.history, current) : redo(state.history, current);
    if (!step) return;
    state.history = step.history;
    state.value = step.state.value;
    updateContent(document.id, step.state.value);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(step.state.start, step.state.end);
      lastSelection.current = { start: step.state.start, end: step.state.end };
      setCursor(step.state.start);
    });
  };

  const focusEdit = (next: string, start: number, end: number) => {
    setInsertOpen(false);
    remember(next, false);
    updateContent(document.id, next);
    requestAnimationFrame(() => {
      const area = areaRef.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(start, end);
      setCursor(start);
    });
  };

  const applyWrap = (before: string, after: string) => {
    const area = areaRef.current;
    if (!area || isFile) return;
    const edit = wrapSelection(
      document.content,
      area.selectionStart,
      area.selectionEnd,
      before,
      after,
    );
    focusEdit(edit.next, edit.start, edit.end);
  };

  const applyBlock = (snippet: string, cursorAt: number) => {
    const area = areaRef.current;
    if (!area || isFile) return;
    const edit = blockInsert(
      document.content,
      area.selectionStart,
      area.selectionEnd,
      snippet,
      cursorAt,
    );
    focusEdit(edit.next, edit.start, edit.end);
    setInsertOpen(false);
  };

  const applyPrefix = (prefix: string) => {
    const area = areaRef.current;
    if (!area || isFile) return;
    const edit = prefixLines(document.content, area.selectionStart, area.selectionEnd, prefix);
    focusEdit(edit.next, edit.start, edit.end);
    setInsertOpen(false);
  };

  const applyFence = () => {
    const area = areaRef.current;
    if (!area || isFile) return;
    const { selectionStart: start, selectionEnd: end } = area;
    const selected = document.content.slice(start, end) || t("código");
    const lead = start > 0 && document.content[start - 1] !== "\n" ? "\n" : "";
    const snippet = `\`\`\`\n${selected}\n\`\`\`\n`;
    const next = document.content.slice(0, start) + lead + snippet + document.content.slice(end);
    const inner = start + lead.length + 4;
    focusEdit(next, inner, inner + selected.length);
    setInsertOpen(false);
  };

  const applyLink = () => {
    const area = areaRef.current;
    if (!area || isFile) return;
    const { selectionStart: start, selectionEnd: end } = area;
    const selected = document.content.slice(start, end) || t("texto");
    const snippet = `[${selected}](https://)`;
    const next = document.content.slice(0, start) + snippet + document.content.slice(end);
    const urlAt = start + selected.length + 3;
    focusEdit(next, urlAt, urlAt + "https://".length);
    setInsertOpen(false);
  };

  const acceptWiki = (picked: string) => {
    const area = areaRef.current;
    if (!area || !wiki || isFile) return;
    const clean = picked.trim();
    if (!clean) return;
    const next =
      document.content.slice(0, wiki.start) +
      `[[${clean}]]` +
      document.content.slice(area.selectionStart);
    const nextCursor = wiki.start + clean.length + 4;
    remember(next, false);
    updateContent(document.id, next);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(nextCursor, nextCursor);
      setCursor(nextCursor);
    });
  };

  const exportDocument = () => {
    if (isFile && document.file) {
      void downloadFile(document);
      setMenu(false);
      return;
    }
    void exportNote(document, "md");
    setMenu(false);
  };

  return (
    <div data-ui="editor" className="flex h-full min-h-0 min-w-0 flex-col">
      {history ? (
        <HistoryDialog
          docId={document.id}
          canRestore={canEdit}
          onRestored={() => {
            const owner = useVault.getState().owner;
            if (owner) void syncVault(owner);
          }}
          onClose={() => setHistory(false)}
        />
      ) : null}
      {/* Above what comes after it, for its menu. */}
      <div className="@container relative z-40 shrink-0 border-b border-line">
        <div className="flex items-center gap-1 px-4 py-1 compact:pr-1 compact:pl-3 compact:py-0">
          <div className="min-w-0 flex-1">
            <div className="compact:hidden">
              <PlaceTrail steps={place} onOpen={(folderId) => openFolder(folderId)} />
            </div>
            <input
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setTitleError("");
              }}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              aria-label={t("Título del documento")}
              readOnly={!canEdit}
              className="w-full truncate bg-transparent font-serif text-xl font-semibold tracking-tight text-fg outline-none compact:text-base"
            />
            {titleError ? <p className="text-xs text-danger">{t(titleError)}</p> : null}
          </div>
          <div className="flex shrink-0 items-center">
            <ViewersNow
              docId={document.id}
              editing={canEdit && (isFile ? editsInPlace(document.file?.name) : noteEditing)}
              shared={shared}
              editors={people}
            />
            <VisibilityMark id={document.id} className="px-2 compact:hidden" />
            <span ref={setSlot} className="flex items-center" />
            <PrintButton print={print} />
            <FullscreenButton className="!size-10" />
            <button
              type="button"
              aria-label={t("Cerrar documento")}
              onClick={() => {
                useFullscreen.getState().exit();
                onClose();
              }}
              className="grid size-10 place-items-center rounded-md text-muted hover:text-fg compact:hidden"
            >
              <X className="size-4" />
            </button>
            <button
              type="button"
              aria-label={document.pinned ? t("Quitar fijada") : t("Fijar documento")}
              onClick={() => togglePin(document.id)}
              className={`grid size-10 place-items-center rounded-md compact:hidden ${document.pinned ? "text-accent" : "text-muted hover:text-fg"}`}
            >
              <Pin className="size-4" />
            </button>
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                aria-label={t("Más acciones")}
                aria-expanded={menu}
                onClick={() => setMenu((open) => !open)}
                className="grid size-10 place-items-center rounded-md text-muted hover:text-fg"
              >
                <MoreHorizontal className="size-4" />
              </button>
              {menu ? (
                <div
                  data-ui="popover"
                  className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-line bg-surface p-1 shadow-2xl"
                >
                  {/* What the heading has no room for in a small one. */}
                  <div className="hidden border-b border-line px-2 pt-1 pb-2 compact:block">
                    <PlaceTrail
                      steps={place}
                      onOpen={(folderId) => {
                        setMenu(false);
                        openFolder(folderId);
                      }}
                    />
                  </div>
                  <div className="hidden compact:block">
                    <MenuButton
                      icon={<Pin className="size-4" />}
                      label={document.pinned ? t("Quitar fijada") : t("Fijar documento")}
                      onClick={() => {
                        setMenu(false);
                        togglePin(document.id);
                      }}
                    />
                  </div>
                  {can(PERMISSION.notesShare) ? (
                    <MenuButton
                      icon={<Share2 className="size-4" />}
                      label={t("Compartir…")}
                      onClick={() => {
                        setMenu(false);
                        setDialog({ type: "share", kind: "document", id: document.id });
                      }}
                    />
                  ) : null}
                  {signs && document.file && isPdfFile(document.file.name, document.file.mime) ? (
                    <MenuButton
                      icon={<BadgeCheck className="size-4" />}
                      label={t("Firmas…")}
                      onClick={() => {
                        setMenu(false);
                        setDialog({ type: "signatures", docId: document.id });
                      }}
                    />
                  ) : null}
                  {canLink ? (
                    <MenuButton
                      icon={<Link2 className="size-4" />}
                      label={t("Vincular")}
                      onClick={() => {
                        setMenu(false);
                        setDialog({ type: "link", sourceId: document.id });
                      }}
                    />
                  ) : null}
                  {!isFile || document.file?.key ? (
                    <MenuButton
                      icon={<History className="size-4" />}
                      label={t("Historial")}
                      onClick={() => {
                        setMenu(false);
                        // Upload the latest edits first so version history includes them.
                        const owner = useVault.getState().owner;
                        void (owner ? syncVault(owner) : Promise.resolve()).finally(() =>
                          setHistory(true),
                        );
                      }}
                    />
                  ) : null}
                  {!isFile && can(PERMISSION.notesCreate) ? (
                    <MenuButton
                      icon={<Copy className="size-4" />}
                      label={t("Duplicar")}
                      onClick={() => {
                        duplicate(document.id);
                        setMenu(false);
                      }}
                    />
                  ) : null}
                  {can(exportPermission(document.kind)) ? (
                    <MenuButton
                      icon={<Download className="size-4" />}
                      label={isFile ? t("Descargar archivo") : t("Exportar .md")}
                      onClick={exportDocument}
                    />
                  ) : null}
                  {!isFile && can(PERMISSION.notesExport) ? (
                    <MenuButton
                      icon={<Download className="size-4" />}
                      label={t("Descargar PDF")}
                      onClick={() => {
                        setMenu(false);
                        void exportNote(document, "pdf");
                      }}
                    />
                  ) : null}
                  {can(deletePermission(document.kind)) ? (
                    <MenuButton
                      icon={<Trash2 className="size-4" />}
                      label={t("Eliminar")}
                      danger
                      onClick={() => {
                        setMenu(false);
                        setDialog({ type: "delete-document", id: document.id });
                      }}
                    />
                  ) : null}
                  <p className="hidden px-3 py-2 text-xs text-faint only:block">
                    {t("Sin acciones para tu rol.")}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Concurrent edits conflict; choose the version to keep. See sync.ts. */}
      {conflicts[document.id] ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-danger/40 bg-danger/10 px-4 py-2 text-sm">
          <span className="min-w-0 flex-1">
            {conflicts[document.id]!.updatedBy} {t("cambió la nota mientras la editabas.")}
          </span>
          <button
            type="button"
            onClick={() => {
              const owner = useVault.getState().owner;
              if (owner) keepTheirs(owner, document.id);
            }}
            className="h-9 rounded-md px-3 text-sm text-fg hover:bg-elevated"
          >
            {t("Usar la suya")}
          </button>
          <button
            type="button"
            onClick={() => {
              const owner = useVault.getState().owner;
              if (owner) keepMine(owner, document.id);
            }}
            className="h-9 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg"
          >
            {t("Guardar la mía")}
          </button>
        </div>
      ) : null}

      {isFile ? null : (
        <div className="@container relative z-30 shrink-0 border-b border-line">
          <div
            data-ui="modebar"
            className="flex items-center gap-1 px-3 py-1 compact:px-1.5 compact:py-0"
          >
            <ModeButton
              active={viewMode === "edit"}
              label={t("Editar")}
              disabled={!canEdit}
              onClick={() => setMode("edit")}
            >
              <PenLine className="size-4" />
            </ModeButton>
            <ModeButton
              active={viewMode === "split"}
              label={t("Dividir")}
              className="hidden md:inline-flex"
              disabled={!canEdit}
              onClick={() => setMode("split")}
            >
              <Columns2 className="size-4" />
            </ModeButton>
            <ModeButton
              active={viewMode === "read" || (mobile && viewMode === "split")}
              label={t("Leer")}
              onClick={() => setMode("read")}
            >
              <BookOpen className="size-4" />
            </ModeButton>
            {showEditor ? (
              <div className="ml-auto flex min-w-0 items-center">
                <ToolButton label={t("Negrita")} onClick={() => applyWrap("**", "**")}>
                  <Bold className="size-4" />
                </ToolButton>
                <ToolButton label={t("Cursiva")} onClick={() => applyWrap("*", "*")}>
                  <Italic className="size-4" />
                </ToolButton>
                <ToolButton label={t("Código en línea")} onClick={() => applyWrap("`", "`")}>
                  <Code className="size-4" />
                </ToolButton>
                <ToolButton label={t("Enlace interno")} onClick={() => applyWrap("[[", "]]")}>
                  <Link2 className="size-4" />
                </ToolButton>
                <div ref={insertRef} className="relative">
                  <ToolButton
                    label={t("Insertar Markdown")}
                    onClick={() => setInsertOpen((open) => !open)}
                  >
                    <Plus className="size-4" />
                  </ToolButton>
                  {insertOpen ? (
                    <div
                      data-ui="popover"
                      className="absolute right-0 z-20 mt-1 max-h-80 w-56 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
                    >
                      <MenuButton
                        icon={<Table className="size-4" />}
                        label={t("Tabla")}
                        onClick={() => applyBlock(TABLE, TABLE_AT)}
                      />
                      <MenuButton
                        icon={<Code className="size-4" />}
                        label={t("Bloque de código")}
                        onClick={applyFence}
                      />
                      <MenuButton
                        icon={<ListTree className="size-4" />}
                        label={t("Índice")}
                        onClick={() => applyBlock("[TOC]\n", 6)}
                      />
                      <MenuButton
                        icon={<ImageIcon className="size-4" />}
                        label={t("Imagen con leyenda")}
                        onClick={() => {
                          const snippet = t("![Descripción](imagen.png)\n: Figura 1. Leyenda\n");
                          applyBlock(snippet, 2);
                        }}
                      />
                      <MenuButton
                        icon={<Workflow className="size-4" />}
                        label={t("Diagrama")}
                        onClick={() => {
                          const snippet = t(
                            "```mermaid\nflowchart LR\n  A[Inicio] --> B[Fin]\n```\n",
                          );
                          applyBlock(snippet, 11);
                        }}
                      />
                      <MenuButton
                        icon={<Heading2 className="size-4" />}
                        label={t("Encabezado")}
                        onClick={() => applyPrefix("## ")}
                      />
                      <MenuButton
                        icon={<List className="size-4" />}
                        label={t("Lista")}
                        onClick={() => applyPrefix("- ")}
                      />
                      <MenuButton
                        icon={<ListOrdered className="size-4" />}
                        label={t("Lista numerada")}
                        onClick={() => applyPrefix("1. ")}
                      />
                      <MenuButton
                        icon={<ListChecks className="size-4" />}
                        label={t("Tareas")}
                        onClick={() => applyPrefix("- [ ] ")}
                      />
                      <MenuButton
                        icon={<Quote className="size-4" />}
                        label={t("Cita")}
                        onClick={() => applyPrefix("> ")}
                      />
                      <MenuButton
                        icon={<Lightbulb className="size-4" />}
                        label={t("Llamado")}
                        onClick={() =>
                          applyBlock(t("> [!idea] Idea\n> "), t("> [!idea] Idea\n> ").length)
                        }
                      />
                      <MenuButton
                        icon={<Link className="size-4" />}
                        label={t("Enlace")}
                        onClick={applyLink}
                      />
                      <MenuButton
                        icon={<Minus className="size-4" />}
                        label={t("Regla")}
                        onClick={() => applyBlock("---\n", 4)}
                      />
                      <MenuButton
                        icon={<Strikethrough className="size-4" />}
                        label={t("Tachado")}
                        onClick={() => applyWrap("~~", "~~")}
                      />
                      <MenuButton
                        icon={<Highlighter className="size-4" />}
                        label={t("Resaltado")}
                        onClick={() => applyWrap("==", "==")}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="ml-auto min-w-0 truncate pr-2 text-xs text-faint">
                {words} {t("palabras ·")} {readingLabel(words)}
                <span className="compact:hidden"> · {document.updatedBy}</span> · {edited}
              </p>
            )}
          </div>
        </div>
      )}

      <div
        className={`grid min-h-0 flex-1 ${showEditor && showPreview && !isFile ? "md:grid-cols-2" : "grid-cols-1"}`}
      >
        {showEditor ? (
          <div className="flex min-h-0 min-w-0 flex-col border-line pt-1.5 md:border-r md:pr-1">
            {/* Top and right margins are not editable, preventing divider clicks from entering the editor. */}
            <div className="relative min-h-0 flex-1">
              <HighlightLayer
                ref={layerRef}
                source={document.content}
                className={`pointer-events-none absolute inset-0 m-0 overflow-hidden ${EDITOR_TEXT}`}
              />
              <textarea
                ref={areaRef}
                value={document.content}
                onScroll={(event) => {
                  // Keep the highlight layer scrolled with the textarea.
                  const layer = layerRef.current;
                  if (layer) {
                    layer.scrollTop = event.currentTarget.scrollTop;
                    layer.scrollLeft = event.currentTarget.scrollLeft;
                  }
                }}
                onChange={(event) => {
                  remember(event.target.value, true, event.target);
                  updateContent(document.id, event.target.value);
                  setCursor(event.target.selectionStart);
                  lastSelection.current = {
                    start: event.target.selectionStart,
                    end: event.target.selectionEnd,
                  };
                }}
                onSelect={(event) => {
                  setCursor(event.currentTarget.selectionStart);
                  lastSelection.current = {
                    start: event.currentTarget.selectionStart,
                    end: event.currentTarget.selectionEnd,
                  };
                }}
                onKeyUp={(event) => setCursor(event.currentTarget.selectionStart)}
                onClick={(event) => setCursor(event.currentTarget.selectionStart)}
                onKeyDown={(event) => {
                  const meta = event.metaKey || event.ctrlKey;
                  const key = event.key.toLowerCase();
                  if (meta && !event.altKey && (key === "z" || key === "y")) {
                    // Ctrl+Z undoes; Ctrl+Y or Ctrl+Shift+Z redoes.
                    event.preventDefault();
                    restore(key === "z" && !event.shiftKey ? "undo" : "redo");
                  } else if (meta && event.key.toLowerCase() === "b") {
                    event.preventDefault();
                    applyWrap("**", "**");
                  } else if (meta && event.key.toLowerCase() === "i") {
                    event.preventDefault();
                    applyWrap("*", "*");
                  } else if (meta && event.key.toLowerCase() === "e" && event.shiftKey) {
                    event.preventDefault();
                    applyFence();
                  } else if (
                    wiki &&
                    event.key === "Enter" &&
                    (suggestions[0] || wiki.query.trim())
                  ) {
                    event.preventDefault();
                    acceptWiki(suggestions[0]?.title ?? wiki.query);
                  }
                }}
                spellCheck
                aria-label={t("Contenido de la nota")}
                className={`absolute inset-0 h-full w-full resize-none overflow-y-auto bg-transparent text-transparent caret-fg outline-none selection:bg-accent/30 selection:text-transparent ${EDITOR_TEXT}`}
              />
              <RemoteCarets
                people={people}
                text={document.content}
                area={areaRef}
                className={EDITOR_TEXT}
              />
            </div>
            {wiki ? (
              <div className="border-t border-line bg-surface p-2">
                <ul>
                  {suggestions.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => acceptWiki(item.title)}
                        className="flex h-11 w-full items-center rounded-md px-2 text-left text-sm hover:bg-elevated"
                      >
                        {item.title}
                        <span className="ml-auto text-xs text-faint">
                          {portfolios.find((portfolio) => portfolio.id === item.portfolioId)
                            ?.name ?? t("Carpeta Personal")}
                        </span>
                      </button>
                    </li>
                  ))}
                  {suggestions.length === 0 && wiki.query.trim() ? (
                    <li>
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => acceptWiki(wiki.query.trim())}
                        className="flex h-11 w-full items-center rounded-md px-2 text-left text-sm text-accent hover:bg-elevated"
                      >
                        {t("Usar [[")}
                        {wiki.query.trim()}]]
                      </button>
                    </li>
                  ) : null}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
        {showPreview && isFile && document.file ? (
          <FileToolsSlot.Provider value={slot}>
            <FileView
              title={document.title}
              file={document.file}
              docId={document.id}
              onOpenNote={onOpenNote}
            />
          </FileToolsSlot.Provider>
        ) : null}
        {showPreview && !isFile ? (
          <div ref={readRef} className="min-h-0 overflow-y-auto">
            <MarkdownView
              source={document.content}
              title={document.title}
              resolveFile={(name) => fileByName(documents, name)}
              noteExists={(name) =>
                documents.some((item) => item.title.toLowerCase() === name.toLowerCase())
              }
              onWiki={(name) => {
                openTitle(name);
                onOpenNote(useVault.getState().activeId ?? "");
              }}
              onTag={(next) => {
                setTag(next);
                onFilter();
              }}
              onToggleTask={canEdit ? (line) => toggleTask(document.id, line) : undefined}
            />
          </div>
        ) : null}
      </div>
      {showEditor ? (
        <footer className="flex h-10 shrink-0 items-center gap-3 border-t border-line px-4 text-xs text-faint">
          <span>
            {words} {t("palabras ·")} {readingLabel(words)}
          </span>
          <span className="ml-auto">
            {document.updatedBy} · {edited}
          </span>
        </footer>
      ) : null}
    </div>
  );
}

function ModeButton({
  active,
  label,
  onClick,
  children,
  className = "",
  disabled = false,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={disabled ? t("Tu rol no permite editar") : undefined}
      className={`inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${className} ${
        active ? "bg-elevated text-fg" : "text-muted hover:bg-elevated hover:text-fg"
      }`}
    >
      {children}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid h-10 w-10 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
    >
      {children}
    </button>
  );
}

function MenuButton({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm hover:bg-elevated ${
        danger ? "text-danger" : "text-fg"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

/** A folder of the trail opens in its window on the desktop. */
function openFolder(folderId: string | null) {
  useDesktopWindows.getState().open({ kind: "folder", folderId });
}
