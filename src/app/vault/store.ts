import { uuid } from "@/lib/uuid";
import { create } from "zustand";
import { canLink } from "@/app/manual-links";
import { actorName } from "@/app/actor";
import { findByTitle, replaceWikiTitle } from "@/domain/vault/links";
import { isTextAnchor, linkKey, type TextAnchor } from "@/domain/vault/anchor";
import {
  dropTail,
  forgetLarge,
  isLarge,
  readLarge,
  releaseLarge,
  saveLarge,
  saveTail,
  tooLarge,
  type LargeVault,
} from "./large-copy";
import type { SearchPlace } from "@/domain/search-text";
import { migrateLegacyVault, nestSamplePortfolios } from "@/domain/vault/migrate";
import { PERMISSION, deletePermission } from "@/domain/permissions";
import type { FolderColor } from "@/domain/vault/folder-colors";
import { cascadeDeletes, descendantIds } from "@/domain/vault/portfolios";
import { climb, expandTo, landingAfterDelete } from "@/domain/vault/nav";
import {
  type DialogState,
  type Document,
  type ManualKind,
  type ManualLink,
  type Portfolio,
  type SyncBase,
  type ViewMode,
} from "@/domain/vault/types";
import { can, subscribePermissions } from "@/app/permissions";
import { heldAdminId } from "@/app/vault-hold";
import { recordDeletes } from "./pending-deletes";
import { createSeed } from "./seed";
import { t } from "@/app/i18n";

/**
 * Each user stores their vault under grafito.v2:<userId>. Legacy unscoped browser storage is
 * adopted once by the administrator and then removed.
 */
const STORAGE_PREFIX = "grafito.v2:";
const SHARED_KEY = "grafito.v2";
const LEGACY_KEY = "grafito.v1";

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

/**
 * A new unsaved note remains local until edited. Leaving it with no content and its original
 * title discards it; see isBlankDraft.
 */
export type Draft = { id: string; title: string };

type Persisted = {
  documents: Document[];
  portfolios: Portfolio[];
  activeId: string | null;
  mode: ViewMode;
  draft?: Draft | null;
};

/** Whether the document is the untouched new draft, excluded from persistence and upload. */
export function isBlankDraft(draft: Draft | null | undefined, document: Document): boolean {
  return Boolean(
    draft &&
    draft.id === document.id &&
    document.kind === "markdown" &&
    !document.content.trim() &&
    document.title === draft.title,
  );
}

function isDocument(value: unknown): value is Document {
  if (!value || typeof value !== "object") return false;
  const document = value as Partial<Document>;
  return (
    typeof document.id === "string" &&
    typeof document.title === "string" &&
    (document.kind === "markdown" || document.kind === "file") &&
    typeof document.content === "string"
  );
}

const AUTHOR = "Administrador";

function authorOf(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : AUTHOR;
}

/**
 * Mark a local change. On the first note edit since synchronization, retain its server base
 * version for concurrent merging.
 */
function mark(document: Document): { updatedAt: number; updatedBy: string; base?: SyncBase } {
  const stamp = { updatedAt: Date.now(), updatedBy: actorName() };
  if (document.kind !== "markdown") return stamp;
  return {
    ...stamp,
    base: document.base ?? {
      content: document.content,
      title: document.title,
      updatedAt: document.updatedAt,
    },
  };
}

function born(): { createdAt: number; updatedAt: number; createdBy: string; updatedBy: string } {
  const now = Date.now();
  const who = actorName();
  return { createdAt: now, updatedAt: now, createdBy: who, updatedBy: who };
}

function normalize(document: Document): Document {
  const links = Array.isArray(document.links)
    ? document.links
        .filter(
          (link) =>
            link &&
            typeof link.targetId === "string" &&
            (link.kind === "referencia" || link.kind === "llama"),
        )
        .map((link) =>
          link.anchor && !isTextAnchor(link.anchor)
            ? { targetId: link.targetId, kind: link.kind }
            : link,
        )
    : [];
  return {
    id: document.id,
    title: document.title,
    portfolioId: typeof document.portfolioId === "string" ? document.portfolioId : null,
    kind: document.kind,
    content: document.content,
    file:
      document.file &&
      typeof document.file.name === "string" &&
      typeof document.file.mime === "string" &&
      (typeof document.file.key === "string" || typeof document.file.dataUrl === "string")
        ? document.file
        : null,
    links,
    createdAt: Number(document.createdAt) || Date.now(),
    updatedAt: Number(document.updatedAt) || Date.now(),
    createdBy: authorOf(document.createdBy),
    updatedBy: authorOf(document.updatedBy),
    pinned: Boolean(document.pinned),
    // The initial push may still be pending when the browser restores a draft.
    ...(typeof document.derivedFrom === "string" &&
    document.derivedFrom.length > 0 &&
    document.derivedFrom.length <= 80
      ? { derivedFrom: document.derivedFrom }
      : {}),
    ...(document.base && typeof document.base.content === "string" ? { base: document.base } : {}),
  };
}

function isPortfolio(value: unknown): value is Portfolio {
  if (!value || typeof value !== "object") return false;
  const portfolio = value as Partial<Portfolio>;
  return typeof portfolio.id === "string" && typeof portfolio.name === "string";
}

function parseSaved(raw: string): Persisted | null {
  const data = JSON.parse(raw) as Partial<Persisted>;
  if (!Array.isArray(data.documents)) return null;
  // An empty vault is a saved vault: treating it as missing brought the sample back.
  return checked({
    ...data,
    documents: data.documents.filter(isDocument).map(normalize),
    portfolios: Array.isArray(data.portfolios) ? data.portfolios.filter(isPortfolio) : [],
  });
}

/** The saved view, if what it points to is still there. */
function checked(
  data: Partial<Persisted> & Pick<Persisted, "documents" | "portfolios">,
): Persisted {
  const { documents, portfolios } = data;
  // Preserve the personal-root view after reload. If the previous document is missing, do not open an arbitrary replacement.
  const activeId = documents.some((document) => document.id === data.activeId)
    ? (data.activeId as string)
    : null;
  const mode: ViewMode =
    data.mode === "edit" || data.mode === "split" || data.mode === "read" ? data.mode : "read";
  const draft =
    data.draft && typeof data.draft.id === "string" && typeof data.draft.title === "string"
      ? data.draft
      : null;
  return { documents, portfolios, activeId, mode, draft };
}

/** Legacy browser-wide vault, if present. */
function loadShared(): Persisted | null {
  const current = localStorage.getItem(SHARED_KEY);
  if (current) return parseSaved(current);
  const legacy = localStorage.getItem(LEGACY_KEY);
  return legacy ? migrateLegacyVault(JSON.parse(legacy)) : null;
}

/** Load userId's saved vault, or adopt the legacy shared vault when allowed, marking adopted=true. */
function loadSaved(
  userId: string,
  adoptShared: boolean,
): { saved: Persisted | null; adopted: boolean } {
  if (typeof window === "undefined") return { saved: null, adopted: false };
  try {
    const own = localStorage.getItem(storageKey(userId));
    if (own) return { saved: parseSaved(own), adopted: false };
    if (!adoptShared) return { saved: null, adopted: false };
    const shared = loadShared();
    return { saved: shared, adopted: shared !== null };
  } catch {
    return { saved: null, adopted: false };
  }
}

function forgetShared(): void {
  try {
    localStorage.removeItem(SHARED_KEY);
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
}

function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function titleTaken(
  documents: Document[],
  title: string,
  portfolioId: string | null,
  kind: "markdown" | "file",
  exceptId?: string,
): boolean {
  return documents.some((document) => {
    if (document.id === exceptId) return false;
    if (!sameTitle(document.title, title)) return false;
    if (kind === "file") return document.portfolioId === portfolioId;
    if (document.kind === "markdown") return true;
    return document.portfolioId === portfolioId;
  });
}

function uniqueTitle(
  documents: Document[],
  base: string,
  portfolioId: string | null,
  kind: "markdown" | "file",
  exceptId?: string,
): string {
  const clean = base.trim() || t("Sin título");
  if (!titleTaken(documents, clean, portfolioId, kind, exceptId)) return clean;
  let index = 2;
  while (titleTaken(documents, `${clean} ${index}`, portfolioId, kind, exceptId)) index += 1;
  return `${clean} ${index}`;
}

function withTitle(documents: Document[], id: string, title: string): Document[] {
  const current = documents.find((document) => document.id === id);
  if (!current || current.title === title) return documents;
  return documents.map((document) => {
    if (document.id === id) {
      let content = document.content;
      const heading = `# ${current.title}`;
      if (document.kind === "markdown" && content.startsWith(heading)) {
        content = `# ${title}${content.slice(heading.length)}`;
      }
      return {
        ...document,
        title,
        content:
          document.kind === "markdown" ? replaceWikiTitle(content, current.title, title) : content,
        ...mark(document),
      };
    }
    if (document.kind !== "markdown") return document;
    const content = replaceWikiTitle(document.content, current.title, title);
    return content === document.content ? document : { ...document, content, ...mark(document) };
  });
}

type VaultState = Persisted & {
  selectedPortfolioId: string | null;
  rootPicked: boolean;
  /**
   * Highlight a folder only when the last directory selection was a folder. selectedPortfolioId
   * still controls destinations for new notes and uploads.
   */
  folderPicked: boolean;
  collapsed: Record<string, boolean>;
  query: string;
  tag: string | null;
  graph: boolean;
  palette: boolean;
  dialog: DialogState;
  /** Owner of the in-memory vault; null until openVaultFor. */
  owner: string | null;
  /** The owner's vault has loaded and may be persisted. */
  hydrated: boolean;
  /** The in-memory vault is seeded sample data, not previously saved browser data. */
  seeded: boolean;
  /** Apply server changes from synchronization, MCP or the API. */
  applyRemote: (changes: {
    docs: Document[];
    deletedDocs: string[];
    portfolios: Portfolio[];
    deletedPortfolios: string[];
    /** Written here and not on the server yet: a portfolio deleted elsewhere does not take it. */
    unsent?: { docs: ReadonlySet<string>; portfolios: ReadonlySet<string> };
  }) => void;
  /** Replace the whole vault with the server version. */
  replaceVault: (documents: Document[], portfolios: Portfolio[]) => void;
  /**
   * Server versions of concurrently edited notes that could not merge, retained until conflict
   * resolution; see sync.ts.
   */
  conflicts: Record<string, Document>;
  setConflict: (doc: Document) => void;
  /** Put merged text in a note being edited; what is not yet saved now starts from `theirs`. */
  rebase: (id: string, content: string, theirs: Document) => void;
  clearConflict: (id: string) => void;
  /**
   * After upload, the uploaded state becomes the server base. If edited during upload, retain
   * the newer local change against that base.
   */
  markSynced: (pushed: Document[]) => void;
  /** Load a user's vault or sample data if absent. */
  /** At once, or when the promise is fulfilled if the copy is a big one (large-copy.ts). */
  openVaultFor: (userId: string) => void | Promise<void>;
  /** Persist and unload the in-memory vault on exit. */
  closeVault: () => void;
  setActive: (id: string) => void;
  selectInGraph: (id: string) => void;
  setMode: (mode: ViewMode) => void;
  setQuery: (query: string) => void;
  setTag: (tag: string | null) => void;
  setGraph: (graph: boolean) => void;
  toggleGraph: () => void;
  setPalette: (palette: boolean) => void;
  setDialog: (dialog: DialogState) => void;
  setSelectedPortfolio: (id: string | null) => void;
  clearSelection: () => void;
  /** Return home with no open note, graph, filter or dialogs. */
  showStart: () => void;
  toggleCollapsed: (id: string) => void;
  updateContent: (id: string, content: string) => void;
  rename: (id: string, title: string) => boolean;
  togglePin: (id: string) => void;
  toggleTask: (id: string, line: number) => void;
  createDocument: (
    portfolioId?: string | null,
    title?: string,
    content?: string,
    /** quiet leaves selection and folding alone, for background uploads. */
    options?: { open?: boolean; quiet?: boolean; derivedFrom?: string },
  ) => string;
  createPortfolio: (
    parentId: string | null,
    name: string,
    options?: { quiet?: boolean },
  ) => string | null;
  /**
   * Show folders and documents the server already stored (a background upload): nothing is
   * selected or unfolded, and synchronization does not send them again (see sync.ts markKnown).
   */
  addImported: (items: { docs?: Document[]; portfolios?: Portfolio[] }) => void;
  /** A free title for a new document of that kind in portfolioId. */
  freeTitle: (portfolioId: string | null, base: string, kind: "markdown" | "file") => string;
  deleteDocument: (id: string) => void;
  deletePortfolio: (id: string) => void;
  /** Move selected doc:<id> and port:<id> entries, including descendants, to trash. */
  deleteMany: (keys: string[]) => void;
  moveDocument: (id: string, portfolioId: string | null) => void;
  movePortfolio: (id: string, parentId: string | null) => void;
  /**
   * Move multiple documents and portfolios. Return titles blocked by document-name collisions
   * at the destination.
   */
  moveMany: (
    items: { kind: "document" | "portfolio"; id: string }[],
    target: string | null,
  ) => string[];
  renamePortfolio: (id: string, name: string) => boolean;
  colorPortfolios: (ids: readonly string[], color: FolderColor) => void;
  resolveMove: (action: "replace" | "rename") => void;
  /** An anchor makes the link originate from a file phrase; multiple phrases may link to one target. */
  /**
   * sourceId may identify a note, file or portfolio. extra identifies portfolio targets or
   * shared targets through shareId.
   */
  addManualLink: (
    sourceId: string,
    targetId: string,
    kind: ManualKind,
    anchor?: TextAnchor,
    extra?: Pick<ManualLink, "target" | "shareId">,
  ) => void;
  removeManualLink: (sourceId: string, link: Pick<ManualLink, "targetId" | "anchor">) => void;
  /** Portfolio description shown on its page. */
  /**
   * Prune links for shareId when their targets are absent from keep; null removes all links
   * after access loss.
   */
  pruneShareLinks: (shareId: string, keep: Set<string> | null) => void;
  /** Linked phrase to reveal when opening a file from mentions. */
  focusAnchor: { docId: string; anchor: TextAnchor } | null;
  setFocusAnchor: (focus: { docId: string; anchor: TextAnchor } | null) => void;
  /** What the search found in the document it opens: the document goes to it once it is shown. */
  searchPlace: SearchPlace | null;
  setSearchPlace: (place: SearchPlace | null) => void;
  openTitle: (title: string) => void;
  duplicate: (id: string) => void;
  importNote: (title: string, content: string, portfolioId?: string | null, open?: boolean) => void;
  closeActive: () => void;
  reset: () => void;
  /** «Restaurar el ejemplo» asked for the sample back; the next push says so to the server. */
  restoreSample: boolean;
};

/** Newly opened vault state: saved or sample data and a clean UI. */
function freshVault(saved: Persisted | null) {
  const seed = createSeed();
  return {
    documents: saved?.documents ?? seed.documents,
    portfolios: saved?.portfolios ?? seed.portfolios,
    activeId: saved ? saved.activeId : seed.activeId,
    mode: saved?.mode ?? ("read" as ViewMode),
    draft: saved?.draft ?? null,
    selectedPortfolioId: "p-inicio" as string | null,
    rootPicked: false,
    folderPicked: false,
    collapsed: {} as Record<string, boolean>,
    query: "",
    tag: null,
    graph: false,
    palette: false,
    dialog: null as DialogState,
  };
}

/** Remove a person's vault from this browser; the server keeps it. */
export async function forgetVault(userId: string): Promise<void> {
  localStorage.removeItem(storageKey(userId));
  await forgetLarge(userId);
}

type Unsent = (userId: string, kind: "docs" | "portfolios", item: Document | Portfolio) => boolean;
let unsentTo: Unsent = () => true;
/** sync.ts knows what the server has, and imports this module. */
export function tellUnsent(ask: Unsent): void {
  unsentTo = ask;
}

type Kept = Pick<VaultState, keyof Persisted>;
const largeVault = (state: Kept): LargeVault => ({
  docs: state.documents,
  portfolios: state.portfolios,
  rest: { activeId: state.activeId, mode: state.mode, draft: state.draft },
});

/** Save the copy of a big vault: how it is when its turn comes, or how it was on closing. */
export function keepLargeCopy(owner: string): void {
  const closing = useVault.getState();
  if (closing.owner !== owner || !closing.hydrated || closing.seeded) return;
  saveLarge(owner, () => {
    const now = useVault.getState();
    return largeVault(now.owner === owner && now.hydrated && !now.seeded ? now : closing);
  });
}

/** Read the copy of a big vault, checked like a small one. */
async function loadLarge(userId: string): Promise<Persisted | null> {
  const copy = await readLarge(userId, {
    docs: (value) => (isDocument(value) ? normalize(value) : null),
    portfolios: (value) => (isPortfolio(value) ? value : null),
  });
  if (!copy) return null;
  return checked({ ...(copy.rest as Partial<Persisted>), ...copy, documents: copy.docs });
}

/** The big vault being read, if any. */
let opening: { userId: string; done: Promise<void> } | null = null;

function persist(state: Pick<VaultState, "owner" | "hydrated" | "seeded" | keyof Persisted>): void {
  if (!state.hydrated || !state.owner) return;
  // The sample shown until the first synchronization is not this person's vault: kept, the next
  // visit would send it to a server that already has theirs.
  if (state.seeded) return;
  if (isLarge(state.owner) || tooLarge(state.owner, state.documents)) {
    // An older small copy would be read as if it were current.
    localStorage.removeItem(storageKey(state.owner));
    keepLargeCopy(state.owner);
    return;
  }
  const payload: Persisted = {
    documents: state.documents,
    portfolios: state.portfolios,
    activeId: state.activeId,
    mode: state.mode,
    draft: state.draft,
  };
  try {
    localStorage.setItem(storageKey(state.owner), JSON.stringify(payload));
  } catch (error) {
    // The vault no longer fits in this browser's storage. An older copy left behind would be
    // read on the next visit as if it were current; drop it, so that visit loads the vault from
    // the server instead (see sync.ts). The server already has what was synchronized.
    let dropped = true;
    try {
      localStorage.removeItem(storageKey(state.owner));
    } catch {
      // Storage is unavailable altogether: there is no copy to go stale either.
      dropped = false;
    }
    console.warn("[vault] local copy not saved; the next visit loads it from the server", {
      documents: payload.documents.length,
      error: error instanceof Error ? error.name : "error",
      dropped,
    });
  }
}

export const useVault = create<VaultState>((set, get) => ({
  ...freshVault(null),
  owner: null,
  hydrated: false,
  seeded: false,

  openVaultFor: (userId) => {
    if (get().owner === userId && get().hydrated) return;
    if (opening?.userId === userId) return opening.done;
    const before = get().owner;
    persist(get());
    if (before) void releaseLarge(before);
    if (isLarge(userId)) {
      // Nobody's until it is read: neither shown nor synchronized.
      if (before) set({ ...freshVault(null), owner: null, hydrated: false, seeded: false });
      const mine: typeof opening = { userId, done: Promise.resolve() };
      opening = mine;
      mine.done = loadLarge(userId).then((copy) => {
        if (opening !== mine) return;
        opening = null;
        set({ ...freshVault(copy), owner: userId, hydrated: true, seeded: !copy });
        settleDraft();
      });
      return mine.done;
    }
    opening = null;
    // Only administrators inherit legacy browser-wide vaults.
    const { saved, adopted } = loadSaved(userId, heldAdminId() === userId);
    const nested = saved ? nestSamplePortfolios(saved.portfolios) : null;
    set({
      ...freshVault(nested && saved ? { ...saved, portfolios: nested } : saved),
      owner: userId,
      hydrated: true,
      seeded: !saved,
    });
    settleDraft();
    if (nested) persist(get());
    if (adopted) {
      persist(get());
      forgetShared();
    }
  },

  closeVault: () => {
    const { owner } = get();
    persist(get());
    if (owner) void releaseLarge(owner);
    if (opening) void releaseLarge(opening.userId);
    opening = null;
    set({ ...freshVault(null), owner: null, hydrated: false, seeded: false });
  },

  applyRemote: (changes) => {
    // A portfolio deleted elsewhere takes what is below it along, here too.
    const kept = cascadeDeletes(
      get().portfolios,
      get().documents,
      { portfolios: changes.deletedPortfolios, documents: changes.deletedDocs },
      {
        portfolios: changes.unsent?.portfolios ?? new Set(),
        documents: changes.unsent?.docs ?? new Set(),
      },
    );
    const keptDocs = new Set(kept.documents.map((document) => document.id));
    const gone = new Set(
      get()
        .documents.filter((document) => !keptDocs.has(document.id))
        .map((document) => document.id),
    );
    for (const id of changes.deletedDocs) gone.add(id);
    const incoming = new Map(changes.docs.map((document) => [document.id, normalize(document)]));
    const documents = kept.documents.map((document) => incoming.get(document.id) ?? document);
    const known = new Set(documents.map((document) => document.id));
    for (const document of incoming.values())
      if (!known.has(document.id)) documents.unshift(document);
    const folders = new Map(changes.portfolios.map((portfolio) => [portfolio.id, portfolio]));
    const portfolios = kept.portfolios.map((portfolio) => folders.get(portfolio.id) ?? portfolio);
    const knownFolders = new Set(portfolios.map((portfolio) => portfolio.id));
    for (const portfolio of folders.values())
      if (!knownFolders.has(portfolio.id)) portfolios.push(portfolio);
    const activeId = get().activeId;
    set({
      documents,
      portfolios,
      activeId: activeId && gone.has(activeId) ? null : activeId,
      seeded: false,
    });
  },

  conflicts: {},

  setConflict: (doc) => set({ conflicts: { ...get().conflicts, [doc.id]: doc } }),

  rebase: (id, content, theirs) =>
    set((state) => ({
      documents: state.documents.map((document) =>
        document.id === id
          ? {
              ...document,
              content,
              base: {
                content: theirs.content,
                title: theirs.title,
                updatedAt: theirs.updatedAt,
              },
            }
          : document,
      ),
    })),

  clearConflict: (id) => {
    const { [id]: _gone, ...rest } = get().conflicts;
    set({ conflicts: rest });
  },

  markSynced: (pushed) => {
    const sent = new Map(pushed.map((doc) => [doc.id, doc]));
    let touched = false;
    const documents = get().documents.map((document) => {
      const doc = sent.get(document.id);
      if (!doc || !document.base) return document;
      touched = true;
      if (document === doc) {
        const { base: _base, ...synced } = document;
        return synced;
      }
      return {
        ...document,
        base: { content: doc.content, title: doc.title, updatedAt: doc.updatedAt },
      };
    });
    if (touched) set({ documents });
  },

  replaceVault: (documents, portfolios) => {
    const activeId = get().activeId;
    set({
      documents: documents.map(normalize),
      portfolios,
      activeId: documents.some((document) => document.id === activeId) ? activeId : null,
      seeded: false,
    });
  },

  setActive: (id) => {
    const state = get();
    const portfolioId = state.documents.find((document) => document.id === id)?.portfolioId ?? null;
    set({
      activeId: id,
      graph: false,
      palette: false,
      folderPicked: false,
      collapsed: expandTo(state.collapsed, state.portfolios, portfolioId),
    });
  },
  selectInGraph: (id) => {
    const state = get();
    const portfolioId = state.documents.find((document) => document.id === id)?.portfolioId ?? null;
    set({
      activeId: id,
      palette: false,
      folderPicked: false,
      collapsed: expandTo(state.collapsed, state.portfolios, portfolioId),
    });
  },
  closeActive: () => set({ activeId: null, graph: false }),
  setMode: (mode) => {
    if (mode !== "read" && !can(PERMISSION.notesEdit)) return;
    set({ mode });
  },
  setQuery: (query) => set({ query }),
  setTag: (tag) => set({ tag, palette: false }),
  setGraph: (graph) => {
    if (graph && !can(PERMISSION.graphView)) return;
    set({ graph, palette: false });
  },
  toggleGraph: () => get().setGraph(!get().graph),
  setPalette: (palette) => set({ palette }),
  setDialog: (dialog) => set({ dialog, palette: false }),
  setSelectedPortfolio: (id) =>
    set({ selectedPortfolioId: id, rootPicked: id === null, folderPicked: true }),
  clearSelection: () =>
    set({
      activeId: null,
      graph: false,
      selectedPortfolioId: null,
      rootPicked: false,
      folderPicked: false,
    }),
  showStart: () =>
    set({
      activeId: null,
      graph: false,
      selectedPortfolioId: null,
      rootPicked: false,
      folderPicked: false,
      palette: false,
      dialog: null,
      query: "",
      tag: null,
    }),
  toggleCollapsed: (id) =>
    set((state) => ({ collapsed: { ...state.collapsed, [id]: !state.collapsed[id] } })),

  updateContent: (id, content) => {
    if (!can(PERMISSION.notesEdit)) return;
    set((state) => ({
      documents: state.documents.map((document) =>
        document.id === id ? { ...document, content, ...mark(document) } : document,
      ),
    }));
  },

  rename: (id, raw) => {
    if (!can(PERMISSION.notesEdit)) return false;
    const title = raw.trim();
    if (!title) return false;
    const current = get().documents.find((document) => document.id === id);
    if (!current) return false;
    if (current.title === title) return true;
    if (titleTaken(get().documents, title, current.portfolioId, current.kind, id)) return false;
    set({ documents: withTitle(get().documents, id, title) });
    return true;
  },

  togglePin: (id) =>
    set((state) => ({
      documents: state.documents.map((document) =>
        document.id === id ? { ...document, pinned: !document.pinned } : document,
      ),
    })),

  toggleTask: (id, line) => {
    if (!can(PERMISSION.notesEdit)) return;
    set((state) => ({
      documents: state.documents.map((document) => {
        if (document.id !== id || document.kind !== "markdown") return document;
        const lines = document.content.split("\n");
        const current = lines[line];
        if (!current) return document;
        lines[line] = current.includes("[ ]")
          ? current.replace("[ ]", "[x]")
          : current.replace(/\[(x|X)\]/, "[ ]");
        return { ...document, content: lines.join("\n"), ...mark(document) };
      }),
    }));
  },

  createDocument: (portfolioId, title, content, options) => {
    if (!can(PERMISSION.notesCreate)) return "";
    const target = portfolioId === undefined ? get().selectedPortfolioId : portfolioId;
    const name = uniqueTitle(get().documents, title?.trim() || t("Sin título"), target, "markdown");
    // Without supplied content, a new note starts as a blank Draft.
    const blank = content === undefined;
    const open = options?.open !== false;
    const created = born();
    if (options?.derivedFrom) {
      const parent = get().documents.find((doc) => doc.id === options.derivedFrom);
      if (parent && parent.createdAt === created.createdAt) {
        // Break a same-millisecond tie without relying on the order of two random IDs.
        created.createdAt++;
        created.updatedAt++;
      }
    }
    const document: Document = {
      id: uuid(),
      title: name,
      ...(options?.derivedFrom ? { derivedFrom: options.derivedFrom } : {}),
      portfolioId: target,
      kind: "markdown",
      content: content ?? "",
      file: null,
      links: [],
      ...created,
      pinned: false,
    };
    set({
      documents: [document, ...get().documents],
      ...(open
        ? {
            activeId: document.id,
            folderPicked: false,
            graph: false,
            palette: false,
            ...(blank ? { draft: { id: document.id, title: name } } : {}),
          }
        : {}),
      ...(options?.quiet
        ? {}
        : {
            selectedPortfolioId: target,
            collapsed: expandTo(get().collapsed, get().portfolios, target),
          }),
    });
    return document.id;
  },

  createPortfolio: (parentId, name, options) => {
    if (!can(PERMISSION.portfoliosManage)) return null;
    const clean = name.trim().replace(/[\\/]/g, "");
    if (!clean) return null;
    const id = uuid();
    if (options?.quiet) {
      set({ portfolios: [...get().portfolios, { id, name: clean, parentId }] });
      return id;
    }
    set({
      portfolios: [...get().portfolios, { id, name: clean, parentId }],
      selectedPortfolioId: id,
      dialog: null,
      collapsed: { ...get().collapsed, [id]: false, ...(parentId ? { [parentId]: false } : {}) },
    });
    return id;
  },

  addImported: ({ docs = [], portfolios = [] }) => {
    if (docs.length + portfolios.length === 0) return;
    const state = get();
    const incoming = new Map(docs.map((document) => [document.id, normalize(document)]));
    const documents = state.documents.map((document) => {
      const next = incoming.get(document.id);
      if (!next) return document;
      incoming.delete(document.id);
      return next;
    });
    const folders = new Map(portfolios.map((portfolio) => [portfolio.id, portfolio]));
    const nextPortfolios = state.portfolios.map((portfolio) => {
      const next = folders.get(portfolio.id);
      if (!next) return portfolio;
      folders.delete(portfolio.id);
      return next;
    });
    set({
      documents: incoming.size > 0 ? [...incoming.values(), ...documents] : documents,
      portfolios: folders.size > 0 ? [...nextPortfolios, ...folders.values()] : nextPortfolios,
    });
  },

  freeTitle: (portfolioId, base, kind) => uniqueTitle(get().documents, base, portfolioId, kind),

  deleteDocument: (id) => {
    const state = get();
    const target = state.documents.find((document) => document.id === id);
    if (!target || !can(deletePermission(target.kind))) return;
    const removed = new Set([id]);
    recordDeletes(state.owner, removed);
    // Links from other documents to it are taken out by the server, which keeps them so a
    // restore puts them back (server/vault.ts detachLinks).
    const documents = state.documents.filter((document) => document.id !== id);
    const landing = landingAfterDelete({
      activeId: state.activeId,
      folderPicked: state.folderPicked,
      selectedPortfolioId: state.selectedPortfolioId,
      removedDocs: removed,
      removedPortfolios: new Set(),
      activeDocPortfolioId: target.portfolioId,
      portfolios: state.portfolios,
    });
    set({ documents, dialog: null, ...(landing ?? {}) });
  },

  deleteMany: (keys) => {
    const state = get();
    const removedPortfolios = new Set<string>();
    if (can(PERMISSION.portfoliosManage)) {
      for (const key of keys) {
        if (!key.startsWith("port:")) continue;
        for (const id of descendantIds(state.portfolios, key.slice(5))) removedPortfolios.add(id);
      }
    }
    const removedDocs = new Set<string>();
    for (const document of state.documents) {
      if (document.portfolioId && removedPortfolios.has(document.portfolioId))
        removedDocs.add(document.id);
    }
    for (const key of keys) {
      if (!key.startsWith("doc:")) continue;
      const document = state.documents.find((item) => item.id === key.slice(4));
      if (document && can(deletePermission(document.kind))) removedDocs.add(document.id);
    }
    recordDeletes(state.owner, removedDocs, removedPortfolios);
    // Links to what is deleted are taken out (and kept for a restore) by the server.
    const documents = state.documents.filter((document) => !removedDocs.has(document.id));
    const portfolios = state.portfolios.filter((portfolio) => !removedPortfolios.has(portfolio.id));
    const active = state.documents.find((document) => document.id === state.activeId);
    const landing = landingAfterDelete({
      activeId: state.activeId,
      folderPicked: state.folderPicked,
      selectedPortfolioId: state.selectedPortfolioId,
      removedDocs,
      removedPortfolios,
      activeDocPortfolioId: active?.portfolioId ?? null,
      portfolios: state.portfolios,
    });
    const selected = landing
      ? landing.selectedPortfolioId
      : state.selectedPortfolioId && removedPortfolios.has(state.selectedPortfolioId)
        ? climb(state.selectedPortfolioId, removedPortfolios, state.portfolios)
        : state.selectedPortfolioId;
    set({
      documents,
      portfolios,
      dialog: null,
      ...(landing ?? { selectedPortfolioId: selected }),
    });
  },

  deletePortfolio: (id) => {
    get().deleteMany([`port:${id}`]);
  },

  moveDocument: (id, portfolioId) => {
    if (!can(PERMISSION.portfoliosManage)) return;
    const current = get().documents.find((document) => document.id === id);
    if (!current || current.portfolioId === portfolioId) return;
    if (portfolioId && !get().portfolios.some((portfolio) => portfolio.id === portfolioId)) return;
    const existing = get().documents.find(
      (document) =>
        document.id !== id &&
        document.portfolioId === portfolioId &&
        sameTitle(document.title, current.title),
    );
    if (existing) {
      set({ dialog: { type: "move-conflict", id, portfolioId, existingId: existing.id } });
      return;
    }
    set({
      documents: get().documents.map((document) =>
        document.id === id ? { ...document, portfolioId, ...mark(document) } : document,
      ),
      collapsed: portfolioId ? { ...get().collapsed, [portfolioId]: false } : get().collapsed,
      selectedPortfolioId: portfolioId,
    });
  },

  movePortfolio: (id, parentId) => {
    if (!can(PERMISSION.portfoliosManage)) return;
    if (id === parentId) return;
    if (parentId && !get().portfolios.some((portfolio) => portfolio.id === parentId)) return;
    const blocked = descendantIds(get().portfolios, id);
    if (parentId && blocked.has(parentId)) return;
    set({
      portfolios: get().portfolios.map((portfolio) =>
        portfolio.id === id ? { ...portfolio, parentId } : portfolio,
      ),
      collapsed: parentId ? { ...get().collapsed, [parentId]: false } : get().collapsed,
      selectedPortfolioId: id,
    });
  },

  moveMany: (items, target) => {
    if (!can(PERMISSION.portfoliosManage)) return [];
    const { documents, portfolios } = get();
    if (target && !portfolios.some((portfolio) => portfolio.id === target)) return [];
    // Items inside selected portfolios move with their parent; do not pull them out.
    const pickedPortfolios = items
      .filter((item) => item.kind === "portfolio")
      .map((item) => item.id);
    const insidePicked = (portfolioId: string | null): boolean => {
      for (let id = portfolioId, steps = 0; id && steps < 100; steps += 1) {
        if (pickedPortfolios.includes(id)) return true;
        id = portfolios.find((portfolio) => portfolio.id === id)?.parentId ?? null;
      }
      return false;
    };
    items = items.filter((item) =>
      item.kind === "document"
        ? !insidePicked(documents.find((document) => document.id === item.id)?.portfolioId ?? null)
        : !insidePicked(portfolios.find((portfolio) => portfolio.id === item.id)?.parentId ?? null),
    );
    const docIds = new Set<string>();
    const skipped: string[] = [];
    for (const item of items) {
      if (item.kind !== "document") continue;
      const current = documents.find((document) => document.id === item.id);
      if (!current || current.portfolioId === target) continue;
      const clash = documents.some(
        (document) =>
          document.id !== current.id &&
          !docIds.has(document.id) &&
          document.portfolioId === target &&
          sameTitle(document.title, current.title),
      );
      // Selected items with duplicate names also collide with each other.
      const twin = documents.some(
        (document) => docIds.has(document.id) && sameTitle(document.title, current.title),
      );
      if (clash || twin) skipped.push(current.title);
      else docIds.add(current.id);
    }
    const portIds = new Set(
      items
        .filter((item) => item.kind === "portfolio" && item.id !== target)
        // A portfolio cannot move inside itself.
        .filter((item) => !target || !descendantIds(portfolios, item.id).has(target))
        .map((item) => item.id),
    );
    set({
      documents: documents.map((document) =>
        docIds.has(document.id)
          ? { ...document, portfolioId: target, ...mark(document) }
          : document,
      ),
      portfolios: portfolios.map((portfolio) =>
        portIds.has(portfolio.id) ? { ...portfolio, parentId: target } : portfolio,
      ),
      collapsed: target ? { ...get().collapsed, [target]: false } : get().collapsed,
    });
    return skipped;
  },

  renamePortfolio: (id, name) => {
    if (!can(PERMISSION.portfoliosManage)) return false;
    const clean = name.trim().replace(/[\\/]/g, "");
    if (!clean) return false;
    if (!get().portfolios.some((portfolio) => portfolio.id === id)) return false;
    set({
      portfolios: get().portfolios.map((portfolio) =>
        portfolio.id === id ? { ...portfolio, name: clean } : portfolio,
      ),
      dialog: null,
    });
    return true;
  },

  colorPortfolios: (ids, color) => {
    if (!can(PERMISSION.portfoliosManage)) return;
    const chosen = new Set(ids);
    set({
      portfolios: get().portfolios.map((portfolio) =>
        chosen.has(portfolio.id) ? { ...portfolio, color } : portfolio,
      ),
    });
  },

  resolveMove: (action) => {
    if (!can(PERMISSION.portfoliosManage)) return;
    const dialog = get().dialog;
    if (!dialog || dialog.type !== "move-conflict") return;
    const source = get().documents.find((document) => document.id === dialog.id);
    if (!source) {
      set({ dialog: null });
      return;
    }
    if (action === "replace") {
      recordDeletes(get().owner, [dialog.existingId]);
      const documents = get()
        .documents.filter((document) => document.id !== dialog.existingId)
        .map((document) => ({
          ...document,
          portfolioId: document.id === source.id ? dialog.portfolioId : document.portfolioId,
          ...(document.id === source.id
            ? mark(document)
            : { updatedAt: document.updatedAt, updatedBy: document.updatedBy }),
          links: document.links
            .filter((link) => !(document.id === source.id && link.targetId === dialog.existingId))
            .map((link) =>
              link.targetId === dialog.existingId ? { ...link, targetId: source.id } : link,
            ),
        }));
      set({
        documents,
        activeId: get().activeId === dialog.existingId ? source.id : get().activeId,
        collapsed: dialog.portfolioId
          ? { ...get().collapsed, [dialog.portfolioId]: false }
          : get().collapsed,
        selectedPortfolioId: dialog.portfolioId,
        dialog: null,
      });
      return;
    }
    const title = uniqueTitle(
      get().documents,
      source.title,
      dialog.portfolioId,
      source.kind,
      source.id,
    );
    const documents = withTitle(get().documents, source.id, title).map((document) =>
      document.id === source.id
        ? { ...document, portfolioId: dialog.portfolioId, ...mark(document) }
        : document,
    );
    set({
      documents,
      collapsed: dialog.portfolioId
        ? { ...get().collapsed, [dialog.portfolioId]: false }
        : get().collapsed,
      selectedPortfolioId: dialog.portfolioId,
      dialog: null,
    });
  },

  addManualLink: (sourceId, targetId, kind, anchor, extra) => {
    if (!canLink()) return;
    if (sourceId === targetId) return;
    const added: ManualLink = {
      targetId,
      kind,
      ...(anchor ? { anchor } : {}),
      ...(extra?.target ? { target: extra.target } : {}),
      ...(extra?.shareId ? { shareId: extra.shareId } : {}),
    };
    const key = linkKey(added);
    set({
      documents: get().documents.map((document) => {
        if (document.id !== sourceId) return document;
        const links = document.links.filter((link) => linkKey(link) !== key);
        return { ...document, links: [...links, added], ...mark(document) };
      }),
      portfolios: get().portfolios.map((portfolio) => {
        if (portfolio.id !== sourceId) return portfolio;
        const links = (portfolio.links ?? []).filter((link) => linkKey(link) !== key);
        return { ...portfolio, links: [...links, added] };
      }),
      dialog: null,
    });
  },

  removeManualLink: (sourceId, removed) => {
    if (!canLink()) return;
    const key = linkKey(removed);
    set({
      documents: get().documents.map((document) =>
        document.id === sourceId
          ? {
              ...document,
              links: document.links.filter((link) => linkKey(link) !== key),
              ...mark(document),
            }
          : document,
      ),
      portfolios: get().portfolios.map((portfolio) =>
        portfolio.id === sourceId
          ? { ...portfolio, links: (portfolio.links ?? []).filter((link) => linkKey(link) !== key) }
          : portfolio,
      ),
    });
  },

  pruneShareLinks: (shareId, keep) => {
    const gone = (link: ManualLink) =>
      link.shareId === shareId && (keep === null || !keep.has(link.targetId));
    const { documents, portfolios } = get();
    if (
      !documents.some((document) => document.links.some(gone)) &&
      !portfolios.some((portfolio) => (portfolio.links ?? []).some(gone))
    ) {
      return;
    }
    set({
      documents: documents.map((document) =>
        document.links.some(gone)
          ? { ...document, links: document.links.filter((link) => !gone(link)), ...mark(document) }
          : document,
      ),
      portfolios: portfolios.map((portfolio) =>
        (portfolio.links ?? []).some(gone)
          ? { ...portfolio, links: (portfolio.links ?? []).filter((link) => !gone(link)) }
          : portfolio,
      ),
    });
  },

  focusAnchor: null,
  searchPlace: null,
  setFocusAnchor: (focus) => set({ focusAnchor: focus }),
  setSearchPlace: (place) => set({ searchPlace: place }),

  openTitle: (title) => {
    const found = findByTitle(get().documents, title);
    if (found) {
      set({ activeId: found.id, graph: false, palette: false });
      return;
    }
    const portfolioId =
      get().documents.find((document) => document.id === get().activeId)?.portfolioId ?? null;
    get().createDocument(portfolioId, title);
  },

  duplicate: (id) => {
    if (!can(PERMISSION.notesCreate)) return;
    const source = get().documents.find((document) => document.id === id);
    if (!source || source.kind !== "markdown") return;
    const title = uniqueTitle(
      get().documents,
      `${source.title} copia`,
      source.portfolioId,
      "markdown",
    );
    const heading = `# ${source.title}`;
    const content = source.content.startsWith(heading)
      ? `# ${title}${source.content.slice(heading.length)}`
      : source.content;
    get().createDocument(source.portfolioId, title, content, { derivedFrom: source.id });
  },

  importNote: (title, content, portfolioId, open = true) => {
    if (!can(PERMISSION.notesCreate)) return;
    if (portfolioId !== undefined) {
      const name = title.replace(/\.(md|markdown)$/i, "").trim() || t("Sin título");
      get().createDocument(portfolioId, name, content, { open });
      return;
    }
    const existing = get().portfolios.find(
      (portfolio) => portfolio.name === "Importadas" && !portfolio.parentId,
    );
    const importedId = existing?.id ?? uuid();
    if (!existing) {
      set({
        portfolios: [
          ...get().portfolios,
          { id: importedId, name: t("Importadas"), parentId: null },
        ],
      });
    }
    get().createDocument(importedId, title.replace(/\.md$/i, ""), content, { open });
  },

  reset: () => {
    if (!can(PERMISSION.notesCreate) || !can(PERMISSION.notesDelete)) return;
    const fresh = freshVault(null);
    const kept = new Set([...fresh.documents, ...fresh.portfolios].map((item) => item.id));
    recordDeletes(
      get().owner,
      get()
        .documents.map((document) => document.id)
        .filter((id) => !kept.has(id)),
      get()
        .portfolios.map((portfolio) => portfolio.id)
        .filter((id) => !kept.has(id)),
    );
    set({ ...fresh, hydrated: get().owner !== null, restoreSample: true });
  },

  restoreSample: false,
}));

subscribePermissions(() => {
  const state = useVault.getState();
  const patch: Partial<VaultState> = {};
  if (state.mode !== "read" && !can(PERMISSION.notesEdit)) patch.mode = "read";
  if (state.graph && !can(PERMISSION.graphView)) patch.graph = false;
  if (Object.keys(patch).length > 0) useVault.setState(patch);
});

/**
 * On leaving a new note, discard it if still blank; otherwise clear draft status. This covers
 * navigation, Esc and reload into another view.
 */
function settleDraft(): void {
  const state = useVault.getState();
  const draft = state.draft;
  if (!draft || state.activeId === draft.id) return;
  const document = state.documents.find((item) => item.id === draft.id);
  if (document && isBlankDraft(draft, document)) {
    // It may have reached the server before it was emptied again: delete it there too.
    recordDeletes(state.owner, [document.id]);
    useVault.setState({
      documents: state.documents.filter((item) => item.id !== draft.id),
      draft: null,
    });
  } else {
    useVault.setState({ draft: null });
  }
}

useVault.subscribe((state, previous) => {
  if (
    state.activeId !== previous.activeId &&
    previous.draft &&
    previous.activeId === previous.draft.id
  )
    settleDraft();
});

const persistFlag = "__grafitoPersistV3";
if (typeof window !== "undefined" && !(persistFlag in window)) {
  Object.defineProperty(window, persistFlag, { value: true });
  let timer = 0;
  useVault.subscribe((state, previous) => {
    // openVaultFor and closeVault already persisted state when switching owners.
    if (state.owner !== previous.owner) {
      window.clearTimeout(timer);
      return;
    }
    if (!state.hydrated) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => persist(useVault.getState()), 200);
  });
  window.addEventListener("pagehide", () => {
    window.clearTimeout(timer);
    const state = useVault.getState();
    persist(state);
    const { owner } = state;
    if (owner && state.hydrated && !state.seeded && isLarge(owner))
      saveTail(owner, largeVault(state), (kind, item) => unsentTo(owner, kind, item));
  });
  window.addEventListener("pageshow", (event) => {
    const { owner } = useVault.getState();
    if (event.persisted && owner) dropTail(owner);
  });
}

export function useActiveDocument(): Document | null {
  return useVault(
    (state) => state.documents.find((document) => document.id === state.activeId) ?? null,
  );
}
