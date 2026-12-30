import { PlaceTrail } from "@/components/vault/PlaceTrail";
import { trailTo } from "@/domain/vault/desktop";
import {
  BookOpen,
  ChevronRight,
  FilePlus,
  FolderPlus,
  FolderUp,
  HardDrive,
  Upload,
  File,
  FileText,
  FolderOpen,
  Globe,
  History,
  Link2,
  ListTree,
  MessageSquare,
  MoreHorizontal,
  PanelTop,
  PenLine,
  Trash2,
  Users,
  Waypoints,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FileView } from "@/components/vault/FileView";
import { useSearchPlace } from "@/components/vault/use-search-place";
import { HistoryDialog } from "@/components/vault/HistoryDialog";
import { MarkdownView } from "@/components/vault/MarkdownView";
import { editSharedDoc } from "@/server/history.functions";
import type { PublishedDoc, SharedTree } from "@/server/share";
import {
  asDocuments,
  canEditSharedDocument,
  canEditSharedPortfolio,
  canManageSharedSpace,
  childrenOf,
  docsIn,
  orderDocuments,
  rootParent,
  sharedPortfolioLevel,
} from "./shared-tree";
import { useCanLink } from "@/app/manual-links";
import { intl, t } from "@/app/i18n";
import { useNotePresence } from "@/app/presence";
import { editsInPlace } from "@/app/viewers";
import { ViewersNow } from "@/components/vault/ViewersNow";
import { RemoteCarets } from "@/components/vault/RemoteCarets";
import { carryCaret, mergeLive } from "@/domain/vault/live";
import { requestNotePdf } from "@/app/note-pdf";
import { usePrint, usePrintKey } from "@/app/print";
import { FileToolsSlot } from "@/components/vault/file-tools";
import { FullscreenButton } from "@/components/vault/FullscreenButton";
import { PrintButton } from "@/components/vault/PrintButton";
import { Comments } from "@/components/vault/Comments";
import { GraphView } from "@/components/vault/GraphView";
import { SharedBoard } from "./SharedBoard";
import { SharedContext } from "./SharedContext";
import { publicDocContent, sharedDocContent } from "@/server/share.functions";
import { fetchSharedTree } from "@/app/shared-open";
import { commitSharedLink } from "@/app/shared-links";
import { addSharedFile, createSharedNote, createSharedPortfolio } from "@/server/space.functions";
import { Modal } from "@/components/ui/Modal";
import { deleteFromShared, uploadFolderToShared } from "@/app/shared-actions";
import { uploadVaultFile } from "@/app/files";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { useCan } from "@/app/permissions";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopWindows } from "@/app/desktop-windows";
import { useWindowInfo } from "@/app/window-context";
import { folderPictures } from "@/domain/vault/gallery";
import { PERMISSION } from "@/domain/permissions";
import { treeVersion, useGraphAvailable, usePublicGraph } from "@/app/graph";

/** The editor and the carets drawn over it share font, margins and wrapping. */
const SHARED_TEXT =
  "overflow-y-auto px-4 py-4 font-mono text-sm leading-6 whitespace-pre-wrap break-words [scrollbar-gutter:stable] sm:px-8";

/**
 * Shared viewer with an index and selected document. Embedded mode uses the vault directory via
 * index=false and docId/onOpenDoc. Edit access plus onChange enables editing and history,
 * returning the updated tree after saving. Graph and context navigation also work on public
 * links. With onOpenPortfolio and no document, show the selected portfolio's children and
 * recent items. signedIn (implied by onChange) marks a viewer with a session: its files are
 * opened through the share, so PDF signatures, comments and tables reach the server; a public
 * link has no session and gets none of them.
 */
export function SharedViewer({
  tree,
  docId,
  startId,
  portfolioId = null,
  onOpenDoc,
  onOpenPortfolio,
  onChange,
  signedIn = Boolean(onChange),
  index = true,
}: {
  tree: SharedTree;
  docId?: string | null;
  /** The first one shown, when it chooses by itself. */
  startId?: string;
  portfolioId?: string | null;
  onOpenDoc?: (id: string) => void;
  onOpenPortfolio?: (id: string | null) => void;
  /** An optional docId also opens that document after creation. */
  onChange?: (tree: SharedTree, docId?: string) => void;
  signedIn?: boolean;
  index?: boolean;
}) {
  const ordered = useMemo(() => orderDocuments(tree), [tree]);
  const canLink = useCanLink(signedIn ? tree.share.id : undefined);
  // Shared for editing is not enough: who visits from another instance may only read at first.
  const roleEdits = useCan(PERMISSION.notesEdit);
  const [ownId, setOwnId] = useState<string | null>(startId ?? ordered[0]?.id ?? null);
  const activeId = docId ?? ownId;
  const setActiveId = onOpenDoc ?? setOwnId;
  const board = Boolean(onOpenPortfolio) && !docId && tree.share.kind === "portfolio";
  const shown = board
    ? null
    : (ordered.find((document) => document.id === activeId) ?? ordered[0] ?? null);
  // Lazy trees omit note content; fetch it when opening each note.
  const [texts, setTexts] = useState<
    Record<string, { content: string; updatedAt: string; updatedBy: string }>
  >({});
  // Recently deleted documents may still appear in a stale tree.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const text = shown ? texts[shown.id] : undefined;
  const missing = Boolean(shown && gone.has(shown.id));
  const loading =
    !missing &&
    Boolean(shown?.lazy) &&
    shown?.kind === "markdown" &&
    (!text || text.updatedAt < shown.updatedAt);
  const active =
    shown?.lazy && text
      ? {
          ...shown,
          content: text.content,
          updatedAt: text.updatedAt > shown.updatedAt ? text.updatedAt : shown.updatedAt,
          updatedBy: text.updatedAt > shown.updatedAt ? text.updatedBy : shown.updatedBy,
        }
      : shown;
  useEffect(() => {
    if (!loading || !shown) return;
    let alive = true;
    const id = shown.id;
    const token = tree.share.token;
    void (
      token
        ? publicDocContent({ data: { token, docId: id } })
        : sharedDocContent({ data: { shareId: tree.share.id, docId: id } })
    )
      .then((result) => {
        if (!alive) return;
        if (result) setTexts((current) => ({ ...current, [id]: result }));
        else setGone((current) => new Set([...current, id]));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [loading, shown, tree.share.id, tree.share.token]);
  const byTitle = (name: string) =>
    ordered.find((document) => document.title.toLowerCase() === name.toLowerCase());
  const single = tree.share.kind === "document" || !index;
  const Badge = tree.share.visibility === "public" ? Globe : Users;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState<{
    content: string;
    updatedAt: number;
    updatedBy: string;
  } | null>(null);
  const [history, setHistory] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dirty = editing && active !== null && draft !== active.content;
  // Signed-in vault users can comment even with read-only access.
  const [commentsOpen, setCommentsOpen] = useState(true);
  const [commentCount, setCommentCount] = useState(0);
  const canComment = Boolean(onChange) && active !== null;
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const readRef = useRef<HTMLDivElement>(null);
  useSearchPlace(
    active?.id ?? null,
    active?.kind === "markdown" && !loading && !editing ? active.content : null,
    readRef,
  );
  /** The last access the server told, with its note. */
  const heardAccess = useRef("");
  const people = useNotePresence({
    docId: active && !active.file && !loading && !tree.share.token ? active.id : null,
    editing,
    shareId: tree.share.id,
    shared: true,
    area: areaRef,
    known: active ? Date.parse(active.updatedAt) : 0,
    onNewer: (newer) =>
      newer.text === null || receive({ ...newer.text, updatedAt: newer.updatedAt }),
    // Their access changed with the note open: it closes, stops being edited or can be edited.
    onAccess: (access) => {
      if (!active) return;
      const id = active.id;
      const change = `${id}:${access}`;
      const heard = heardAccess.current === change;
      heardAccess.current = change;
      if (access !== null && gone.has(id))
        setGone((current) => new Set([...current].filter((other) => other !== id)));
      if (access === null) {
        setEditing(false);
        setGone((current) => new Set([...current, id]));
        setTexts(({ [id]: _closed, ...rest }) => rest);
      } else if (editing && access === "read") {
        setEditing(false);
        void reload().then(() => setMessage("Ya no puedes editar esta nota."));
      } else if (!heard && (access === "edit") !== docWritable) {
        // Once for each change: what the tree says may be less for another reason.
        void reload();
      }
    },
  });
  // A note prints from here, unless its folder's classification or the role keeps it; a file,
  // with its viewer.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  /** On a phone the list of documents folds once one was picked. */
  const [listOpen, setListOpen] = useState(true);
  const mayExport = useCan(PERMISSION.notesExport) || Boolean(tree.share.token);
  const printFile = usePrint(active?.id ?? null);
  const print =
    active?.kind === "file"
      ? printFile
      : active && !board && !loading && !missing && !editing && !active.kept && mayExport
        ? () =>
            requestNotePdf({
              title: active.title,
              content: active.content,
              print: true,
              shared: true,
            })
        : null;
  usePrintKey(print);
  const documents = useMemo(() => asDocuments(ordered), [ordered]);
  const [view, setView] = useState<"doc" | "graph">("doc");
  const [contextOpen, setContextOpen] = useState(true);
  // Under the document these take half of a phone: there they open when asked. After the first
  // drawing, as the server does not know how wide the screen is.
  useEffect(() => {
    if (!window.matchMedia("(min-width: 48rem)").matches) {
      setContextOpen(false);
      setCommentsOpen(false);
    }
  }, []);
  // The graph needs Grafeno: members ask with their session, a public link with its token.
  const memberGraph = useGraphAvailable(!tree.share.token);
  const publicGraphOn = usePublicGraph(tree.share.token);
  const graphScope = tree.share.token ? { token: tree.share.token } : { shareId: tree.share.id };
  const graphable = ordered.length > 1 && (tree.share.token ? publicGraphOn : memberGraph);
  const showGraph = view === "graph" && graphable;
  const openDoc = (id: string) => {
    setListOpen(false);
    setActiveId(id);
    setView("doc");
  };
  // The other pictures of its folder; on the desktop, the next takes its place in the window.
  const sort = useDesktopView((state) => state.sort);
  const windowId = useWindowInfo().id;
  const shownId = shown?.id ?? "";
  const pictureIds = useMemo(
    () => folderPictures(tree.documents, shownId, sort, intl()),
    [tree, shownId, sort],
  );
  const showPicture = (id: string) => {
    if (windowId)
      useDesktopWindows
        .getState()
        .setView(windowId, { kind: "shared-doc", shareId: tree.share.id, docId: id });
    openDoc(id);
  };
  // Create only in the current portfolio when the caller can edit it.
  const sharedRoot =
    tree.portfolios.find((portfolio) => portfolio.parentId === rootParent(tree))?.id ?? null;
  const here = board
    ? portfolioId && tree.portfolios.some((portfolio) => portfolio.id === portfolioId)
      ? portfolioId
      : sharedRoot
    : active?.portfolioId &&
        tree.portfolios.some((portfolio) => portfolio.id === active.portfolioId)
      ? active.portfolioId
      : sharedRoot;
  const hereName =
    tree.portfolios.find((portfolio) => portfolio.id === here)?.name ?? tree.share.title;
  const writable = canEditSharedPortfolio(tree, here);
  // The open document may have an access of its own.
  const docWritable = active ? canEditSharedDocument(tree, active) : writable;
  const folderLevel = sharedPortfolioLevel(tree, here);
  const level = !active || folderLevel === "admin" ? folderLevel : docWritable ? "edit" : "read";
  const canEdit =
    roleEdits &&
    docWritable &&
    Boolean(onChange) &&
    active?.kind === "markdown" &&
    !loading &&
    !missing;
  const canAdd = writable && Boolean(onChange) && tree.share.kind === "portfolio";
  // The windows that link and manage space live in the vault, not in the page of a share.
  const inVault = !index;
  const linkAllowed = docWritable && Boolean(onChange) && inVault && canLink && Boolean(active);
  const showSpace =
    Boolean(onChange) &&
    inVault &&
    canManageSharedSpace(tree) &&
    tree.share.kind === "portfolio" &&
    Boolean(here);
  const [adding, setAdding] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const addPortfolio = async (name: string) => {
    setAdding(true);
    setMessage("");
    const result = await createSharedPortfolio({
      data: { shareId: tree.share.id, parentId: here, name },
    }).catch(() => null);
    setAdding(false);
    if (!result?.ok) setMessage(result?.error ?? t("No se pudo crear el portafolio."));
    else {
      setNaming(null);
      await reload();
    }
  };
  const reload = async (docId?: string) => {
    const next = await fetchSharedTree(tree.share.id, true).catch(() => null);
    if (next) onChange?.(next, docId);
  };
  const addNote = async () => {
    setAdding(true);
    setMessage("");
    const result = await createSharedNote({
      data: { shareId: tree.share.id, portfolioId: here, title: "" },
    }).catch(() => null);
    setAdding(false);
    if (!result?.ok) setMessage(result?.error ?? t("No se pudo crear la nota."));
    else {
      await reload(result.id);
      setView("doc");
    }
  };
  const addFiles = async (files: FileList) => {
    setAdding(true);
    setMessage("");
    let last: string | undefined;
    for (const file of [...files]) {
      try {
        const stored = await uploadVaultFile(file, { shareId: tree.share.id, portfolioId: here });
        const result = await addSharedFile({
          data: {
            shareId: tree.share.id,
            portfolioId: here,
            key: stored.key,
            name: file.name,
            mime: file.type,
          },
        });
        if (!result.ok) {
          setMessage(result.error);
          break;
        }
        last = result.id;
      } catch (error) {
        setMessage(error instanceof Error ? error.message : t("No se pudo subir."));
        break;
      }
    }
    setAdding(false);
    if (last) await reload(last);
  };
  const addFolder = async (files: FileList) => {
    setAdding(true);
    setMessage("");
    const error = await uploadFolderToShared(
      tree.share.id,
      here,
      [...files].map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })),
    );
    setAdding(false);
    if (error) setMessage(error);
  };

  useEffect(() => {
    setEditing(false);
    setConflict(null);
    setMessage("");
  }, [active?.id]);

  // The surrounding vault panel renders the outline in embedded mode.
  const bodyId = active?.id;
  const bodyContent = active?.content;
  useEffect(() => {
    if (index) return;
    if (bodyId === undefined || bodyContent === undefined) {
      useSharedView.getState().setBody(null);
      return;
    }
    useSharedView.getState().setBody({ id: bodyId, content: bodyContent });
  }, [index, bodyId, bodyContent]);

  const patchDoc = (id: string, patch: Partial<PublishedDoc>) => {
    const { content, updatedAt, updatedBy } = patch;
    if (content !== undefined && updatedAt) {
      setTexts((current) => ({
        ...current,
        [id]: { content, updatedAt, updatedBy: updatedBy ?? current[id]?.updatedBy ?? "" },
      }));
    }
    onChange?.({
      ...tree,
      documents: tree.documents.map((document) =>
        document.id === id ? { ...document, ...patch } : document,
      ),
    });
  };

  /** Change the text without moving the caret away from the words it was by. */
  const replaceDraft = (next: string) => {
    // A save in progress calls this later: what is typed by then counts.
    const before = draftRef.current;
    const area = areaRef.current;
    const at = area && document.activeElement === area ? area : null;
    const caret = at
      ? [at.selectionStart, at.selectionEnd].map((x) => carryCaret(before, next, x))
      : null;
    flushSync(() => setDraft(next));
    if (at && caret) at.setSelectionRange(caret[0]!, caret[1]!);
  };

  /** Somebody else's version: it shows at once, joined with what is typed here. */
  const receive = (theirs: {
    title: string;
    content: string;
    updatedAt: number;
    updatedBy: string;
  }): boolean => {
    if (!active || saving) return false;
    if (editing && dirty) {
      const merged = mergeLive(active.content, draft, theirs.content);
      // Both changed the same words: saving asks which one stays.
      if (!merged.ok) return false;
      replaceDraft(merged.text);
    } else if (editing) replaceDraft(theirs.content);
    patchDoc(active.id, {
      title: theirs.title,
      content: theirs.content,
      updatedAt: new Date(theirs.updatedAt).toISOString(),
      updatedBy: theirs.updatedBy,
    });
    return true;
  };

  const save = async (base?: number) => {
    if (!active) return;
    const sent = draft;
    setSaving(true);
    setMessage("");
    try {
      const result = await editSharedDoc({
        data: {
          shareId: tree.share.id,
          docId: active.id,
          content: sent,
          baseUpdatedAt: base ?? Date.parse(active.updatedAt),
          // Keep the initial version as the server's concurrent-merge base.
          ...(base === undefined ? { baseContent: active.content } : {}),
        },
      });
      if (result.ok) {
        setConflict(null);
        patchDoc(active.id, {
          title: result.title,
          content: result.content,
          updatedAt: new Date(result.updatedAt).toISOString(),
          updatedBy: result.updatedBy,
        });
        // Continue from the version merged with another person's intervening save.
        const now = draftRef.current;
        if (result.content !== sent || now !== sent) {
          const joined = mergeLive(sent, now, result.content);
          if (joined.ok && joined.text !== now) replaceDraft(joined.text);
        }
        setMessage(
          result.merged ? t("Guardado junto con los cambios de otra persona") : t("Guardado"),
        );
      } else if ("conflict" in result && result.conflict) {
        const { current } = result;
        const joined =
          people.length > 0 && mergeLive(active.content, draftRef.current, current.content);
        if (joined && joined.ok) {
          // Typing together: keep both, on top of theirs; the next save sends it.
          replaceDraft(joined.text);
          patchDoc(active.id, {
            title: current.title,
            content: current.content,
            updatedAt: new Date(current.updatedAt).toISOString(),
            updatedBy: current.updatedBy,
          });
        } else setConflict(current);
      } else {
        setMessage(result.error);
      }
    } catch {
      setMessage(t("No se pudo guardar."));
    } finally {
      setSaving(false);
    }
  };

  // What is typed saves by itself after a pause; sooner with somebody else in the note.
  const saveRef = useRef(save);
  saveRef.current = save;
  // Leaving before that pause (closing the window, another document) saves it too.
  const unsaved = useRef<{
    shareId: string;
    docId: string;
    content: string;
    baseUpdatedAt: number;
    baseContent: string;
  } | null>(null);
  const openId = active?.id;
  const openText = active?.content;
  const openSaved = active?.updatedAt;
  useEffect(
    () => () => {
      const data = unsaved.current;
      unsaved.current = null;
      if (data) void editSharedDoc({ data }).catch(() => undefined);
    },
    [openId],
  );
  useEffect(() => {
    unsaved.current =
      dirty && !conflict && openId && openSaved && openText !== undefined
        ? {
            shareId: tree.share.id,
            docId: openId,
            content: draft,
            baseUpdatedAt: Date.parse(openSaved),
            baseContent: openText,
          }
        : null;
  }, [dirty, conflict, draft, openId, openText, openSaved, tree.share.id]);
  const together = people.length > 0;
  useEffect(() => {
    if (!dirty || saving || conflict) return;
    const timer = window.setTimeout(() => void saveRef.current(), together ? 500 : 1500);
    return () => window.clearTimeout(timer);
  }, [dirty, draft, saving, conflict, together]);

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      {single ? null : (
        <nav
          aria-label={t("Contenido compartido")}
          className={`max-h-56 shrink-0 overflow-y-auto border-b border-line bg-surface p-2 md:max-h-none md:w-72 md:border-r md:border-b-0 ${listOpen ? "" : "max-md:hidden"}`}
        >
          <Branch
            tree={tree}
            parentId={rootParent(tree)}
            depth={0}
            activeId={active?.id ?? null}
            onOpen={openDoc}
          />
          {ordered.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted">
              {t("Todavía no hay documentos publicados.")}
            </p>
          ) : null}
        </nav>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="@container relative z-30 shrink-0 border-b border-line">
          <div className="flex min-h-11 flex-wrap items-center gap-x-1 px-4 py-1 text-xs text-muted compact:pr-1 compact:pl-3 compact:py-0">
            {single ? null : (
              <button
                type="button"
                aria-label={t("Contenido compartido")}
                title={t("Contenido compartido")}
                aria-expanded={listOpen}
                onClick={() => setListOpen((open) => !open)}
                className={`grid size-9 shrink-0 place-items-center rounded-md hover:text-fg md:hidden ${listOpen ? "text-accent" : ""}`}
              >
                <PanelTop className="size-4" />
              </button>
            )}
            <Badge className="size-3.5 shrink-0 text-faint" />
            {active && trailTo(tree.portfolios, active.portfolioId).length > 0 ? (
              <span className="max-w-[45%] min-w-0 shrink compact:hidden">
                <PlaceTrail
                  steps={trailTo(tree.portfolios, active.portfolioId)}
                  onOpen={(portfolioId) =>
                    useDesktopWindows
                      .getState()
                      .open({ kind: "share", shareId: tree.share.id, portfolioId })
                  }
                />
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate">
              {active ? (
                <span className="font-medium text-fg compact:text-sm">{active.title}</span>
              ) : null}
              <span className={active ? "compact:hidden" : ""}>
                {active ? " · " : null}
                {t("Compartido por")} {tree.share.ownerName} ·{" "}
                {level === "admin"
                  ? t("Administrador")
                  : level === "edit"
                    ? t("Puedes editar")
                    : t("Solo lectura")}
                {active
                  ? ` · ${active.updatedBy || tree.share.ownerName} · ${formatDate(active.updatedAt)}`
                  : ""}
              </span>
            </span>
            {message ? (
              <span className={message.startsWith(t("Guardado")) ? "text-muted" : "text-danger"}>
                {t(message)}
              </span>
            ) : null}
            {active && !tree.share.token ? (
              <ViewersNow
                docId={active.id}
                shareId={tree.share.id}
                editing={
                  active.file
                    ? docWritable &&
                      Boolean(onChange) &&
                      editsInPlace(active.file.name, tree.share.id)
                    : editing
                }
                shared
                editors={people}
              />
            ) : null}
            <span ref={setSlot} className="flex items-center" />
            <PrintButton print={print} className="size-9" />
            <FullscreenButton className="!size-9" />
            <button
              type="button"
              aria-label={t("Más acciones")}
              title={t("Más acciones")}
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((open) => !open)}
              className={`hidden size-9 shrink-0 place-items-center rounded-md hover:text-fg compact:grid ${toolsOpen ? "text-accent" : ""}`}
            >
              <MoreHorizontal className="size-4" />
            </button>
            {canEdit ? (
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={t("Historial")}
                  title={t("Historial")}
                  onClick={() => setHistory(true)}
                  className="grid size-9 place-items-center rounded-md text-muted hover:text-fg"
                >
                  <History className="size-4" />
                </button>
                {editing ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(false);
                        setConflict(null);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:text-fg"
                    >
                      <BookOpen className="size-4" />
                      {dirty ? t("Descartar") : t("Leer")}
                    </button>
                    <button
                      type="button"
                      disabled={!dirty || saving}
                      onClick={() => void save()}
                      className="h-9 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-50"
                    >
                      {saving ? t("Guardando…") : t("Guardar")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(active?.content ?? "");
                      setMessage("");
                      setEditing(true);
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:text-fg"
                  >
                    <PenLine className="size-4" />
                    {t("Editar")}
                  </button>
                )}
              </span>
            ) : null}
            <div
              className={`flex flex-wrap items-center compact:basis-full ${toolsOpen ? "" : "compact:hidden"}`}
            >
              <p className="hidden w-full truncate py-1 compact:block">
                {t("Compartido por")} {tree.share.ownerName}
                {active ? ` · ${formatDate(active.updatedAt)}` : ""}
              </p>
              {index && canComment ? (
                <button
                  type="button"
                  aria-pressed={commentsOpen}
                  aria-label={t("Comentarios")}
                  title={t("Comentarios")}
                  onClick={() => setCommentsOpen((value) => !value)}
                  className={`inline-flex h-9 items-center gap-1 rounded-md px-2 ${commentsOpen ? "text-accent" : "text-muted hover:text-fg"}`}
                >
                  <MessageSquare className="size-4" />
                  {commentCount > 0 ? <span className="text-xs">{commentCount}</span> : null}
                </button>
              ) : null}
              {canAdd ? (
                <>
                  <button
                    type="button"
                    disabled={adding}
                    aria-label={t("Nueva nota en {0}", { 0: hereName })}
                    title={t("Nueva nota en {0}", { 0: hereName })}
                    onClick={() => void addNote()}
                    className="grid size-9 place-items-center rounded-md text-muted hover:text-fg disabled:opacity-50"
                  >
                    <FilePlus className="size-4" />
                  </button>
                  <button
                    type="button"
                    disabled={adding}
                    aria-label={t("Nuevo portafolio en {0}", { 0: hereName })}
                    title={t("Nuevo portafolio en {0}", { 0: hereName })}
                    onClick={() => setNaming("")}
                    className="grid size-9 place-items-center rounded-md text-muted hover:text-fg disabled:opacity-50"
                  >
                    <FolderPlus className="size-4" />
                  </button>
                  <label
                    aria-label={t("Subir archivo a {0}", { 0: hereName })}
                    title={t("Subir archivo a {0}", { 0: hereName })}
                    className={`grid size-9 cursor-pointer place-items-center rounded-md text-muted hover:text-fg ${adding ? "pointer-events-none opacity-50" : ""}`}
                  >
                    <Upload className="size-4" />
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(event) => {
                        if (event.target.files?.length) void addFiles(event.target.files);
                        event.target.value = "";
                      }}
                    />
                  </label>
                  <label
                    aria-label={t("Subir carpeta a {0}", { 0: hereName })}
                    title={t("Subir carpeta a {0}", { 0: hereName })}
                    className={`grid size-9 cursor-pointer place-items-center rounded-md text-muted hover:text-fg ${adding ? "pointer-events-none opacity-50" : ""}`}
                  >
                    <FolderUp className="size-4" />
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      ref={(node) => {
                        node?.setAttribute("webkitdirectory", "");
                        node?.setAttribute("directory", "");
                      }}
                      onChange={(event) => {
                        if (event.target.files?.length) void addFolder(event.target.files);
                        event.target.value = "";
                      }}
                    />
                  </label>
                </>
              ) : null}
              {linkAllowed && active ? (
                <button
                  type="button"
                  aria-label={t("Vincular")}
                  title={t("Vincular")}
                  onClick={() =>
                    useVault
                      .getState()
                      .setDialog({ type: "link", sourceId: active.id, shareId: tree.share.id })
                  }
                  className="grid size-9 place-items-center rounded-md text-muted hover:text-fg"
                >
                  <Link2 className="size-4" />
                </button>
              ) : null}
              {docWritable && onChange && tree.share.kind === "portfolio" && active ? (
                <button
                  type="button"
                  aria-label={t("Eliminar")}
                  title={t("Eliminar")}
                  onClick={() => setDeleting(true)}
                  className="grid size-9 place-items-center rounded-md text-muted hover:text-danger"
                >
                  <Trash2 className="size-4" />
                </button>
              ) : null}
              {showSpace ? (
                <button
                  type="button"
                  aria-label={t("Espacio y permisos")}
                  title={t("Espacio y permisos")}
                  onClick={() => {
                    if (!here) return;
                    useVault
                      .getState()
                      .setDialog({ type: "space", portfolioId: here, shareId: tree.share.id });
                  }}
                  className="grid size-9 place-items-center rounded-md text-muted hover:text-fg"
                >
                  <HardDrive className="size-4" />
                </button>
              ) : null}
              {graphable ? (
                <button
                  type="button"
                  aria-pressed={showGraph}
                  aria-label={t("Grafo")}
                  title={t("Grafo")}
                  onClick={() => setView((value) => (value === "graph" ? "doc" : "graph"))}
                  className={`grid size-9 place-items-center rounded-md ${showGraph ? "text-accent" : "text-muted hover:text-fg"}`}
                >
                  <Waypoints className="size-4" />
                </button>
              ) : null}
              {index && active && !showGraph ? (
                <button
                  type="button"
                  aria-pressed={contextOpen}
                  aria-label={t("Esquema y vínculos")}
                  title={t("Esquema y vínculos")}
                  onClick={() => setContextOpen((value) => !value)}
                  className={`grid size-9 place-items-center rounded-md ${contextOpen ? "text-accent" : "text-muted hover:text-fg"}`}
                >
                  <ListTree className="size-4" />
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {deleting && active ? (
          <Modal
            title={t("Eliminar «{0}»", { 0: active.title })}
            onClose={() => setDeleting(false)}
          >
            <p className="text-sm text-muted">
              {t(
                "Irá a la papelera de su dueño (en un espacio de trabajo, la de sus administradores), que puede recuperarlo.",
              )}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleting(false)}
                className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
              >
                {t("Cancelar")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDeleting(false);
                  void deleteFromShared(tree.share.id, active.id).then((error) => {
                    if (error) setMessage(error);
                  });
                }}
                className="h-11 rounded-md bg-danger px-4 text-sm font-medium text-accent-fg"
              >
                {t("Eliminar")}
              </button>
            </div>
          </Modal>
        ) : null}
        {naming !== null ? (
          <Modal
            title={t("Nuevo portafolio en {0}", { 0: hereName })}
            onClose={() => setNaming(null)}
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (naming.trim()) void addPortfolio(naming.trim());
              }}
            >
              <input
                autoFocus
                value={naming}
                onChange={(event) => setNaming(event.target.value)}
                maxLength={120}
                aria-label={t("Nombre del portafolio")}
                className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm text-fg"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNaming(null)}
                  className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
                >
                  {t("Cancelar")}
                </button>
                <button
                  type="submit"
                  disabled={!naming.trim() || adding}
                  className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
                >
                  {t("Crear")}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}
        {conflict && active ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-danger/40 bg-danger/10 px-4 py-2 text-sm sm:px-5">
            <span className="min-w-0 flex-1">
              {conflict.updatedBy || tree.share.ownerName}{" "}
              {t("cambió la nota mientras la editabas.")}
            </span>
            <button
              type="button"
              onClick={() => {
                patchDoc(active.id, {
                  content: conflict.content,
                  updatedAt: new Date(conflict.updatedAt).toISOString(),
                  updatedBy: conflict.updatedBy,
                });
                setDraft(conflict.content);
                setConflict(null);
              }}
              className="h-9 rounded-md px-3 text-sm text-fg hover:bg-elevated"
            >
              {t("Usar la suya")}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void save(conflict.updatedAt)}
              className="h-9 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-50"
            >
              {t("Guardar la mía")}
            </button>
          </div>
        ) : null}
        {history && active ? (
          <HistoryDialog
            docId={active.id}
            shareId={tree.share.id}
            canRestore={canEdit}
            onRestored={(result) => {
              patchDoc(active.id, {
                title: result.title,
                content: result.content,
                updatedAt: new Date(result.updatedAt).toISOString(),
              });
              setEditing(false);
            }}
            onClose={() => setHistory(false)}
          />
        ) : null}
        {showGraph ? (
          <div data-ui="shared-graph" className="min-h-0 flex-1">
            <GraphView
              onOpenNote={openDoc}
              source={{
                documents,
                portfolios: tree.portfolios,
                activeId: active?.id ?? null,
                onSelect: setActiveId,
                scope: graphScope,
                version: treeVersion(tree),
              }}
            />
          </div>
        ) : board && here && onOpenPortfolio ? (
          <SharedBoard
            tree={tree}
            portfolioId={here}
            rootId={sharedRoot}
            onOpenPortfolio={onOpenPortfolio}
            onOpenDoc={openDoc}
          />
        ) : !active ? (
          <p className="grid flex-1 place-items-center px-6 text-center text-sm text-muted">
            {tree.share.kind === "portfolio"
              ? t("Este portafolio está vacío.")
              : t("El contenido todavía no está disponible. Vuelve a intentarlo en unos segundos.")}
          </p>
        ) : active.kind === "file" && active.file ? (
          <FileToolsSlot.Provider value={slot}>
            <FileView
              title={active.title}
              file={active.file}
              docId={active.id}
              links={active.file}
              shareId={signedIn ? tree.share.id : undefined}
              canEdit={docWritable && Boolean(onChange)}
              pictures={{ ids: pictureIds, show: showPicture }}
              manual={{
                links: active.links ?? [],
                targetTitle: (id) =>
                  ordered.find((item) => item.id === id)?.title ??
                  tree.portfolios.find((item) => item.id === id)?.name,
                onOpen: (id) => {
                  if (ordered.some((item) => item.id === id)) openDoc(id);
                  else onOpenPortfolio?.(id);
                },
                onLink: linkAllowed
                  ? (anchor) =>
                      useVault.getState().setDialog({
                        type: "link",
                        sourceId: active.id,
                        anchor,
                        shareId: tree.share.id,
                      })
                  : undefined,
              }}
            />
          </FileToolsSlot.Provider>
        ) : missing ? (
          <p className="grid flex-1 place-items-center px-6 text-sm text-muted">
            {t("Este documento ya no está.")}
          </p>
        ) : loading ? (
          <p className="grid flex-1 place-items-center px-6 text-sm text-muted">{t("Cargando…")}</p>
        ) : editing ? (
          <div className="relative min-h-0 flex-1">
            <textarea
              ref={areaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                  event.preventDefault();
                  if (dirty && !saving) void save();
                }
              }}
              aria-label={t("Editar {0}", { 0: active.title })}
              spellCheck
              className={`absolute inset-0 h-full w-full resize-none bg-bg text-fg outline-none ${SHARED_TEXT}`}
            />
            <RemoteCarets people={people} text={draft} area={areaRef} className={SHARED_TEXT} />
          </div>
        ) : (
          <div ref={readRef} className="min-h-0 flex-1 overflow-y-auto">
            <MarkdownView
              source={active.content}
              title={active.title}
              noteExists={(name) => Boolean(byTitle(name))}
              externalImages={false}
              onWiki={(name) => {
                const target = byTitle(name);
                if (target) setActiveId(target.id);
              }}
              onTag={() => undefined}
            />
          </div>
        )}
      </div>
      {index && active && !showGraph && (contextOpen || (canComment && commentsOpen)) ? (
        <aside
          aria-label={t("Esquema y vínculos")}
          className="max-h-[45vh] shrink-0 space-y-5 overflow-y-auto border-t border-line bg-surface p-3 md:max-h-none md:w-80 md:border-t-0 md:border-l"
        >
          {contextOpen ? (
            <SharedContext
              document={{
                ...(documents.find((item) => item.id === active.id) ?? documents[0]!),
                content: active.content,
              }}
              documents={documents}
              portfolios={tree.portfolios}
              scope={graphScope}
              version={treeVersion(tree)}
              onOpen={(id, anchor) => {
                if (anchor) useVault.getState().setFocusAnchor({ docId: id, anchor });
                if (ordered.some((item) => item.id === id)) openDoc(id);
                else onOpenPortfolio?.(id);
              }}
              onLink={
                linkAllowed
                  ? () =>
                      useVault
                        .getState()
                        .setDialog({ type: "link", sourceId: active.id, shareId: tree.share.id })
                  : undefined
              }
              onUnlink={
                linkAllowed
                  ? (link) => void commitSharedLink(tree.share.id, active.id, { remove: link })
                  : undefined
              }
            />
          ) : null}
          {canComment && commentsOpen ? (
            <section>
              <p className="mb-2 flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted uppercase">
                <MessageSquare className="size-3.5" />
                {t("Comentarios")}
              </p>
              <Comments docId={active.id} shareId={tree.share.id} onCount={setCommentCount} />
            </section>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}

function Branch({
  tree,
  parentId,
  depth,
  activeId,
  onOpen,
}: {
  tree: SharedTree;
  parentId: string | null;
  depth: number;
  activeId: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ul>
      {childrenOf(tree, parentId).map((portfolio) => (
        <li key={portfolio.id}>
          <p
            className="flex h-9 items-center gap-1.5 text-sm font-medium text-fg"
            style={{ paddingLeft: depth * 12 }}
          >
            <ChevronRight className="size-3.5 rotate-90 text-faint" />
            <FolderOpen className="size-3.5 text-faint" />
            <span className="truncate">{portfolio.name}</span>
          </p>
          <ul>
            {docsIn(tree, portfolio.id).map((document) => {
              const Icon = document.kind === "file" ? File : FileText;
              const on = document.id === activeId;
              return (
                <li key={document.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(document.id)}
                    aria-current={on ? "page" : undefined}
                    className={`flex h-9 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm ${
                      on ? "bg-elevated text-fg" : "text-muted hover:bg-elevated hover:text-fg"
                    }`}
                    style={{ paddingLeft: depth * 12 + 28 }}
                  >
                    <Icon className={`size-3.5 shrink-0 ${on ? "text-accent" : "text-faint"}`} />
                    <span className="truncate">{document.title}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <Branch
            tree={tree}
            parentId={portfolio.id}
            depth={depth + 1}
            activeId={activeId}
            onOpen={onOpen}
          />
        </li>
      ))}
    </ul>
  );
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(intl(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
