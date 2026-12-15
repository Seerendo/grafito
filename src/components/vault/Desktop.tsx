import {
  ArrowLeft,
  Briefcase,
  ChevronRight,
  FileText,
  Folder,
  FolderPlus,
  LayoutGrid,
  Plus,
  Upload,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { t, intl } from "@/app/i18n";
import { goToPersonal, goToShares, goToStart, useDesktopView } from "@/app/desktop-view";
import { useDesktopLayout } from "@/app/desktop-layout";
import { useDirectoryPick } from "@/app/directory-pick";
import { usePermissions } from "@/app/permissions";
import { fetchSharedTree } from "@/app/shared-open";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { PERMISSION } from "@/domain/permissions";
import {
  boxOf,
  folderEntries,
  inBox,
  rangeOf,
  sortEntries,
  trailTo,
  type DesktopEntry,
} from "@/domain/vault/desktop";
import {
  arrange,
  CELL_HEIGHT,
  CELL_WIDTH,
  cellAt,
  columnsFor,
  placeAt,
  readingOrder,
  spatialStep,
  type Cell,
  type Layout,
  type StepKey,
} from "@/domain/vault/desktop-layout";
import type { SharedTree } from "@/server/share";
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
import { IconList, ViewTools } from "./DesktopExplorer";
import {
  ICONS,
  TINT,
  useInbox,
  usePlaceLayout,
  useStartIcons,
  usePersonalEntries,
  type DesktopIcon,
} from "./desktop-icons";

/** Space between two cells, inside CELL_WIDTH and CELL_HEIGHT. */
const GAP = 8;
/** Marks a drag that moves icons to another cell of the same desktop. */
const DESKTOP_MIME = "application/x-grafito-desktop";

type Crumb = { label: string; onClick?: () => void };

/**
 * The desktop shown when nothing is open: the start (personal folder, shares, mail, graph,
 * trash), a personal folder, the list of shares or workspaces, or a shared folder.
 */
export function Desktop({
  onOpenNote,
  onOpenTrash,
}: {
  onOpenNote: (id: string) => void;
  onOpenTrash: () => void;
}) {
  const place = useDesktopView((state) => state.place);
  const sharedTree = useSharedView((state) => state.tree);
  const sharedPortfolio = useSharedView((state) => state.portfolioId);
  if (sharedTree) return <SharedFolderDesktop tree={sharedTree} portfolioId={sharedPortfolio} />;
  if (place === "personal") return <PersonalDesktop onOpenNote={onOpenNote} />;
  if (place === "shared" || place === "spaces")
    return <ShareListDesktop workspaces={place === "spaces"} />;
  return <StartDesktop onOpenNote={onOpenNote} onOpenTrash={onOpenTrash} />;
}

const START = (): Crumb => ({ label: t("Escritorio"), onClick: goToStart });

/** Places of the vault as icons, like a computer's desktop. */
function StartDesktop({
  onOpenNote,
  onOpenTrash,
}: {
  onOpenNote: (id: string) => void;
  onOpenTrash: () => void;
}) {
  const icons = useStartIcons();
  const mailLink = useRef<HTMLAnchorElement>(null);
  const open = (key: string) => {
    if (key === "place:personal") goToPersonal(null);
    else if (key === "place:shared") goToShares(false);
    else if (key === "place:spaces") goToShares(true);
    else if (key === "place:mail") mailLink.current?.click();
    else if (key === "place:trash") onOpenTrash();
  };
  const [selected, setSelected] = useState<string[]>([]);
  const startLayout = usePlaceLayout("start");
  return (
    <DesktopFrame place="start" trail={[{ label: t("Escritorio") }]}>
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
        {...startLayout}
      />
    </DesktopFrame>
  );
}

/** A desktop shown inside a floating window: its own folder and ways to move on. */
export type Windowed = {
  /** Where the window is; for a shared folder, its portfolio. */
  folderId: string | null;
  openFolder: (id: string | null) => void;
  /** The window's own back button; null when it came from nowhere. */
  back: (() => void) | null;
  /** The window is in front: the details panel describes its folder. */
  focused?: boolean;
};

/** An icon from a folder entry, with what the list and the details show of it. */
function iconOf(entry: DesktopEntry): DesktopIcon {
  return {
    key: entry.key,
    name: entry.name,
    kind: entry.kind,
    drop: entry.kind === "folder",
    facts: {
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      size: entry.size,
      fileName: entry.fileName,
    },
  };
}

/** A folder's icons as tiles or as a list, as the person chose. */
function FolderIcons(props: ComponentProps<typeof IconGrid>) {
  const look = useDesktopView((state) => state.look);
  if (look === "list") {
    const { layout: _layout, onArrange: _onArrange, ...rest } = props;
    return <IconList {...rest} />;
  }
  return <IconGrid {...props} />;
}

/** The icons picked: the directory's own selection, or a window's. */
function useSelection(windowed: Windowed | undefined) {
  const global = useDirectoryPick();
  const [picked, setLocalPicked] = useState<string[]>([]);
  const [anchor, setLocalAnchor] = useState<string | null>(null);
  if (!windowed) {
    return {
      picked: global.picked,
      anchor: global.anchor,
      setPicked: global.setPicked,
      setAnchor: global.setAnchor,
      add: global.add,
    };
  }
  return {
    picked,
    anchor,
    setPicked: (next: string[] | ((current: string[]) => string[])) => setLocalPicked(next),
    setAnchor: setLocalAnchor,
    add: (key: string) =>
      setLocalPicked((current) => (current.includes(key) ? current : [...current, key])),
  };
}

export function PersonalDesktop({
  onOpenNote,
  windowed,
}: {
  onOpenNote: (id: string) => void;
  windowed?: Windowed;
}) {
  const portfolios = useVault((state) => state.portfolios);
  const globalFolder = useVault((state) =>
    state.selectedPortfolioId &&
    state.portfolios.some((portfolio) => portfolio.id === state.selectedPortfolioId)
      ? state.selectedPortfolioId
      : null,
  );
  const folderId = windowed
    ? windowed.folderId && portfolios.some((portfolio) => portfolio.id === windowed.folderId)
      ? windowed.folderId
      : null
    : globalFolder;
  const { picked, anchor, setPicked, setAnchor, add } = useSelection(windowed);
  const goFolder = (id: string | null) => (windowed ? windowed.openFolder(id) : goToPersonal(id));
  const can = usePermissions();
  const canManage = can(PERMISSION.portfoliosManage);
  const canUpload = can(PERMISSION.filesUpload) || can(PERMISSION.notesCreate);
  const { openMenu, element: menu } = useRowMenu(onOpenNote, (target) =>
    add(target.kind === "document" ? `doc:${target.id}` : `port:${target.id}`),
  );
  const entries = usePersonalEntries(folderId);
  const icons: DesktopIcon[] = entries.map(iconOf);
  // The details panel describes this folder while it is in front.
  const front = !windowed || Boolean(windowed.focused);
  const filled = entries.length > 0;
  useEffect(() => {
    if (!front) return;
    useDesktopView.getState().setHere({ folderId, filled });
  }, [front, folderId, filled]);
  useEffect(() => {
    if (!front) return;
    return () => {
      const here = useDesktopView.getState().here;
      if (here?.folderId === folderId) useDesktopView.getState().setHere(null);
    };
  }, [front, folderId]);
  const trail = trailTo(portfolios, folderId);
  const upload = useRef<HTMLInputElement>(null);
  const place = `personal:${folderId ?? "root"}`;
  const arranged = usePlaceLayout(place);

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
    useDesktopView.getState().setFocusFolder(only?.startsWith("port:") ? only.slice(5) : null);
  };

  const open = (key: string) => {
    if (key.startsWith("port:")) {
      goFolder(key.slice(5));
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
      place={place}
      windowed={Boolean(windowed)}
      explorer="own"
      trail={[
        ...(windowed ? [] : [START()]),
        {
          label: t("Carpeta Personal"),
          onClick: trail.length ? () => goFolder(null) : undefined,
        },
        ...trail.map((step, index) => ({
          label: step.name,
          onClick: index < trail.length - 1 ? () => goFolder(step.id) : undefined,
        })),
      ]}
      back={
        windowed
          ? (windowed.back ?? undefined)
          : () => {
              const parent = portfolios.find((portfolio) => portfolio.id === folderId)?.parentId;
              if (folderId) goToPersonal(parent ?? null);
              else goToStart();
            }
      }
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
      <FolderIcons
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
          if (isExternalFileDrag(data)) {
            // In the full desktop the workspace's own drop takes them (VaultApp's FileDrop), to
            // the folder shown; a window may show another folder, so it takes them itself.
            if (!windowed) return false;
            void readDroppedEntries(data).then((files) => {
              if (!droppedNothing(files)) void ingestExternalFiles(files, folderId);
            });
            return true;
          }
          moveInto(data, folderId);
          return true;
        }}
        {...arranged}
      />
      {menu}
    </DesktopFrame>
  );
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
export function ShareListDesktop({
  workspaces,
  onOpenShare = openShare,
  windowed = false,
}: {
  workspaces: boolean;
  /** Open a share; false when it could not be opened. */
  onOpenShare?: (shareId: string) => Promise<boolean>;
  windowed?: boolean;
}) {
  const inbox = useInbox();
  const items = inbox?.filter((item) => Boolean(item.workspace) === workspaces) ?? null;
  const [selected, setSelected] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const title = workspaces ? t("Espacios de trabajo") : t("Compartidos conmigo");
  const place = workspaces ? "spaces" : "shared";
  const arranged = usePlaceLayout(place);
  const icons: DesktopIcon[] = (items ?? []).map((item) => ({
    key: `share:${item.id}`,
    name: item.title,
    kind: item.kind === "portfolio" ? "folder" : "file",
    icon: item.kind === "portfolio" ? (workspaces ? Briefcase : Folder) : FileText,
    note: t("De {0}", { 0: item.ownerName }),
  }));
  return (
    <DesktopFrame
      place={place}
      windowed={windowed}
      trail={windowed ? [{ label: title }] : [START(), { label: title }]}
      back={windowed ? undefined : goToStart}
    >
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
          void onOpenShare(key.slice(6)).then((ok) => setFailed(!ok));
        }}
        label={title}
        {...arranged}
      />
    </DesktopFrame>
  );
}

/** A shared folder as icons; documents open in the shared viewer. */
export function SharedFolderDesktop({
  tree,
  portfolioId,
  windowed,
}: {
  tree: SharedTree;
  portfolioId: string | null;
  /** In a window: its folder moves, and documents open in windows of their own. */
  windowed?: Windowed & { openDocument: (docId: string) => void };
}) {
  const rootId = childrenOf(tree, rootParent(tree))[0]?.id ?? null;
  const here =
    portfolioId && tree.portfolios.some((portfolio) => portfolio.id === portfolioId)
      ? portfolioId
      : rootId;
  const [selected, setSelected] = useState<string[]>([]);
  const sort = useDesktopView((state) => state.sort);
  const entries = useMemo(
    () => sortEntries(folderEntries(tree.portfolios, tree.documents, here, intl()), sort, intl()),
    [tree, here, sort],
  );
  const view = useSharedView.getState();
  const workspaces = Boolean(tree.share.workspace);
  const trail = trailTo(tree.portfolios, here);
  const goFolder = (id: string | null) =>
    windowed ? windowed.openFolder(id) : view.openSharedPortfolio(tree, id);
  const place = `share:${tree.share.id}:${here ?? "root"}`;
  const arranged = usePlaceLayout(place);
  return (
    <DesktopFrame
      place={place}
      windowed={Boolean(windowed)}
      explorer="shared"
      trail={[
        ...(windowed
          ? []
          : [
              START(),
              {
                label: workspaces ? t("Espacios de trabajo") : t("Compartidos conmigo"),
                onClick: () => goToShares(workspaces),
              },
            ]),
        ...(trail.length === 0 ? [{ label: tree.share.title }] : []),
        ...trail.map((step, index) => ({
          label: step.name,
          onClick: index < trail.length - 1 ? () => goFolder(step.id) : undefined,
        })),
      ]}
      back={
        windowed
          ? (windowed.back ?? undefined)
          : () => {
              const parent = tree.portfolios.find((portfolio) => portfolio.id === here)?.parentId;
              if (here && here !== rootId && parent) view.openSharedPortfolio(tree, parent);
              else goToShares(workspaces);
            }
      }
      count={<p className="mt-1 text-xs text-faint">{t("De {0}", { 0: tree.share.ownerName })}</p>}
    >
      {entries.length === 0 ? (
        <p className="mb-4 text-sm text-faint">{t("Este portafolio está vacío.")}</p>
      ) : null}
      <FolderIcons
        icons={entries.map((entry) => ({ ...iconOf(entry), drop: false }))}
        selected={selected}
        onSelect={(keys) => setSelected(keys)}
        onOpen={(key) => {
          if (key.startsWith("port:")) goFolder(key.slice(5));
          else if (windowed) windowed.openDocument(key.slice(4));
          else view.openShared(tree, key.slice(4));
        }}
        label={trail.at(-1)?.name ?? tree.share.title}
        {...arranged}
      />
    </DesktopFrame>
  );
}

/** The path, the back button, the actions and the icons below. */
function DesktopFrame({
  place,
  windowed = false,
  trail,
  back,
  tools,
  count,
  explorer,
  children,
}: {
  /** The desktop's name for its saved layout (app/desktop-layout.ts). */
  place: string;
  /** A folder: tiles or list, the order and (own folders) the details panel. */
  explorer?: "own" | "shared";
  /** Inside a floating window: a tighter frame. */
  windowed?: boolean;
  trail: Crumb[];
  back?: () => void;
  tools?: ReactNode;
  count?: ReactNode;
  children: ReactNode;
}) {
  const arranged = useDesktopLayout((state) => Boolean(state.layouts[place]));
  const look = useDesktopView((state) => state.look);
  return (
    <div
      data-ui={windowed ? "window-content" : "desktop"}
      className="group/desk relative flex h-full min-h-0 flex-col bg-bg bg-cover bg-center"
    >
      {/* Above the icons, so menus from the toolbar open over them. */}
      <div className={`relative z-20 shrink-0 ${windowed ? "px-3 pt-3" : "px-4 pt-5 sm:px-8"}`}>
        <div className="flex flex-wrap items-center gap-2 rounded-xl">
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
          <span className="ml-auto flex flex-wrap gap-2">
            {tools}
            {explorer ? <ViewTools place={place} details={explorer === "own"} /> : null}
            {arranged && look === "tiles" ? (
              <button
                type="button"
                data-ui="desktop-autoarrange"
                title={t("Ordenar automáticamente")}
                aria-label={t("Ordenar automáticamente")}
                onClick={() => useDesktopLayout.getState().setLayout(place, null)}
                className="grid size-10 place-items-center rounded-md border border-line text-muted hover:bg-elevated hover:text-fg"
              >
                <LayoutGrid className="size-4" />
              </button>
            ) : null}
          </span>
        </div>
        {count ? <div className="w-fit rounded-md px-1">{count}</div> : null}
      </div>
      <div
        className={`min-h-0 flex-1 overflow-y-auto ${windowed ? "px-3 pt-3 pb-4" : "px-4 pt-4 pb-8 sm:px-8"}`}
      >
        {children}
      </div>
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
  layout = null,
  onArrange,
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
  /** The saved cells of these icons; none: row by row in the given order. */
  layout?: Layout | null;
  /** An icon dragged to another cell: the whole layout to keep. Without it icons do not move. */
  onArrange?: (layout: Layout) => void;
  label: string;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(6);
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => setColumns(columnsFor(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The icon being dragged to another cell, with where the pointer held it.
  const moving = useRef<{ keys: string[]; anchor: string; dx: number; dy: number } | null>(null);
  const [ghost, setGhost] = useState<Cell | null>(null);
  const [marquee, setMarquee] = useState<{
    from: { x: number; y: number };
    to: { x: number; y: number };
    base: string[];
  } | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  // Where the arrow keys are, apart from the Shift anchor.
  const cursor = useRef<string | null>(null);
  const cells = useMemo(
    () =>
      arrange(
        icons.map((icon) => icon.key),
        layout,
        columns,
      ),
    [icons, layout, columns],
  );
  const order = useMemo(() => readingOrder(cells), [cells]);
  const rows = Math.max(1, ...[...cells.values()].map((cell) => cell.row + 1));
  const chosen = new Set(selected);
  const current = anchor && order.includes(anchor) ? anchor : (selected.at(-1) ?? null);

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
      const from = cursor.current && cells.has(cursor.current) ? cursor.current : current;
      const nextKey = spatialStep(cells, from, key as StepKey);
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

  /** The cell the dragged icon would land on, from the pointer. */
  const targetCell = (event: DragEvent) => {
    const rect = grid.current!.getBoundingClientRect();
    const held = moving.current!;
    return cellAt(
      event.clientX - rect.left - held.dx + CELL_WIDTH / 2,
      event.clientY - rect.top - held.dy + CELL_HEIGHT / 2,
      columns,
    );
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
        if (moving.current && onArrange) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const cell = targetCell(event);
          if (ghost?.col !== cell.col || ghost?.row !== cell.row) setGhost(cell);
          return;
        }
        if (!onDropBackground || !acceptsDrop?.(event.dataTransfer)) return;
        if (isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={(event) => {
        if (!grid.current?.contains(event.relatedTarget as Node | null)) setGhost(null);
      }}
      onDrop={(event) => {
        if (moving.current && onArrange) {
          event.preventDefault();
          event.stopPropagation();
          const held = moving.current;
          const target = targetCell(event);
          moving.current = null;
          setGhost(null);
          onArrange(placeAt(cells, held.keys, held.anchor, target, columns));
          return;
        }
        if (!onDropBackground || !acceptsDrop?.(event.dataTransfer)) return;
        if (!onDropBackground(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        gridTemplateColumns: `repeat(${columns}, ${CELL_WIDTH - GAP}px)`,
        gridTemplateRows: `repeat(${rows}, ${CELL_HEIGHT - GAP}px)`,
        gap: GAP,
      }}
      className="relative grid min-h-full content-start outline-none"
    >
      {ghost ? (
        <div
          aria-hidden
          data-ui="desktop-ghost"
          className="pointer-events-none rounded-lg border-2 border-dashed border-accent/70 bg-accent/10"
          style={{ gridColumn: ghost.col + 1, gridRow: ghost.row + 1 }}
        />
      ) : null}
      {icons.map((icon) => {
        const Icon = icon.icon ?? ICONS[icon.kind];
        const on = chosen.has(icon.key);
        const over = dropKey === icon.key;
        const cell = cells.get(icon.key)!;
        return (
          <button
            key={icon.key}
            type="button"
            role="option"
            aria-selected={on}
            title={icon.note ? `${icon.name}\n${icon.note}` : icon.name}
            data-desktop-icon={icon.key}
            data-cell={`${cell.col},${cell.row}`}
            style={{ gridColumn: cell.col + 1, gridRow: cell.row + 1 }}
            draggable={Boolean(onDragStart || onArrange)}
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
              const keys = chosen.has(icon.key) ? selected : [icon.key];
              if (!chosen.has(icon.key)) onSelect([icon.key], icon.key);
              if (onArrange) {
                const rect = event.currentTarget.getBoundingClientRect();
                moving.current = {
                  keys,
                  anchor: icon.key,
                  dx: event.clientX - rect.left,
                  dy: event.clientY - rect.top,
                };
                event.dataTransfer.setData(DESKTOP_MIME, icon.key);
                event.dataTransfer.effectAllowed = "move";
              }
              onDragStart?.(event, icon.key);
            }}
            onDragEnd={() => {
              moving.current = null;
              setGhost(null);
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
            className={`flex h-full min-w-0 flex-col items-center gap-1.5 overflow-hidden rounded-lg px-1.5 pt-3 pb-2 text-center outline-none select-none focus-visible:ring-2 focus-visible:ring-accent ${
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
