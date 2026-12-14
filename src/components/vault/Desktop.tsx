import {
  Archive,
  ArrowLeft,
  Briefcase,
  ChevronRight,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  Film,
  Folder,
  FolderPlus,
  House,
  Mail,
  Network,
  PenTool,
  Plus,
  Presentation,
  Sheet,
  Sigma,
  Trash2,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { t, intl } from "@/app/i18n";
import { goToPersonal, goToShares, goToStart, useDesktopView } from "@/app/desktop-view";
import { useDirectoryPick } from "@/app/directory-pick";
import { useMailAvailable } from "@/app/mail/available";
import { usePermissions } from "@/app/permissions";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { PERMISSION } from "@/domain/permissions";
import {
  boxOf,
  folderEntries,
  gridStep,
  inBox,
  rangeOf,
  trailTo,
  type GridKey,
  type IconKind,
} from "@/domain/vault/desktop";
import type { SharedTree } from "@/server/share";
import { sharedWithMe } from "@/server/share.functions";
import { childrenOf, rootParent } from "@/components/share/shared-tree";
import { FolderCount } from "./HomeBoard";
import { useRowMenu } from "./RowMenu";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import { DOC_MIME, MANY_MIME, PORT_MIME, isVaultDrag, readDrag, readMany } from "./drag-keys";
import { PendingSignatures } from "./SignatureDialog";

const ICONS: Record<IconKind, LucideIcon> = {
  folder: Folder,
  note: FileText,
  table: Sheet,
  drawing: PenTool,
  latex: Sigma,
  pdf: FileType,
  word: FileText,
  excel: FileSpreadsheet,
  powerpoint: Presentation,
  image: FileImage,
  media: Film,
  mail: Mail,
  archive: Archive,
  file: File,
};

/** Colour per kind, so a folder of mixed files reads at a glance. */
const TINT: Partial<Record<IconKind, string>> = {
  folder: "text-accent",
  pdf: "text-red-400",
  word: "text-sky-400",
  excel: "text-emerald-400",
  table: "text-emerald-400",
  powerpoint: "text-orange-400",
  drawing: "text-violet-400",
  latex: "text-teal-400",
  image: "text-pink-400",
};

/** One icon on a desktop. */
export type DesktopIcon = {
  key: string;
  name: string;
  kind: IconKind;
  /** A drawn icon of its own (the start desktop's places); otherwise the kind's. */
  icon?: LucideIcon;
  /** A second line under the name, such as who shared it. */
  note?: string;
  /** Folders take drops: documents and folders moved, or files from the computer. */
  drop?: boolean;
};

type Crumb = { label: string; onClick?: () => void };

/**
 * The desktop shown when nothing is open: the start (personal folder, shares, mail, graph,
 * trash), a personal folder, the list of shares or workspaces, or a shared folder.
 */
export function Desktop({
  onOpenNote,
  onOpenTrash,
  onOpenGraph,
  canGraph,
}: {
  onOpenNote: (id: string) => void;
  onOpenTrash: () => void;
  onOpenGraph: () => void;
  canGraph: boolean;
}) {
  const place = useDesktopView((state) => state.place);
  const sharedTree = useSharedView((state) => state.tree);
  const sharedPortfolio = useSharedView((state) => state.portfolioId);
  if (sharedTree) return <SharedFolderDesktop tree={sharedTree} portfolioId={sharedPortfolio} />;
  if (place === "personal") return <PersonalDesktop onOpenNote={onOpenNote} />;
  if (place === "shared" || place === "spaces")
    return <ShareListDesktop workspaces={place === "spaces"} />;
  return (
    <StartDesktop
      onOpenNote={onOpenNote}
      onOpenTrash={onOpenTrash}
      onOpenGraph={onOpenGraph}
      canGraph={canGraph}
    />
  );
}

const START = (): Crumb => ({ label: t("Escritorio"), onClick: goToStart });

/** Places of the vault as icons, like a computer's desktop. */
function StartDesktop({
  onOpenNote,
  onOpenTrash,
  onOpenGraph,
  canGraph,
}: {
  onOpenNote: (id: string) => void;
  onOpenTrash: () => void;
  onOpenGraph: () => void;
  canGraph: boolean;
}) {
  const mail = useMailAvailable();
  const inbox = useInbox();
  const hasSpaces = Boolean(inbox?.some((item) => item.workspace));
  const icons: DesktopIcon[] = [
    { key: "place:personal", name: t("Carpeta Personal"), kind: "folder", icon: House },
    { key: "place:shared", name: t("Compartidos conmigo"), kind: "folder", icon: Users },
    ...(hasSpaces
      ? [
          {
            key: "place:spaces",
            name: t("Espacios de trabajo"),
            kind: "folder" as const,
            icon: Briefcase,
          },
        ]
      : []),
    ...(mail
      ? [{ key: "place:mail", name: t("Correo electrónico"), kind: "mail" as const, icon: Mail }]
      : []),
    ...(canGraph
      ? [{ key: "place:graph", name: t("Grafo"), kind: "file" as const, icon: Network }]
      : []),
    { key: "place:trash", name: t("Papelera"), kind: "file", icon: Trash2 },
  ];
  const mailLink = useRef<HTMLAnchorElement>(null);
  const open = (key: string) => {
    if (key === "place:personal") goToPersonal(null);
    else if (key === "place:shared") goToShares(false);
    else if (key === "place:spaces") goToShares(true);
    else if (key === "place:mail") mailLink.current?.click();
    else if (key === "place:graph") onOpenGraph();
    else if (key === "place:trash") onOpenTrash();
  };
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <DesktopFrame trail={[{ label: t("Escritorio") }]}>
      <Link to="/mail" ref={mailLink} className="hidden" tabIndex={-1} aria-hidden />
      <div className="mb-4 empty:hidden">
        <PendingSignatures onOpenNote={onOpenNote} />
      </div>
      <IconGrid
        icons={icons}
        selected={selected}
        onSelect={(keys) => setSelected(keys)}
        onOpen={open}
        label={t("Escritorio")}
      />
    </DesktopFrame>
  );
}

/** A personal folder (or the Carpeta Personal) as icons, with the directory's menus. */
function PersonalDesktop({ onOpenNote }: { onOpenNote: (id: string) => void }) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const folderId = useVault((state) =>
    state.selectedPortfolioId &&
    state.portfolios.some((portfolio) => portfolio.id === state.selectedPortfolioId)
      ? state.selectedPortfolioId
      : null,
  );
  const picked = useDirectoryPick((state) => state.picked);
  const anchor = useDirectoryPick((state) => state.anchor);
  const setPicked = useDirectoryPick((state) => state.setPicked);
  const setAnchor = useDirectoryPick((state) => state.setAnchor);
  const can = usePermissions();
  const canManage = can(PERMISSION.portfoliosManage);
  const canUpload = can(PERMISSION.filesUpload) || can(PERMISSION.notesCreate);
  const { openMenu, element: menu } = useRowMenu(onOpenNote, (target) =>
    useDirectoryPick
      .getState()
      .add(target.kind === "document" ? `doc:${target.id}` : `port:${target.id}`),
  );
  const entries = useMemo(
    () => folderEntries(portfolios, documents, folderId, intl()),
    [portfolios, documents, folderId],
  );
  const icons: DesktopIcon[] = entries.map((entry) => ({
    key: entry.key,
    name: entry.name,
    kind: entry.kind,
    drop: entry.kind === "folder",
  }));
  const trail = trailTo(portfolios, folderId);
  const upload = useRef<HTMLInputElement>(null);

  // Leave out what was deleted or moved away meanwhile.
  useEffect(() => {
    const here = new Set<string>(entries.map((entry) => entry.key));
    if (picked.some((key) => !here.has(key)))
      setPicked((current) => current.filter((key) => here.has(key)));
  }, [entries, picked, setPicked]);

  const select = (keys: string[], next: string | null) => {
    setPicked(keys);
    setAnchor(next);
    const only = keys.length === 1 ? keys[0]! : null;
    useDesktopView.getState().setFocus(only?.startsWith("doc:") ? only.slice(4) : null);
  };

  const open = (key: string) => {
    if (key.startsWith("port:")) {
      goToPersonal(key.slice(5));
      return;
    }
    onOpenNote(key.slice(4));
  };

  const moveInto = (data: DataTransfer, target: string | null) => {
    const vault = useVault.getState();
    const many = readMany(data);
    if (many && many.length > 0) {
      const skipped = vault.moveMany(
        many.filter((item) => !(item.kind === "portfolio" && item.id === target)),
        target,
      );
      select([], null);
      if (skipped.length > 0) {
        vault.setDialog({
          type: "upload-error",
          title: "No se movieron todos",
          message: t("Ya hay un documento con ese nombre en el destino: {0}.", {
            0: skipped.join(", "),
          }),
        });
      }
      return;
    }
    const payload = readDrag(data);
    if (!payload || (payload.kind === "portfolio" && payload.id === target)) return;
    if (payload.kind === "portfolio") vault.movePortfolio(payload.id, target);
    else vault.moveDocument(payload.id, target);
  };

  return (
    <DesktopFrame
      trail={[
        START(),
        {
          label: t("Carpeta Personal"),
          onClick: trail.length ? () => goToPersonal(null) : undefined,
        },
        ...trail.map((step, index) => ({
          label: step.name,
          onClick: index < trail.length - 1 ? () => goToPersonal(step.id) : undefined,
        })),
      ]}
      back={() => {
        const parent = portfolios.find((portfolio) => portfolio.id === folderId)?.parentId;
        if (folderId) goToPersonal(parent ?? null);
        else goToStart();
      }}
      tools={
        <>
          {can(PERMISSION.notesCreate) ? (
            <button
              type="button"
              onClick={() => {
                if (useVault.getState().createDocument(folderId))
                  onOpenNote(useVault.getState().activeId ?? "");
              }}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
            >
              <Plus className="size-4" />
              {t("Nueva nota")}
            </button>
          ) : null}
          {canManage ? (
            <button
              type="button"
              onClick={() =>
                useVault.getState().setDialog({ type: "portfolio", parentId: folderId })
              }
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated"
            >
              <FolderPlus className="size-4" />
              {t("Nuevo portafolio")}
            </button>
          ) : null}
          {canUpload ? (
            <button
              type="button"
              onClick={() => upload.current?.click()}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated"
            >
              <Upload className="size-4" />
              {t("Subir archivo")}
            </button>
          ) : null}
        </>
      }
      count={<FolderCount rootId={folderId} />}
    >
      <input
        ref={upload}
        type="file"
        multiple
        tabIndex={-1}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          void ingestExternalFiles(files, folderId);
        }}
      />
      {icons.length === 0 ? (
        <p className="mb-4 text-sm text-faint">{t("Este portafolio está vacío.")}</p>
      ) : null}
      <IconGrid
        icons={icons}
        selected={picked}
        anchor={anchor}
        onSelect={select}
        onOpen={open}
        label={trail.at(-1)?.name ?? t("Carpeta Personal")}
        onMenu={(event, key) => {
          if (!key) {
            openMenu(event, folderId ? { kind: "portfolio", id: folderId } : { kind: "root" });
            return;
          }
          const many = picked.length > 1 && picked.includes(key) ? { many: picked } : {};
          if (key.startsWith("port:"))
            openMenu(event, { kind: "portfolio", id: key.slice(5), ...many });
          else openMenu(event, { kind: "document", id: key.slice(4), ...many });
        }}
        onDelete={(keys) => useVault.getState().setDialog({ type: "delete-many", keys })}
        onRename={(key) => {
          if (key.startsWith("port:")) {
            if (canManage)
              useVault.getState().setDialog({ type: "rename-portfolio", id: key.slice(5) });
          } else if (can(PERMISSION.notesEdit)) {
            useVault.getState().setDialog({ type: "rename-document", id: key.slice(4) });
          }
        }}
        onDragStart={(event, key) => {
          if (picked.length > 1 && picked.includes(key)) {
            event.dataTransfer.setData(MANY_MIME, JSON.stringify(picked));
            event.dataTransfer.setData("text/plain", `many:${picked.length}`);
          } else if (key.startsWith("port:")) {
            event.dataTransfer.setData(PORT_MIME, key.slice(5));
            event.dataTransfer.setData("text/plain", key);
          } else {
            event.dataTransfer.setData(DOC_MIME, key.slice(4));
            event.dataTransfer.setData("text/plain", key);
          }
          event.dataTransfer.effectAllowed = "move";
        }}
        acceptsDrop={(data) =>
          isExternalFileDrag(data) ? canUpload : canManage && isVaultDrag(data)
        }
        onDropOn={(data, key) => {
          const target = key.slice(5);
          if (isExternalFileDrag(data)) {
            void readDroppedEntries(data).then((files) => {
              if (!droppedNothing(files)) void ingestExternalFiles(files, target);
            });
            return;
          }
          moveInto(data, target);
        }}
        onDropBackground={(data) => {
          // Files from the computer go through the workspace's own drop (VaultApp's FileDrop).
          if (isExternalFileDrag(data)) return false;
          moveInto(data, folderId);
          return true;
        }}
      />
      {menu}
    </DesktopFrame>
  );
}

type Inbox = Awaited<ReturnType<typeof sharedWithMe>>;
let lastInbox: { owner: string | null; items: Inbox } | null = null;

/** What others shared with this person, kept between desktops and asked again on each visit. */
function useInbox(): Inbox | null {
  const owner = useVault((state) => state.owner);
  const [items, setItems] = useState<Inbox | null>(() =>
    lastInbox && lastInbox.owner === owner ? lastInbox.items : null,
  );
  useEffect(() => {
    let live = true;
    void sharedWithMe()
      .then((next) => {
        lastInbox = { owner, items: next };
        if (live) setItems(next);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [owner]);
  return items;
}

/** Open a share: a shared folder becomes a desktop, a shared document opens. */
async function openShare(shareId: string): Promise<boolean> {
  const tree = await fetchSharedTree(shareId, true).catch(() => null);
  if (!tree) return false;
  const view = useSharedView.getState();
  if (tree.share.kind === "portfolio") view.openSharedPortfolio(tree, null);
  else view.openShared(tree, tree.documents[0]?.id ?? null);
  return true;
}

/** Shares, or workspaces, as icons. */
function ShareListDesktop({ workspaces }: { workspaces: boolean }) {
  const inbox = useInbox();
  const items = inbox?.filter((item) => Boolean(item.workspace) === workspaces) ?? null;
  const [selected, setSelected] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const title = workspaces ? t("Espacios de trabajo") : t("Compartidos conmigo");
  const icons: DesktopIcon[] = (items ?? []).map((item) => ({
    key: `share:${item.id}`,
    name: item.title,
    kind: item.kind === "portfolio" ? "folder" : "file",
    icon: item.kind === "portfolio" ? (workspaces ? Briefcase : Folder) : FileText,
    note: t("De {0}", { 0: item.ownerName }),
  }));
  return (
    <DesktopFrame trail={[START(), { label: title }]} back={goToStart}>
      {items === null ? <p className="text-sm text-faint">{t("Cargando…")}</p> : null}
      {items && items.length === 0 ? (
        <p className="text-sm text-faint">
          {workspaces
            ? t("No perteneces a ningún espacio de trabajo.")
            : t("Nadie ha compartido nada contigo todavía.")}
        </p>
      ) : null}
      {failed ? (
        <p className="mb-3 text-sm text-danger">{t("No se pudo abrir lo compartido.")}</p>
      ) : null}
      <IconGrid
        icons={icons}
        selected={selected}
        onSelect={(keys) => setSelected(keys)}
        onOpen={(key) => {
          setFailed(false);
          void openShare(key.slice(6)).then((ok) => setFailed(!ok));
        }}
        label={title}
      />
    </DesktopFrame>
  );
}

/** A shared folder as icons; documents open in the shared viewer. */
function SharedFolderDesktop({
  tree,
  portfolioId,
}: {
  tree: SharedTree;
  portfolioId: string | null;
}) {
  const rootId = childrenOf(tree, rootParent(tree))[0]?.id ?? null;
  const here =
    portfolioId && tree.portfolios.some((portfolio) => portfolio.id === portfolioId)
      ? portfolioId
      : rootId;
  const [selected, setSelected] = useState<string[]>([]);
  const entries = useMemo(
    () => folderEntries(tree.portfolios, tree.documents, here, intl()),
    [tree, here],
  );
  const view = useSharedView.getState();
  const workspaces = Boolean(tree.share.workspace);
  const trail = trailTo(tree.portfolios, here);
  return (
    <DesktopFrame
      trail={[
        START(),
        {
          label: workspaces ? t("Espacios de trabajo") : t("Compartidos conmigo"),
          onClick: () => goToShares(workspaces),
        },
        ...(trail.length === 0 ? [{ label: tree.share.title }] : []),
        ...trail.map((step, index) => ({
          label: step.name,
          onClick:
            index < trail.length - 1 ? () => view.openSharedPortfolio(tree, step.id) : undefined,
        })),
      ]}
      back={() => {
        const parent = tree.portfolios.find((portfolio) => portfolio.id === here)?.parentId;
        if (here && here !== rootId && parent) view.openSharedPortfolio(tree, parent);
        else goToShares(workspaces);
      }}
      count={<p className="mt-1 text-xs text-faint">{t("De {0}", { 0: tree.share.ownerName })}</p>}
    >
      {entries.length === 0 ? (
        <p className="mb-4 text-sm text-faint">{t("Este portafolio está vacío.")}</p>
      ) : null}
      <IconGrid
        icons={entries.map((entry) => ({ key: entry.key, name: entry.name, kind: entry.kind }))}
        selected={selected}
        onSelect={(keys) => setSelected(keys)}
        onOpen={(key) => {
          if (key.startsWith("port:")) view.openSharedPortfolio(tree, key.slice(5));
          else view.openShared(tree, key.slice(4));
        }}
        label={trail.at(-1)?.name ?? tree.share.title}
      />
    </DesktopFrame>
  );
}

/** The path, the back button, the actions and the icons below. */
function DesktopFrame({
  trail,
  back,
  tools,
  count,
  children,
}: {
  trail: Crumb[];
  back?: () => void;
  tools?: ReactNode;
  count?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-ui="desktop" className="flex h-full min-h-0 flex-col bg-bg">
      <div className="shrink-0 px-4 pt-5 sm:px-8">
        <div className="flex flex-wrap items-center gap-2">
          {back ? (
            <button
              type="button"
              aria-label={t("Atrás")}
              title={t("Atrás")}
              onClick={back}
              className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
            >
              <ArrowLeft className="size-4" />
            </button>
          ) : null}
          <nav aria-label={t("Ruta")} className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
            {trail.map((step, index) => (
              <span key={`${index}:${step.label}`} className="flex min-w-0 items-center gap-1">
                {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-faint" /> : null}
                {step.onClick ? (
                  <button
                    type="button"
                    onClick={step.onClick}
                    className="truncate rounded px-1 text-muted hover:bg-elevated hover:text-fg"
                  >
                    {step.label}
                  </button>
                ) : (
                  <span aria-current="page" className="truncate px-1 font-medium text-fg">
                    {step.label}
                  </span>
                )}
              </span>
            ))}
          </nav>
          {tools ? <span className="ml-auto flex flex-wrap gap-2">{tools}</span> : null}
        </div>
        {count}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8 sm:px-8">{children}</div>
    </div>
  );
}

/**
 * Icons in a grid filled row by row. Click selects (Ctrl adds, Shift takes a range), a drag on
 * the background draws a marquee, double click or Enter opens; arrows move, Delete deletes,
 * F2 renames, Ctrl+A selects all and Esc clears.
 */
export function IconGrid({
  icons,
  selected,
  anchor = null,
  onSelect,
  onOpen,
  onMenu,
  onDelete,
  onRename,
  onDragStart,
  acceptsDrop,
  onDropOn,
  onDropBackground,
  label,
}: {
  icons: DesktopIcon[];
  selected: string[];
  anchor?: string | null;
  onSelect: (keys: string[], anchor: string | null) => void;
  onOpen: (key: string) => void;
  /** Right click on an icon, or on the background with null. */
  onMenu?: (event: MouseEvent, key: string | null) => void;
  onDelete?: (keys: string[]) => void;
  onRename?: (key: string) => void;
  onDragStart?: (event: DragEvent, key: string) => void;
  acceptsDrop?: (data: DataTransfer) => boolean;
  onDropOn?: (data: DataTransfer, key: string) => void;
  /** A drop on the background; return false to let it reach the workspace. */
  onDropBackground?: (data: DataTransfer) => boolean;
  label: string;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<{
    from: { x: number; y: number };
    to: { x: number; y: number };
    base: string[];
  } | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  // Where the arrow keys are, apart from the Shift anchor.
  const cursor = useRef<string | null>(null);
  const order = icons.map((icon) => icon.key);
  const chosen = new Set(selected);
  const current = anchor && order.includes(anchor) ? anchor : (selected.at(-1) ?? null);

  const columns = () => {
    const items = [...(grid.current?.querySelectorAll<HTMLElement>("[data-desktop-icon]") ?? [])];
    const top = items[0]?.offsetTop;
    return Math.max(1, items.filter((item) => item.offsetTop === top).length);
  };

  const focusIcon = (key: string) =>
    grid.current
      ?.querySelector<HTMLElement>(`[data-desktop-icon="${CSS.escape(key)}"]`)
      ?.focus({ preventScroll: false });

  const click = (event: MouseEvent, key: string) => {
    event.stopPropagation();
    cursor.current = key;
    if (event.shiftKey) {
      const range = rangeOf(order, current, key);
      onSelect(
        event.ctrlKey || event.metaKey ? [...new Set([...selected, ...range])] : range,
        current ?? key,
      );
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      onSelect(chosen.has(key) ? selected.filter((item) => item !== key) : [...selected, key], key);
      return;
    }
    onSelect([key], key);
  };

  const keyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    // A dialog or menu over the desktop takes the keys (Esc closes it, not the selection).
    if (useVault.getState().dialog) return;
    const key = event.key;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) {
      event.preventDefault();
      const from = cursor.current && order.includes(cursor.current) ? cursor.current : current;
      const nextKey =
        order[gridStep(from ? order.indexOf(from) : -1, order.length, columns(), key as GridKey)];
      if (!nextKey) return;
      cursor.current = nextKey;
      // Shift stretches the selection from the anchor; plain arrows move it.
      const start = current ?? nextKey;
      if (event.shiftKey) onSelect(rangeOf(order, start, nextKey), start);
      else onSelect([nextKey], nextKey);
      focusIcon(nextKey);
      return;
    }
    if (key === "Enter" && current && chosen.has(current)) {
      event.preventDefault();
      onOpen(current);
      return;
    }
    if (key === "Delete" && onDelete && selected.length > 0) {
      event.preventDefault();
      onDelete(selected);
      return;
    }
    if (key === "F2" && onRename && selected.length === 1) {
      event.preventDefault();
      onRename(selected[0]!);
      return;
    }
    if (key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSelect(order, order[0] ?? null);
      return;
    }
    if (key === "Escape" && selected.length > 0) {
      // Only the selection: the vault's own Esc would also leave this folder.
      event.preventDefault();
      event.stopPropagation();
      onSelect([], null);
    }
  };

  const startMarquee = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("[data-desktop-icon]")) return;
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const at = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setMarquee({ from: at, to: at, base: additive ? selected : [] });
    if (!additive) onSelect([], null);
    grid.current?.focus({ preventScroll: true });
  };

  const moveMarquee = (event: PointerEvent<HTMLDivElement>) => {
    if (!marquee) return;
    const to = { x: event.clientX, y: event.clientY };
    setMarquee({ ...marquee, to });
    const boxes = [
      ...(grid.current?.querySelectorAll<HTMLElement>("[data-desktop-icon]") ?? []),
    ].map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        key: element.dataset.desktopIcon!,
        box: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      };
    });
    const hit = inBox(boxes, boxOf(marquee.from, to));
    const keys = [...new Set([...marquee.base, ...hit])];
    onSelect(keys, hit.at(-1) ?? keys.at(-1) ?? null);
  };

  const box = marquee ? boxOf(marquee.from, marquee.to) : null;
  const dragged = box && box.right - box.left + (box.bottom - box.top) > 4;

  return (
    <div
      ref={grid}
      role="listbox"
      aria-label={label}
      aria-multiselectable
      tabIndex={0}
      data-ui="desktop-grid"
      onKeyDown={keyDown}
      onPointerDown={startMarquee}
      onPointerMove={moveMarquee}
      onPointerUp={() => setMarquee(null)}
      onPointerCancel={() => setMarquee(null)}
      onContextMenu={(event) => {
        if (!onMenu || (event.target as HTMLElement).closest("[data-desktop-icon]")) return;
        onMenu(event, null);
      }}
      onDragOver={(event) => {
        if (!onDropBackground || !acceptsDrop?.(event.dataTransfer)) return;
        if (isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        if (!onDropBackground || !acceptsDrop?.(event.dataTransfer)) return;
        if (!onDropBackground(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      className="relative grid min-h-full content-start gap-2 outline-none [grid-template-columns:repeat(auto-fill,minmax(6.5rem,1fr))]"
    >
      {icons.map((icon) => {
        const Icon = icon.icon ?? ICONS[icon.kind];
        const on = chosen.has(icon.key);
        const over = dropKey === icon.key;
        return (
          <button
            key={icon.key}
            type="button"
            role="option"
            aria-selected={on}
            title={icon.note ? `${icon.name}\n${icon.note}` : icon.name}
            data-desktop-icon={icon.key}
            draggable={Boolean(onDragStart)}
            tabIndex={icon.key === current || (!current && icon.key === order[0]) ? 0 : -1}
            onClick={(event) => click(event, icon.key)}
            onDoubleClick={(event) => {
              event.preventDefault();
              onOpen(icon.key);
            }}
            onContextMenu={(event) => {
              if (!onMenu) return;
              if (!chosen.has(icon.key)) onSelect([icon.key], icon.key);
              onMenu(event, icon.key);
            }}
            onDragStart={(event) => {
              if (!onDragStart) return;
              if (!chosen.has(icon.key)) onSelect([icon.key], icon.key);
              onDragStart(event, icon.key);
            }}
            onDragOver={(event) => {
              if (!icon.drop || !acceptsDrop?.(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = isExternalFileDrag(event.dataTransfer)
                ? "copy"
                : "move";
              if (dropKey !== icon.key) setDropKey(icon.key);
            }}
            onDragLeave={() => setDropKey((key) => (key === icon.key ? null : key))}
            onDrop={(event) => {
              if (!icon.drop || !acceptsDrop?.(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              setDropKey(null);
              onDropOn?.(event.dataTransfer, icon.key);
            }}
            className={`flex min-h-28 flex-col items-center gap-1.5 rounded-lg px-1.5 pt-3 pb-2 text-center outline-none select-none focus-visible:ring-2 focus-visible:ring-accent ${
              over
                ? "bg-accent/20 ring-1 ring-accent"
                : on
                  ? "bg-accent/15 ring-1 ring-accent/50"
                  : "hover:bg-elevated"
            }`}
          >
            <Icon
              aria-hidden
              strokeWidth={1.4}
              className={`size-12 shrink-0 ${TINT[icon.kind] ?? "text-muted"}`}
            />
            <span className="line-clamp-2 w-full text-xs leading-snug break-words text-fg">
              {icon.name}
            </span>
            {icon.note ? (
              <span className="line-clamp-1 w-full text-[0.65rem] text-faint">{icon.note}</span>
            ) : null}
          </button>
        );
      })}
      {box && dragged ? (
        <div
          aria-hidden
          data-ui="marquee"
          className="pointer-events-none fixed z-10 border border-accent bg-accent/10"
          style={{
            left: box.left,
            top: box.top,
            width: box.right - box.left,
            height: box.bottom - box.top,
          }}
        />
      ) : null}
    </div>
  );
}

/** Something opened from the desktop (the trash, a shared document): a way back above it. */
export function DesktopBack({
  label,
  onBack,
  children,
}: {
  label: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
        <button
          type="button"
          data-ui="desktop-back"
          onClick={onBack}
          className="inline-flex h-9 items-center gap-2 rounded-md px-2 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          <ArrowLeft className="size-4" />
          {label}
        </button>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
