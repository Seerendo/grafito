import { previewKey } from "@/domain/vault/quick-preview";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, LayoutGrid, List, PanelRight } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from "react";
import { intl, t } from "@/app/i18n";
import { useDesktopView } from "@/app/desktop-view";
import { useCoarsePointer, useTouchIcons, type MenuEvent } from "@/app/touch";
import { useShareTree } from "@/app/share-trees";
import { useVault } from "@/app/vault/store";
import { sharedProperties } from "@/server/properties.functions";
import type { Document } from "@/domain/vault/types";
import { Modal } from "@/components/ui/Modal";
import {
  descendantsOf,
  extensionOfName,
  formatBytes,
  iconKind,
  rangeOf,
  trailTo,
  type Sort,
  type SortKey,
} from "@/domain/vault/desktop";
import { useGraphAvailable, vaultVersion } from "@/app/graph";
import { usePermissions } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { DocumentTimeline } from "./DocumentTimeline";
import { Organize } from "./Organize";
import { FileConnections } from "./FileConnections";
import { isExternalFileDrag } from "./ingest-files";
import { GraphView } from "./GraphView";
import { folderLook } from "./folder-look";
import { ICONS, TINT, formatWhen, typeLabel, type DesktopIcon } from "./desktop-icons";

/**
 * What makes the desktop a file explorer: tiles or a list, the order, the details panel of a
 * folder (with its graph) and an item's properties.
 */

const SORT_NAMES: Record<SortKey, () => string> = {
  name: () => t("Nombre"),
  updated: () => t("Fecha de modificación"),
  created: () => t("Fecha de creación"),
  type: () => t("Tipo"),
  size: () => t("Tamaño"),
};

/** Tiles or list, the order and the details panel, as an explorer's toolbar. */
export function ViewTools({
  place,
  details = null,
}: {
  place: string;
  /** Whether the details panel is seen, and how to change it; null where there is none. */
  details?: { on: boolean; toggle: () => void; button: Ref<HTMLButtonElement> } | null;
}) {
  const look = useDesktopView((state) => state.look);
  const sort = useDesktopView((state) => state.sort);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: globalThis.MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const view = useDesktopView.getState();
  const button = (on: boolean) =>
    `grid size-10 place-items-center rounded-md border ${
      on
        ? "border-accent/60 bg-accent/15 text-fg"
        : "border-line text-muted hover:bg-elevated hover:text-fg"
    }`;
  const pick = (next: Sort) => {
    applySort(next, place);
    setOpen(false);
  };
  return (
    <>
      <div ref={menu} className="relative">
        <button
          type="button"
          data-ui="desktop-sort"
          aria-haspopup="menu"
          aria-expanded={open}
          title={t("Ordenar por")}
          aria-label={t("Ordenar por")}
          onClick={() => setOpen((value) => !value)}
          className="grid size-10 place-items-center rounded-md border border-line text-muted hover:bg-elevated hover:text-fg"
        >
          <ArrowUpDown className="size-4" />
        </button>
        {open ? (
          <div
            role="menu"
            aria-label={t("Ordenar por")}
            className="absolute right-0 top-12 z-30 w-60 rounded-lg border border-line bg-surface p-1 shadow-xl"
          >
            {(Object.keys(SORT_NAMES) as SortKey[]).map((by) => (
              <button
                key={by}
                type="button"
                role="menuitemradio"
                aria-checked={sort.by === by}
                data-sort={by}
                onClick={() => pick({ by, desc: sort.desc })}
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-elevated"
              >
                <Check className={`size-4 ${sort.by === by ? "" : "invisible"}`} />
                {SORT_NAMES[by]()}
              </button>
            ))}
            <div className="my-1 border-t border-line" />
            {[false, true].map((desc) => (
              <button
                key={String(desc)}
                type="button"
                role="menuitemradio"
                aria-checked={sort.desc === desc}
                data-sort-direction={desc ? "desc" : "asc"}
                onClick={() => pick({ by: sort.by, desc })}
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-elevated"
              >
                <Check className={`size-4 ${sort.desc === desc ? "" : "invisible"}`} />
                {desc ? t("Descendente") : t("Ascendente")}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <span role="group" aria-label={t("Vista")} className="flex gap-1">
        <button
          type="button"
          data-ui="desktop-look-tiles"
          aria-pressed={look === "tiles"}
          title={t("Mosaico")}
          aria-label={t("Mosaico")}
          onClick={() => view.setLook("tiles")}
          className={button(look === "tiles")}
        >
          <LayoutGrid className="size-4" />
        </button>
        <button
          type="button"
          data-ui="desktop-look-list"
          aria-pressed={look === "list"}
          title={t("Lista")}
          aria-label={t("Lista")}
          onClick={() => view.setLook("list")}
          className={button(look === "list")}
        >
          <List className="size-4" />
        </button>
      </span>
      {details ? (
        <button
          ref={details.button}
          type="button"
          data-ui="desktop-details"
          aria-pressed={details.on}
          title={t("Detalles")}
          aria-label={t("Detalles")}
          onClick={details.toggle}
          className={button(details.on)}
        >
          <PanelRight className="size-4" />
        </button>
      ) : null}
    </>
  );
}

/** Documents up to which the details of a folder draw its graph without being asked. */
const GRAPH_AT_ONCE = 1500;

/** A new order puts the icons back in rows: a hand-made layout would hide it. */
function applySort(next: Sort, place: string) {
  useDesktopView.getState().setSort(next);
  void import("@/app/desktop-layout").then(({ useDesktopLayout }) => {
    const layouts = useDesktopLayout.getState().layouts;
    // Every arranged folder follows the order, not only this one.
    for (const key of Object.keys(layouts)) {
      if (key === place || key.startsWith("personal:") || key.startsWith("share:"))
        useDesktopLayout.getState().setLayout(key, null);
    }
  });
}

/**
 * The icons as rows with their name, date, type and size. Click selects (Ctrl adds, Shift takes
 * a range), double click or Enter opens; arrows move, Delete deletes, F2 renames, Ctrl+A selects
 * all and Esc clears. A column's heading sorts by it.
 */
export function IconList({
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
  closed = false,
  onDropOn,
  onDropBackground,
  label,
}: {
  icons: DesktopIcon[];
  selected: string[];
  anchor?: string | null;
  onSelect: (keys: string[], anchor: string | null) => void;
  onOpen: (key: string) => void;
  onPreview?: (docId: string) => void;
  onMenu?: (event: MenuEvent, key: string | null) => void;
  onDelete?: (keys: string[]) => void;
  /** Ctrl+C with something selected, and Ctrl+V. */
  onClipboard?: (action: "copy" | "paste", keys: string[]) => void;
  onRename?: (key: string) => void;
  onDragStart?: (event: DragEvent, key: string) => void;
  acceptsDrop?: (data: DataTransfer) => boolean;
  /** Files dropped on the background are refused. */
  closed?: boolean;
  onDropOn?: (data: DataTransfer, key: string) => void;
  onDropBackground?: (data: DataTransfer) => boolean;
  label: string;
}) {
  const sort = useDesktopView((state) => state.sort);
  const list = useRef<HTMLDivElement>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const order = icons.map((icon) => icon.key);
  const chosen = new Set(selected);
  const current = anchor && order.includes(anchor) ? anchor : (selected.at(-1) ?? null);

  const focusRow = (key: string) =>
    list.current?.querySelector<HTMLElement>(`[data-desktop-icon="${CSS.escape(key)}"]`)?.focus();

  const coarse = useCoarsePointer();
  const ask = (event: MenuEvent, key: string | null) => {
    if (key && !chosen.has(key)) onSelect([key], key);
    onMenu?.(event, key);
  };
  const finger = useTouchIcons(onMenu ? ask : undefined);

  const click = (event: MouseEvent, key: string) => {
    event.stopPropagation();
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
    if (
      (event.target as HTMLElement).closest(
        "input, textarea, select, [contenteditable=true], [data-sort-column]",
      )
    )
      return;
    if (useVault.getState().dialog) return;
    const preview = onPreview && previewKey(event.nativeEvent, selected);
    if (preview && onPreview) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onPreview(preview);
      return;
    }
    const key = event.key;
    if (["ArrowUp", "ArrowDown", "Home", "End"].includes(key)) {
      event.preventDefault();
      if (order.length === 0) return;
      const at = current ? order.indexOf(current) : -1;
      const index =
        key === "Home"
          ? 0
          : key === "End"
            ? order.length - 1
            : Math.min(order.length - 1, Math.max(0, at + (key === "ArrowDown" ? 1 : -1)));
      const next = order[index]!;
      if (event.shiftKey) onSelect(rangeOf(order, current ?? next, next), current ?? next);
      else onSelect([next], next);
      focusRow(next);
      return;
    }
    if (key === "Enter" && current && chosen.has(current)) {
      event.preventDefault();
      onOpen(current);
    } else if (key === "Delete" && onDelete && selected.length > 0) {
      event.preventDefault();
      onDelete(selected);
    } else if (key === "F2" && onRename && selected.length === 1) {
      event.preventDefault();
      onRename(selected[0]!);
    } else if (
      onClipboard &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      ((key.toLowerCase() === "c" && selected.length > 0) || key.toLowerCase() === "v")
    ) {
      event.preventDefault();
      onClipboard(key.toLowerCase() === "c" ? "copy" : "paste", selected);
    } else if (key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSelect(order, order[0] ?? null);
    } else if (key === "Escape" && selected.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      onSelect([], null);
    }
  };

  const heading = (by: SortKey, text: string, className: string) => (
    <button
      type="button"
      role="columnheader"
      aria-sort={sort.by === by ? (sort.desc ? "descending" : "ascending") : "none"}
      data-sort-column={by}
      onClick={() =>
        applySort(
          { by, desc: sort.by === by ? !sort.desc : by === "updated" || by === "created" },
          "",
        )
      }
      className={`flex items-center gap-1 truncate px-2 text-left hover:text-fg ${className}`}
    >
      {text}
      {sort.by === by ? (
        sort.desc ? (
          <ArrowDown className="size-3 shrink-0" />
        ) : (
          <ArrowUp className="size-3 shrink-0" />
        )
      ) : null}
    </button>
  );

  const columns = "grid grid-cols-[minmax(0,1fr)_9.5rem_9rem_5.5rem] items-center";

  return (
    <div
      ref={list}
      role="listbox"
      aria-label={label}
      aria-multiselectable
      tabIndex={0}
      data-ui="desktop-list"
      data-drop-into={onDropBackground ? label : undefined}
      data-drop-closed={closed || undefined}
      {...finger.handlers}
      onKeyDown={keyDown}
      onClick={() => onSelect([], null)}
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
      className="@container min-h-full text-sm outline-none"
    >
      <div
        role="row"
        className={`${columns} sticky top-0 z-10 h-9 border-b border-line bg-bg text-xs text-muted @max-2xl:grid-cols-[minmax(0,1fr)_9.5rem]`}
        onClick={(event) => event.stopPropagation()}
      >
        {heading("name", t("Nombre"), "")}
        {heading("updated", t("Fecha de modificación"), "")}
        {heading("type", t("Tipo"), "@max-2xl:hidden")}
        {heading("size", t("Tamaño"), "justify-end @max-2xl:hidden")}
      </div>
      {icons.map((icon) => {
        const Icon = icon.icon ?? ICONS[icon.kind];
        const on = chosen.has(icon.key);
        const over = dropKey === icon.key;
        const facts = icon.facts ?? {};
        return (
          <div
            key={icon.key}
            role="option"
            aria-selected={on}
            tabIndex={icon.key === current || (!current && icon.key === order[0]) ? 0 : -1}
            data-desktop-icon={icon.key}
            data-drop-into={icon.drop ? icon.name : undefined}
            title={icon.name}
            draggable={!coarse && Boolean(onDragStart)}
            onClick={(event) => click(event, icon.key)}
            onDoubleClick={(event) => {
              event.preventDefault();
              onOpen(icon.key);
            }}
            onContextMenu={(event) => {
              if (onMenu) ask(event, icon.key);
            }}
            onDragStart={(event) => {
              if (!chosen.has(icon.key)) onSelect([icon.key], icon.key);
              onDragStart?.(event, icon.key);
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
            className={`${columns} h-9 cursor-default rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-accent @max-2xl:grid-cols-[minmax(0,1fr)_9.5rem] ${
              over ? "bg-accent/20 ring-1 ring-accent" : on ? "bg-accent/15" : "hover:bg-elevated"
            }`}
          >
            <span className="flex min-w-0 items-center gap-2 px-2">
              <Icon
                aria-hidden
                strokeWidth={1.6}
                className={`size-4 shrink-0 ${
                  icon.kind === "folder" && !icon.icon
                    ? folderLook(icon.color).icon
                    : (TINT[icon.kind] ?? "text-muted")
                }`}
              />
              <span className="truncate text-fg">{icon.name}</span>
            </span>
            <span className="truncate px-2 text-xs text-muted tabular-nums">
              {formatWhen(facts.updatedAt)}
            </span>
            <span className="truncate px-2 text-xs text-muted @max-2xl:hidden">
              {icon.note ?? typeLabel(icon.kind, facts.fileName)}
            </span>
            <span className="truncate px-2 text-right text-xs text-muted tabular-nums @max-2xl:hidden">
              {facts.size !== undefined ? formatBytes(facts.size, intl()) : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** What a personal folder holds, counted through every level below it. */
function useFolderTotals(folderId: string | null) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  return useMemo(() => {
    const below = descendantsOf(portfolios, documents, folderId);
    const files = below.documents.filter((document) => document.kind === "file");
    const bytes = below.documents.reduce(
      (sum, document) =>
        sum +
        (document.kind === "file"
          ? (document.file?.size ?? 0)
          : new TextEncoder().encode(document.content).length),
      0,
    );
    return {
      below,
      folders: below.portfolios.length,
      notes: below.documents.length - files.length,
      files: files.length,
      bytes,
    };
  }, [documents, portfolios, folderId]);
}

function Fact({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2 py-1 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="break-words text-fg">{value}</dd>
    </div>
  );
}

function locationOf(folderId: string | null) {
  const portfolios = useVault.getState().portfolios;
  return [t("Carpeta Personal"), ...trailTo(portfolios, folderId).map((step) => step.name)].join(
    " / ",
  );
}

/**
 * The details panel of a personal folder: what it holds and its graph, the links between the
 * documents inside it at any depth (Grafeno keeps one graph per vault; this is its slice).
 */
export function FolderDetails({
  folderId,
  onOpenNote,
  onCollapse,
}: {
  folderId: string | null;
  onOpenNote: (id: string) => void;
  onCollapse?: () => void;
}) {
  const name = useVault((state) =>
    folderId
      ? (state.portfolios.find((portfolio) => portfolio.id === folderId)?.name ?? "")
      : t("Carpeta Personal"),
  );
  const color = useVault(
    (state) => state.portfolios.find((portfolio) => portfolio.id === folderId)?.color,
  );
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const totals = useFolderTotals(folderId);
  const source = useMemo(
    () => ({
      documents: totals.below.documents,
      portfolios: totals.below.portfolios,
      activeId: null,
      onSelect: () => undefined,
      scope: {},
      version: vaultVersion(documents, portfolios),
    }),
    [totals.below, documents, portfolios],
  );
  // Without a graphics card, thousands of documents kept the page from answering for seconds
  // each time the folder was shown: then it is drawn only when asked for.
  const [asked, setAsked] = useState<string | null>();
  const drawn = asked === folderId || totals.below.documents.length <= GRAPH_AT_ONCE;
  const parent = folderId
    ? (portfolios.find((portfolio) => portfolio.id === folderId)?.parentId ?? null)
    : undefined;
  return (
    <aside
      data-ui="context"
      data-details="folder"
      className="flex h-full min-h-0 w-full flex-col overflow-y-auto border-l border-line px-3 py-1"
    >
      <HideButton onCollapse={onCollapse} />
      <section className="border-b border-line pb-3">
        <div className="flex items-center gap-3 py-2">
          <ICONS.folder
            aria-hidden
            strokeWidth={1.4}
            className={`size-10 shrink-0 ${folderLook(color).icon}`}
          />
          <h2 className="min-w-0 truncate font-serif text-lg" data-ui="details-title">
            {name}
          </h2>
        </div>
        <dl>
          <Fact label={t("Tipo")} value={t("Carpeta")} />
          {parent !== undefined ? <Fact label={t("Ubicación")} value={locationOf(parent)} /> : null}
          <Fact
            label={t("Contiene")}
            value={t("{0} carpetas, {1} notas, {2} archivos", {
              0: totals.folders,
              1: totals.notes,
              2: totals.files,
            })}
          />
          <Fact label={t("Tamaño")} value={formatBytes(totals.bytes, intl())} />
        </dl>
      </section>
      <section data-ui="folder-graph" className="flex min-h-0 flex-col py-3">
        <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{t("Grafo")}</p>
        {totals.below.documents.length === 0 ? (
          <p className="text-sm text-faint italic">{t("Sin documentos en esta carpeta.")}</p>
        ) : (
          <div className="h-72 overflow-hidden rounded-lg border border-line bg-bg">
            {drawn ? (
              <GraphView compact source={source} onOpenNote={onOpenNote} />
            ) : (
              <button
                type="button"
                onClick={() => setAsked(folderId)}
                className="size-full text-sm text-muted hover:text-fg"
              >
                {t("Abrir el grafo")}
              </button>
            )}
          </div>
        )}
      </section>
    </aside>
  );
}

/** An item's properties, as a file explorer shows them: the full name with its extension. */
export function PropertiesDialog({
  kind,
  id,
  onClose,
}: {
  kind: "document" | "portfolio";
  id: string;
  onClose: () => void;
}) {
  const document = useVault((state) =>
    kind === "document" ? state.documents.find((item) => item.id === id) : undefined,
  );
  const portfolio = useVault((state) =>
    kind === "portfolio" ? state.portfolios.find((item) => item.id === id) : undefined,
  );
  const totals = useFolderTotals(kind === "portfolio" ? id : null);
  if (!document && !portfolio) {
    return (
      <Modal title={t("Propiedades")} onClose={onClose}>
        <p className="text-sm text-muted">{t("Este documento ya no está.")}</p>
      </Modal>
    );
  }
  if (portfolio) {
    return (
      <Modal title={t("Propiedades de {0}", { 0: portfolio.name })} onClose={onClose}>
        <dl data-ui="properties">
          <Fact label={t("Nombre")} value={portfolio.name} />
          <Fact label={t("Tipo")} value={t("Carpeta")} />
          <Fact label={t("Ubicación")} value={locationOf(portfolio.parentId)} />
          <Fact
            label={t("Contiene")}
            value={t("{0} carpetas, {1} notas, {2} archivos", {
              0: totals.folders,
              1: totals.notes,
              2: totals.files,
            })}
          />
          <Fact label={t("Tamaño")} value={formatBytes(totals.bytes, intl())} />
        </dl>
      </Modal>
    );
  }
  return (
    <Modal title={t("Propiedades de {0}", { 0: document!.title })} onClose={onClose}>
      <DocumentFacts document={document!} />
    </Modal>
  );
}

/** The same of something in a shared folder or a workspace, as far as the caller can see it. */
export function SharedPropertiesDialog({
  shareId,
  kind,
  id,
  onClose,
}: {
  shareId: string;
  kind: "document" | "portfolio";
  id: string;
  onClose: () => void;
}) {
  const tree = useShareTree(shareId);
  const [extra, setExtra] = useState<Awaited<ReturnType<typeof sharedProperties>>>(null);
  useEffect(() => {
    let alive = true;
    void sharedProperties({ data: { shareId, kind, id } })
      .then((next) => {
        if (alive) setExtra(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [shareId, kind, id]);
  if (!tree)
    return (
      <Modal title={t("Propiedades")} onClose={onClose}>
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      </Modal>
    );
  const shared = tree === "missing" ? null : tree;
  const document = kind === "document" && shared?.documents.find((item) => item.id === id);
  const portfolio = kind === "portfolio" && shared?.portfolios.find((item) => item.id === id);
  const size = extra?.bytes == null ? "" : sizeOf(extra.bytes);
  const place = (folderId: string | null) =>
    trailTo(shared?.portfolios ?? [], folderId)
      .map((step) => step.name)
      .join(" / ") ||
    (shared?.share.title ?? "");
  if (document) {
    const fullName = document.file ? document.file.name : `${document.title}.md`;
    const extension = extensionOfName(fullName);
    return (
      <Modal title={t("Propiedades de {0}", { 0: document.title })} onClose={onClose}>
        <dl data-ui="properties">
          <Fact label={t("Nombre")} value={fullName} />
          <Fact
            label={t("Tipo")}
            value={`${typeLabel(iconKind(document), document.file?.name)}${extension ? ` (.${extension})` : ""}`}
          />
          <Fact label={t("Formato")} value={document.file?.mime ?? ""} />
          <Fact label={t("Ubicación")} value={place(document.portfolioId)} />
          <Fact label={t("Tamaño")} value={size} />
          <Fact label={t("Creado")} value={extra?.createdAt ? formatWhen(extra.createdAt) : ""} />
          <Fact label={t("Modificado")} value={formatWhen(Date.parse(document.updatedAt))} />
          <Fact label={t("Modificado por")} value={document.updatedBy} />
        </dl>
      </Modal>
    );
  }
  if (portfolio && shared) {
    const below = descendantsOf(shared.portfolios, shared.documents, portfolio.id);
    const files = below.documents.filter((item) => item.kind === "file").length;
    return (
      <Modal title={t("Propiedades de {0}", { 0: portfolio.name })} onClose={onClose}>
        <dl data-ui="properties">
          <Fact label={t("Nombre")} value={portfolio.name} />
          <Fact label={t("Tipo")} value={t("Carpeta")} />
          <Fact label={t("Ubicación")} value={place(portfolio.parentId)} />
          <Fact
            label={t("Contiene")}
            value={t("{0} carpetas, {1} notas, {2} archivos", {
              0: below.portfolios.length,
              1: below.documents.length - files,
              2: files,
            })}
          />
          <Fact label={t("Tamaño")} value={size} />
        </dl>
      </Modal>
    );
  }
  return (
    <Modal title={t("Propiedades")} onClose={onClose}>
      <p className="text-sm text-muted">{t("Este documento ya no está.")}</p>
    </Modal>
  );
}

const sizeOf = (bytes: number) =>
  `${formatBytes(bytes, intl())} (${bytes.toLocaleString(intl())} bytes)`;

/** What a document is: its full name with the extension, type, place, size and dates. */
function DocumentFacts({ document: item }: { document: Document }) {
  const icon = iconKind(item);
  const fullName = item.kind === "file" && item.file ? item.file.name : `${item.title}.md`;
  const extension = extensionOfName(fullName);
  const bytes =
    item.kind === "file" ? item.file?.size : new TextEncoder().encode(item.content).length;
  return (
    <dl data-ui="properties">
      <Fact label={t("Nombre")} value={fullName} />
      <Fact
        label={t("Tipo")}
        value={`${typeLabel(icon, item.file?.name)}${extension ? ` (.${extension})` : ""}`}
      />
      {item.file?.mime ? <Fact label={t("Formato")} value={item.file.mime} /> : null}
      <Fact label={t("Ubicación")} value={locationOf(item.portfolioId)} />
      <Fact label={t("Tamaño")} value={bytes !== undefined ? sizeOf(bytes) : ""} />
      <Fact label={t("Creado")} value={formatWhen(item.createdAt)} />
      <Fact label={t("Modificado")} value={formatWhen(item.updatedAt)} />
    </dl>
  );
}

/** The details pane of a document picked in a folder, without opening it. */
export function DocumentDetails({
  id,
  onOpen,
  onCollapse,
}: {
  id: string;
  onOpen: (id: string) => void;
  onCollapse?: () => void;
}) {
  const document = useVault((state) => state.documents.find((item) => item.id === id));
  const graphOn = useGraphAvailable();
  const can = usePermissions();
  if (!document) return null;
  const kind = iconKind(document);
  const Icon = ICONS[kind];
  return (
    <aside
      data-ui="context"
      data-details="document"
      className="flex h-full min-h-0 w-full flex-col overflow-y-auto border-l border-line px-3 py-1"
    >
      <HideButton onCollapse={onCollapse} />
      <div className="flex items-center gap-3 py-2">
        <Icon
          aria-hidden
          strokeWidth={1.4}
          className={`size-10 shrink-0 ${TINT[kind] ?? "text-muted"}`}
        />
        <h2 className="min-w-0 truncate font-serif text-lg" data-ui="details-title">
          {document.title}
        </h2>
      </div>
      <DocumentFacts document={document} />
      <button
        type="button"
        onClick={() => onOpen(document.id)}
        className="mt-3 inline-flex h-10 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
      >
        {t("Abrir")}
      </button>
      {can(PERMISSION.notesRead) ? (
        <DocumentTimeline
          key={"time-" + id}
          item={document}
          onOpen={onOpen}
          graph={graphOn && can(PERMISSION.graphView)}
          canCreate={can(PERMISSION.notesCreate)}
        />
      ) : null}
      {can(PERMISSION.notesRead) ? <Organize key={id} item={document} onOpen={onOpen} /> : null}
      {graphOn && can(PERMISSION.notesRead) ? (
        <div className="mt-3 border-t border-line py-3">
          <FileConnections
            key={id}
            id={id}
            onOpen={(docId, passage) => {
              useVault
                .getState()
                .setSearchPlace(passage ? { docId, query: passage.match, passage } : null);
              onOpen(docId);
            }}
          />
        </div>
      ) : null}
    </aside>
  );
}

function HideButton({ onCollapse }: { onCollapse?: () => void }) {
  if (!onCollapse) return null;
  return (
    <div className="flex justify-end pt-1">
      <button
        type="button"
        onClick={onCollapse}
        title={t("Ocultar detalles")}
        aria-label={t("Ocultar detalles")}
        className="grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <PanelRight className="size-4" />
      </button>
    </div>
  );
}
