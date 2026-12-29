import { QuickPreview } from "./QuickPreview";
import { previewKey } from "@/domain/vault/quick-preview";
import {
  ArrowLeft,
  Briefcase,
  ChevronRight,
  FileText,
  Folder,
  FolderPlus,
  Plus,
  Upload,
} from "lucide-react";
import { ChatCount } from "@/components/chat/ChatPresence";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import { t, intl } from "@/app/i18n";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopWindows } from "@/app/desktop-windows";
import { useOutside } from "@/app/outside";
import { SharesByInstance } from "@/components/share/RemoteShares";
import { refreshInbox, useInbox, useInboxUnread } from "@/app/inbox";
import { NotRead } from "@/components/ui/NotRead";
import { useCoarsePointer, useTouchIcons, type MenuEvent } from "@/app/touch";
import { usePermissions } from "@/app/permissions";
import { fetchSharedTree } from "@/app/shared-open";
import { moveInShared, report, uploadFolderToShared } from "@/app/shared-actions";
import { copyKeys, pasteInto } from "@/app/vault/clipboard";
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
  type Layout,
  type StepKey,
} from "@/domain/vault/desktop-layout";
import type { SharedTree } from "@/server/share";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { sharedDownload, sharedMenu } from "@/components/share/shared-menu";
import { canEditSharedPortfolio, childrenOf, rootParent } from "@/components/share/shared-tree";
import { FolderCount } from "./FolderCount";
import { useRowMenu } from "./RowMenu";
import {
  droppedNothing,
  ingestExternalFiles,
  isExternalFileDrag,
  readDroppedEntries,
} from "./ingest-files";
import {
  DOC_MIME,
  isSharedDrag,
  isVaultDrag,
  itemsOf,
  MANY_MIME,
  PORT_MIME,
  isPersonalDrag,
  readDrag,
  readMany,
  readShared,
  writeShared,
} from "./drag-keys";
import { DocumentDetails, FolderDetails, IconList, ViewTools } from "./DesktopExplorer";
import { folderLook } from "./folder-look";
import {
  backgroundItems,
  ICONS,
  TINT,
  usePlaceLayout,
  usePersonalEntries,
  type DesktopIcon,
} from "./desktop-icons";

/** Space between two cells, inside CELL_WIDTH and CELL_HEIGHT. */
const GAP = 4;
/** Marks a drag that moves icons to another cell of the same desktop. */
const DESKTOP_MIME = "application/x-grafito-desktop";

type Crumb = {
  label: string;
  onClick?: () => void;
  /** What is dragged onto this step of the path goes into its folder. */
  onDrop?: (data: DataTransfer) => void;
};

/** The floating window a folder is shown in: its own folder and ways to move on. */
export type Windowed = {
  /** Where the window is; for a shared folder, its portfolio. */
  folderId: string | null;
  openFolder: (id: string | null) => void;
  /** The window's own back button; null when it came from nowhere. */
  back: (() => void) | null;
  /** The window is in front: the details panel describes its folder. */
  focused?: boolean;
  /** Read it again. */
  refresh: () => void;
};

/** An icon from a folder entry, with what the list and the details show of it. */
function iconOf(entry: DesktopEntry): DesktopIcon {
  return {
    key: entry.key,
    name: entry.name,
    kind: entry.kind,
    color: "color" in entry ? entry.color : undefined,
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

export function PersonalDesktop({
  onOpenNote,
  windowed,
}: {
  onOpenNote: (id: string) => void;
  windowed: Windowed;
}) {
  const portfolios = useVault((state) => state.portfolios);
  const folderId =
    windowed.folderId && portfolios.some((portfolio) => portfolio.id === windowed.folderId)
      ? windowed.folderId
      : null;
  const [preview, setPreview] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const add = (key: string) =>
    setPicked((current) => (current.includes(key) ? current : [...current, key]));
  const goFolder = windowed.openFolder;
  const can = usePermissions();
  const canManage = can(PERMISSION.portfoliosManage);
  const canUpload = can(PERMISSION.filesUpload) || can(PERMISSION.notesCreate);
  const { openMenu, element: menu } = useRowMenu(
    onOpenNote,
    (target) => add(target.kind === "document" ? `doc:${target.id}` : `port:${target.id}`),
    (id) => useDesktopWindows.getState().open({ kind: "folder", folderId: id }, { fresh: true }),
  );
  const entries = usePersonalEntries(folderId);
  const icons: DesktopIcon[] = entries.map(iconOf);
  // The details pane, inside this folder's own frame: what was clicked, or the folder itself.
  const only = picked.length === 1 ? picked[0]! : null;
  const aside = (hide: () => void) =>
    only?.startsWith("doc:") ? (
      <DocumentDetails id={only.slice(4)} onOpen={onOpenNote} onCollapse={hide} />
    ) : (
      <FolderDetails
        folderId={only?.startsWith("port:") ? only.slice(5) : folderId}
        onOpenNote={onOpenNote}
        onCollapse={hide}
      />
    );
  const trail = trailTo(portfolios, folderId);
  const upload = useRef<HTMLInputElement>(null);
  const place = `personal:${folderId ?? "root"}`;
  const arranged = usePlaceLayout(place);

  // Leave out what was deleted or moved away meanwhile.
  useEffect(() => {
    const here = new Set<string>(entries.map((entry) => entry.key));
    if (picked.some((key) => !here.has(key)))
      setPicked((current) => current.filter((key) => here.has(key)));
  }, [entries, picked]);

  const select = (keys: string[], next: string | null) => {
    setPicked(keys);
    setAnchor(next);
    const only = keys.length === 1 ? keys[0]! : null;
    useDesktopView.getState().setFocus(only?.startsWith("doc:") ? only.slice(4) : null);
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
      explorer="own"
      aside={entries.length > 0 ? aside : undefined}
      trail={[
        {
          label: t("Carpeta Personal"),
          onClick: trail.length ? () => goFolder(null) : undefined,
          onDrop: trail.length ? (data) => moveInto(data, null) : undefined,
        },
        ...trail.map((step, index) => ({
          label: step.name,
          onClick: index < trail.length - 1 ? () => goFolder(step.id) : undefined,
          onDrop:
            index < trail.length - 1 ? (data: DataTransfer) => moveInto(data, step.id) : undefined,
        })),
      ]}
      acceptsDrop={(data) => canManage && !isExternalFileDrag(data) && isVaultDrag(data)}
      back={windowed.back ?? undefined}
      tools={
        <>
          {can(PERMISSION.notesCreate) ? (
            <button
              type="button"
              onClick={() => {
                if (useVault.getState().createDocument(folderId))
                  onOpenNote(useVault.getState().activeId ?? "");
              }}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-3 @2xl:px-4 text-sm font-medium text-accent-fg"
            >
              <Plus className="size-4" />
              <span className="@max-2xl:sr-only">{t("Nueva nota")}</span>
            </button>
          ) : null}
          {canManage ? (
            <button
              type="button"
              onClick={() =>
                useVault.getState().setDialog({ type: "portfolio", parentId: folderId })
              }
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 @2xl:px-4 text-sm text-fg hover:bg-elevated"
            >
              <FolderPlus className="size-4" />
              <span className="@max-2xl:sr-only">{t("Nuevo portafolio")}</span>
            </button>
          ) : null}
          {canUpload ? (
            <button
              type="button"
              onClick={() => upload.current?.click()}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 @2xl:px-4 text-sm text-fg hover:bg-elevated"
            >
              <Upload className="size-4" />
              <span className="@max-2xl:sr-only">{t("Subir archivo")}</span>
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
        onPreview={can(PERMISSION.notesRead) ? setPreview : undefined}
        label={trail.at(-1)?.name ?? t("Carpeta Personal")}
        onMenu={(event, key) => {
          if (!key) {
            const background = backgroundItems(place, Boolean(arranged.layout), windowed.refresh);
            openMenu(
              event,
              folderId
                ? { kind: "portfolio", id: folderId, background }
                : { kind: "root", background },
            );
            return;
          }
          const many = picked.length > 1 && picked.includes(key) ? { many: picked } : {};
          if (key.startsWith("port:"))
            openMenu(event, { kind: "portfolio", id: key.slice(5), ...many });
          else openMenu(event, { kind: "document", id: key.slice(4), ...many });
        }}
        onDelete={(keys) => useVault.getState().setDialog({ type: "delete-many", keys })}
        onClipboard={(action, keys) => {
          if (!can(PERMISSION.notesCreate) || !canUpload) return;
          if (action === "copy") copyKeys(keys);
          else void pasteInto(folderId);
        }}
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
      {preview && can(PERMISSION.notesRead) ? (
        <QuickPreview id={preview} onClose={closePreview} />
      ) : null}
    </DesktopFrame>
  );
}

/**
 * Files dropped on a share, or on a folder of one: into it when the person may edit there, never
 * anywhere else (null: the share's own top folder). Read at once: the browser clears what was
 * dropped once the handler yields.
 */
function dropIntoShare(
  data: DataTransfer,
  shareId: string,
  folderId: string | null,
  onDone?: () => void,
) {
  const reading = readDroppedEntries(data);
  void (async () => {
    const files = await reading;
    if (droppedNothing(files)) return;
    const tree = await fetchSharedTree(shareId, true).catch(() => null);
    const target = tree ? (folderId ?? childrenOf(tree, rootParent(tree))[0]?.id ?? null) : null;
    if (
      !tree ||
      tree.share.kind !== "portfolio" ||
      !target ||
      !canEditSharedPortfolio(tree, target)
    ) {
      report(t("No puedes añadir nada a ese portafolio."));
      return;
    }
    const error = await uploadFolderToShared(shareId, target, files);
    onDone?.();
    report(error);
  })();
}

/** Shares, or workspaces, as icons. */
export function ShareListDesktop({
  workspaces,
  onOpenShare,
  onChanged,
}: {
  workspaces: boolean;
  /** Open a share; false when it could not be opened. */
  onOpenShare: (shareId: string) => Promise<boolean>;
  /** Files were added to a share: what shows it should read it again. */
  onChanged?: (shareId: string) => void;
}) {
  const inbox = useInbox();
  const unread = useInboxUnread();
  const outside = useOutside();
  const items = inbox?.filter((item) => Boolean(item.workspace) === workspaces) ?? null;
  const [selected, setSelected] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const title = workspaces ? t("Espacios de trabajo") : t("Compartidos conmigo");
  const place = workspaces ? "spaces" : "shared";
  const arranged = usePlaceLayout(place);
  const menu = useContextMenu();
  const icons: DesktopIcon[] = (items ?? []).map((item) => ({
    key: `share:${item.id}`,
    name: item.title,
    kind: item.kind === "portfolio" ? "folder" : "file",
    icon: item.kind === "portfolio" ? (workspaces ? Briefcase : Folder) : FileText,
    note: t("De {0}", { 0: item.ownerName }),
    // A shared folder takes files dropped on it; whether they may stay there, the share says.
    drop: item.kind === "portfolio",
  }));
  const own = (
    <>
      {items !== null ? null : unread ? (
        <NotRead onRetry={() => void refreshInbox()} />
      ) : (
        <p className="text-sm text-faint">{t("Cargando…")}</p>
      )}
      {items && items.length === 0 && (workspaces || outside.places) ? (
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
        acceptsDrop={isExternalFileDrag}
        onDropOn={(data, key) =>
          dropIntoShare(data, key.slice(6), null, () => onChanged?.(key.slice(6)))
        }
        label={title}
        onMenu={(event, key) => {
          if (!key)
            menu.open(
              event,
              backgroundItems(place, Boolean(arranged.layout), () => {
                void refreshInbox();
                void outside.reload();
              }),
            );
        }}
        {...arranged}
      />
    </>
  );
  return (
    <DesktopFrame place={place} trail={[{ label: title }]}>
      {workspaces ? (
        own
      ) : (
        <SharesByInstance {...outside} none={items?.length === 0}>
          {own}
        </SharesByInstance>
      )}
      {menu.element}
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
  /** Documents open in windows of their own. */
  windowed: Windowed & { openDocument: (docId: string) => void };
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
  const trail = trailTo(tree.portfolios, here);
  const goFolder = windowed.openFolder;
  const menu = useContextMenu();
  const place = `share:${tree.share.id}:${here ?? "root"}`;
  const arranged = usePlaceLayout(place);
  const refresh = windowed.refresh;
  const can = usePermissions();
  const canMove = can(PERMISSION.portfoliosManage);
  const mayExport = can(PERMISSION.notesExport);
  const fromPersonal = (data: DataTransfer) =>
    Boolean(tree.share.workspace) && canMove && isPersonalDrag(data);
  /** What comes from this same share, or into a workspace from the Carpeta Personal. */
  const moveInto = (data: DataTransfer, target: string | null) => {
    if (fromPersonal(data)) {
      const items = readMany(data) ?? [readDrag(data)].flatMap((item) => item ?? []);
      const keys = items.map(({ kind, id }) => `${kind === "document" ? "doc" : "port"}:${id}`);
      // It becomes the organization's: the dialog says so before anything moves.
      if (keys.length && target)
        useVault.getState().setDialog({
          type: "to-workspace",
          keys,
          start: { shareId: tree.share.id, folderId: target },
        });
      return;
    }
    const dragged = readShared(data);
    if (!dragged || dragged.shareId !== tree.share.id) return;
    const placeOf = (item: ReturnType<typeof itemsOf>[number]) =>
      item.kind === "document"
        ? tree.documents.find((document) => document.id === item.id)?.portfolioId
        : tree.portfolios.find((portfolio) => portfolio.id === item.id)?.parentId;
    const items = itemsOf(dragged.keys).filter(
      (item) => item.id !== target && placeOf(item) !== target,
    );
    setSelected([]);
    void moveInShared(tree.share.id, items, target);
  };
  return (
    <DesktopFrame
      place={place}
      explorer="shared"
      trail={[
        ...(trail.length === 0 ? [{ label: tree.share.title }] : []),
        ...trail.map((step, index) => ({
          label: step.name,
          onClick: index < trail.length - 1 ? () => goFolder(step.id) : undefined,
          onDrop:
            index < trail.length - 1 && canEditSharedPortfolio(tree, step.id)
              ? (data: DataTransfer) => moveInto(data, step.id)
              : undefined,
        })),
      ]}
      acceptsDrop={(data) => canMove && (isSharedDrag(data) || fromPersonal(data))}
      back={windowed.back ?? undefined}
      count={<p className="mt-1 text-xs text-faint">{t("De {0}", { 0: tree.share.ownerName })}</p>}
    >
      {entries.length === 0 ? (
        <p className="mb-4 text-sm text-faint">{t("Este portafolio está vacío.")}</p>
      ) : null}
      <FolderIcons
        icons={entries.map((entry) => ({
          ...iconOf(entry),
          drop: entry.kind === "folder" && canEditSharedPortfolio(tree, entry.id),
        }))}
        onDragStart={
          canMove
            ? (event, key) =>
                writeShared(
                  event.dataTransfer,
                  tree.share.id,
                  selected.includes(key) ? selected : [key],
                )
            : undefined
        }
        acceptsDrop={(data) =>
          isExternalFileDrag(data) || (canMove && isSharedDrag(data)) || fromPersonal(data)
        }
        onDropOn={(data, key) => {
          if (isExternalFileDrag(data)) dropIntoShare(data, tree.share.id, key.slice(5), refresh);
          else moveInto(data, key.slice(5));
        }}
        onDropBackground={(data) => {
          if (isSharedDrag(data) || fromPersonal(data)) {
            moveInto(data, here);
            return true;
          }
          if (!isExternalFileDrag(data)) return false;
          dropIntoShare(data, tree.share.id, here, refresh);
          return true;
        }}
        closed={!canEditSharedPortfolio(tree, here)}
        selected={selected}
        onSelect={(keys) => setSelected(keys)}
        onOpen={(key) => {
          if (key.startsWith("port:")) goFolder(key.slice(5));
          else windowed.openDocument(key.slice(4));
        }}
        onMenu={(event, key) => {
          const target = key?.startsWith("doc:")
            ? { kind: "doc" as const, id: key.slice(4) }
            : { kind: "portfolio" as const, id: key ? key.slice(5) : here };
          if (key && selected.length > 1 && selected.includes(key)) {
            const of = (kind: string) =>
              selected.filter((one) => one.startsWith(kind)).map((one) => one.slice(kind.length));
            const chosen = { portfolios: of("port:"), documents: of("doc:") };
            const download = sharedDownload(tree, chosen, mayExport);
            if (download.length) menu.open(event, download);
            return;
          }
          const items = sharedMenu(tree, target, refresh, mayExport);
          if (!key)
            items.splice(
              items[0]?.items ? 1 : 0,
              0,
              ...backgroundItems(place, Boolean(arranged.layout), refresh),
            );
          menu.open(event, items);
        }}
        label={trail.at(-1)?.name ?? tree.share.title}
        {...arranged}
      />
      {menu.element}
    </DesktopFrame>
  );
}

/** From this width the details have room beside the icons. */
const DETAILS_BESIDE = 768;

/** The details over the icons: it takes the focus, and Escape closes it. */
function DetailsOver({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.querySelector("button")?.focus(), []);
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t("Detalles")}
      data-ui="window-details-over"
      onKeyDown={(event) => {
        // Not that of something opened from it, which is drawn elsewhere.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className="absolute inset-y-0 right-0 z-10 w-80 max-w-full bg-surface shadow-2xl"
    >
      {children}
    </div>
  );
}

/** The path, the back button, the actions and the icons below. */
function DesktopFrame({
  place,
  trail,
  back,
  tools,
  count,
  explorer,
  aside,
  acceptsDrop,
  children,
}: {
  /** What the steps of the path take. */
  acceptsDrop?: (data: DataTransfer) => boolean;
  /** The desktop's name for its saved layout (app/desktop-layout.ts). */
  place: string;
  /** A folder: tiles or list, the order and (own folders) the details panel. */
  explorer?: "own" | "shared";
  /** The details pane, beside the icons or, without room, over them; it is given how to hide it. */
  aside?: (hide: () => void) => ReactNode;
  trail: Crumb[];
  back?: () => void;
  tools?: ReactNode;
  count?: ReactNode;
  children: ReactNode;
}) {
  const [over, setOver] = useState<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Minimized it has no width, and stays as it was.
    const measure = () => element.clientWidth && setNarrow(element.clientWidth < DETAILS_BESIDE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Beside the icons it is a preference; over them, only what was asked for now.
  const beside = useDesktopView((state) => state.details);
  const [above, setAbove] = useState(false);
  const shown = aside && (narrow ? above : beside);
  const hide = () => {
    if (narrow) setAbove(false);
    else useDesktopView.getState().setDetails(false);
    toggle.current?.focus();
  };
  return (
    <div
      ref={frame}
      data-ui="window-content"
      className="group/desk relative flex h-full min-h-0 flex-col bg-bg bg-cover bg-center"
    >
      {/* Above the icons, so menus from the toolbar open over them. */}
      <div className="@container relative z-20 shrink-0 px-3 pt-3">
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
                    onDragOver={(event) => {
                      if (!step.onDrop || !acceptsDrop?.(event.dataTransfer)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setOver(index);
                    }}
                    onDragLeave={() => setOver(null)}
                    onDrop={(event) => {
                      setOver(null);
                      if (!step.onDrop || !acceptsDrop?.(event.dataTransfer)) return;
                      event.preventDefault();
                      event.stopPropagation();
                      step.onDrop(event.dataTransfer);
                    }}
                    className={`truncate rounded px-1 hover:bg-elevated hover:text-fg ${over === index ? "bg-accent/20 text-fg ring-1 ring-accent" : "text-muted"}`}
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
            {explorer ? (
              <ViewTools
                place={place}
                details={
                  aside
                    ? {
                        on: Boolean(shown),
                        toggle: () =>
                          narrow ? setAbove(!above) : useDesktopView.getState().setDetails(!beside),
                        button: toggle,
                      }
                    : null
                }
              />
            ) : null}
          </span>
        </div>
        {count ? <div className="w-fit rounded-md px-1">{count}</div> : null}
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 pt-3 pb-4">{children}</div>
        {shown && narrow ? (
          <DetailsOver onClose={hide}>{aside(hide)}</DetailsOver>
        ) : shown ? (
          <div data-ui="window-details" className="h-full w-72 shrink-0">
            {aside(hide)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What follows the pointer: the icon alone. The browser's own picture of the button would carry
 * its selection's frame along.
 */
function dragPicture(event: DragEvent<HTMLElement>) {
  const source = event.currentTarget;
  const box = source.getBoundingClientRect();
  const picture = source.cloneNode(true) as HTMLElement;
  picture.removeAttribute("data-desktop-icon");
  picture.className =
    "flex flex-col items-center gap-0.5 overflow-hidden px-1 pt-1.5 pb-1 text-center";
  Object.assign(picture.style, {
    position: "fixed",
    left: "-1000px",
    top: "0",
    width: `${box.width}px`,
    background: "transparent",
    border: "0",
    outline: "none",
    boxShadow: "none",
  });
  document.body.append(picture);
  event.dataTransfer.setDragImage(picture, event.clientX - box.left, event.clientY - box.top);
  setTimeout(() => picture.remove());
}

/**
 * Icons in a grid filled row by row, or column by column (`vertical`). Click selects (Ctrl adds, Shift takes a range), a drag on
 * the background draws a marquee, double click or Enter opens; arrows move, Delete deletes,
 * F2 renames, Ctrl+A selects all and Esc clears.
 */
export function IconGrid({
  icons,
  selected,
  anchor = null,
  onSelect,
  onOpen,
  onPreview,
  onMenu,
  onDelete,
  onClipboard,
  onRename,
  onDragStart,
  acceptsDrop,
  onDropOn,
  onDropBackground,
  closed = false,
  into,
  layout = null,
  onArrange,
  label,
  vertical = false,
}: {
  icons: DesktopIcon[];
  selected: string[];
  anchor?: string | null;
  onSelect: (keys: string[], anchor: string | null) => void;
  onOpen: (key: string) => void;
  onPreview?: (docId: string) => void;
  /** Right click on an icon, or on the background with null. */
  onMenu?: (event: MenuEvent, key: string | null) => void;
  onDelete?: (keys: string[]) => void;
  /** Ctrl+C with something selected, and Ctrl+V. */
  onClipboard?: (action: "copy" | "paste", keys: string[]) => void;
  onRename?: (key: string) => void;
  onDragStart?: (event: DragEvent, key: string) => void;
  acceptsDrop?: (data: DataTransfer) => boolean;
  onDropOn?: (data: DataTransfer, key: string) => void;
  /** A drop on the background; return false to let it reach the workspace. */
  onDropBackground?: (data: DataTransfer) => boolean;
  /** Files dropped on the background are refused. */
  closed?: boolean;
  /** Where files dropped on the background go, when it is not what the label says. */
  into?: string;
  /** The saved cells of these icons; none: row by row in the given order. */
  layout?: Layout | null;
  /** An icon dragged to another cell: the whole layout to keep. Without it icons do not move. */
  onArrange?: (layout: Layout) => void;
  label: string;
  /** Fill down each column first, as a desktop does, as many rows as fit the height. */
  vertical?: boolean;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(6);
  const [fit, setFit] = useState(4);
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const box = element.parentElement;
    const measure = () => {
      setColumns(columnsFor(element.clientWidth));
      if (!vertical || !box) return;
      // The rows that fit between the top of the grid and the bottom of what scrolls it.
      const room = box.getBoundingClientRect().bottom - element.getBoundingClientRect().top - 16;
      setFit(Math.max(1, Math.floor((room + GAP) / CELL_HEIGHT)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (vertical && box) observer.observe(box);
    return () => observer.disconnect();
  }, [vertical]);
  // The icon being dragged to another cell, with where the pointer held it.
  const moving = useRef<{ keys: string[]; anchor: string; dx: number; dy: number } | null>(null);
  const [marquee, setMarquee] = useState<{
    from: { x: number; y: number };
    to: { x: number; y: number };
    base: string[];
  } | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const coarse = useCoarsePointer();
  const ask = (event: MenuEvent, key: string | null) => {
    if (key && !chosen.has(key)) onSelect([key], key);
    onMenu?.(event, key);
  };
  const finger = useTouchIcons(onMenu ? ask : undefined);
  // Where the arrow keys are, apart from the Shift anchor.
  const cursor = useRef<string | null>(null);
  const cells = useMemo(
    () =>
      arrange(
        icons.map((icon) => icon.key),
        layout,
        columns,
        vertical ? fit : undefined,
      ),
    [icons, layout, columns, vertical, fit],
  );
  const order = useMemo(() => readingOrder(cells, vertical), [cells, vertical]);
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
    if (finger.wasHeld()) return;
    if (finger.tapped()) {
      // Fingers have no double click: a tap opens.
      onSelect([key], key);
      onOpen(key);
      return;
    }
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
    const preview = onPreview && previewKey(event.nativeEvent, selected);
    if (preview && onPreview) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onPreview(preview);
      return;
    }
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
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && onClipboard) {
      const action = key.toLowerCase();
      if ((action === "c" && selected.length > 0) || action === "v") {
        event.preventDefault();
        onClipboard(action === "c" ? "copy" : "paste", selected);
        return;
      }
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
    if (event.pointerType === "touch") {
      // A finger on the background scrolls.
      onSelect([], null);
      return;
    }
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
      data-drop-into={onDropBackground ? (into ?? label) : undefined}
      data-drop-closed={closed || undefined}
      {...finger.handlers}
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
          return;
        }
        if (!onDropBackground || !acceptsDrop?.(event.dataTransfer)) return;
        if (isExternalFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        if (moving.current && onArrange) {
          event.preventDefault();
          event.stopPropagation();
          const held = moving.current;
          const target = targetCell(event);
          moving.current = null;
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
      className="relative grid min-h-full grow content-start outline-none"
    >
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
            data-drop-into={icon.drop ? icon.name : undefined}
            data-cell={`${cell.col},${cell.row}`}
            style={{ gridColumn: cell.col + 1, gridRow: cell.row + 1 }}
            draggable={!coarse && Boolean(onDragStart || onArrange)}
            tabIndex={icon.key === current || (!current && icon.key === order[0]) ? 0 : -1}
            onClick={(event) => click(event, icon.key)}
            onDoubleClick={(event) => {
              event.preventDefault();
              onOpen(icon.key);
            }}
            onContextMenu={(event) => {
              if (onMenu) ask(event, icon.key);
            }}
            onDragStart={(event) => {
              dragPicture(event);
              setDragging(true);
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
              setDragging(false);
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
            className={`flex w-full min-w-0 flex-col items-center gap-0.5 self-start justify-self-center overflow-hidden rounded-lg px-1 pt-1.5 pb-1 text-center outline-none select-none focus-visible:ring-2 focus-visible:ring-accent ${
              over
                ? "bg-accent/20 ring-1 ring-accent"
                : on
                  ? dragging
                    ? "opacity-50"
                    : "bg-accent/15 ring-1 ring-accent/50"
                  : "hover:bg-elevated"
            }`}
          >
            <span className="relative">
              <Icon
                aria-hidden
                strokeWidth={1.25}
                className={`size-16 shrink-0 drop-shadow-sm ${
                  // Folders filled, as a file explorer draws them; places keep their own drawing.
                  icon.kind === "folder" && !icon.icon
                    ? folderLook(icon.color).icon
                    : (TINT[icon.kind] ?? "text-muted")
                }`}
              />
              {icon.key === "place:chat" ? <ChatCount /> : null}
            </span>
            <span
              className={`${icon.note ? "line-clamp-1" : "line-clamp-2"} w-full text-xs leading-snug break-words text-fg`}
            >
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
