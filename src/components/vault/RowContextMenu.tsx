import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { downloadPortfolio, exportNote } from "@/app/export";
import { downloadFile } from "@/app/files";
import { t } from "@/app/i18n";
import { useCanLink } from "@/app/manual-links";
import { usePermissions } from "@/app/permissions";
import { usePluginEnabled } from "@/app/plugins";
import { copyKeys, pasteInto, useVaultClipboard } from "@/app/vault/clipboard";
import { useHasWorkspace } from "@/app/inbox";
import { useVault } from "@/app/vault/store";
import { PERMISSION, deletePermission, exportPermission } from "@/domain/permissions";
import type { Document } from "@/domain/vault/types";
import { useOfficeEnabled } from "@/app/office";
import { MenuItems, type MenuItem } from "@/components/ui/MenuItems";
import { folderColorItem } from "./folder-look";
import {
  createDrawing,
  createLatex,
  createOffice,
  createApp,
  createTable,
  NEW_OFFICE_ITEMS,
} from "./ingest-files";

export type RowMenuTarget = (
  { kind: "root" } | { kind: "portfolio"; id: string } | { kind: "document"; id: string }
) & {
  /** Right-clicking a selected row applies to the whole Ctrl/Shift selection. */
  many?: string[];
  /** A right click on the background of a folder or the desktop: what it can do itself. */
  background?: MenuItem[];
};

export type RowMenu = RowMenuTarget & { x: number; y: number };

/** Margin between context menu and viewport edge. */
const EDGE = 8;

function downloadDocument(document: Document) {
  if (document.kind === "file" && document.file) {
    void downloadFile(document);
    return;
  }
  void exportNote(document, "md");
}

export function RowContextMenu({
  menu,
  onClose,
  onOpenNote,
  onUpload,
  onSelect,
  onOpenWindow,
}: {
  menu: RowMenu;
  onClose: () => void;
  onOpenNote: (id: string) => void;
  onUpload: (portfolioId: string | null, folder: boolean) => void;
  onSelect?: (target: { kind: "document" | "portfolio"; id: string }) => void;
  /** On the desktop: open the portfolio in a window of its own. */
  onOpenWindow?: (portfolioId: string) => void;
}) {
  const documents = useVault((state) => state.documents);
  const can = usePermissions();
  const canLink = useCanLink();
  const gitOn = usePluginEnabled("git");
  const latexOn = usePluginEnabled("latex");
  const officeOn = useOfficeEnabled();
  const hasWorkspace = useHasWorkspace();
  const copied = useVaultClipboard((state) => state.keys.length > 0);
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: menu.x, top: menu.y, tallest: 0, ready: false });
  const document = menu.kind === "document" ? documents.find((item) => item.id === menu.id) : null;
  const portfolioId =
    menu.kind === "portfolio"
      ? menu.id
      : menu.kind === "document"
        ? (document?.portfolioId ?? null)
        : null;

  // Measure after rendering and flip placement to keep the menu within the viewport.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const width = window.innerWidth;
      // The desktop's taskbar stays in sight: the menu ends above it, and scrolls if it must.
      const bar = window.document.querySelector('[data-ui="taskbar"]');
      const height = bar ? bar.getBoundingClientRect().top : window.innerHeight;
      const tallest = height - 2 * EDGE;
      const tall = Math.min(element.scrollHeight + 2, tallest);
      let left = menu.x + box.width > width - EDGE ? menu.x - box.width : menu.x;
      let top = menu.y + tall > height - EDGE ? menu.y - tall : menu.y;
      left = Math.max(EDGE, Math.min(left, width - box.width - EDGE));
      top = Math.max(EDGE, Math.min(top, height - tall - EDGE));
      setPlace((now) =>
        now.ready && now.left === left && now.top === top && now.tallest === tallest
          ? now
          : { left, top, tallest, ready: true },
      );
    };
    measure();
    // Items may still arrive (permissions, the document): place it again when it grows.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [menu.x, menu.y]);

  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const vault = useVault.getState;
  const items: MenuItem[] = [];
  if (
    onOpenWindow &&
    !menu.background &&
    menu.kind === "portfolio" &&
    !(menu.many && menu.many.length > 1)
  ) {
    const id = menu.id;
    items.push({ label: t("Abrir en una ventana nueva"), onClick: act(() => onOpenWindow(id)) });
  }
  if (onSelect && !menu.background && (menu.kind === "document" || menu.kind === "portfolio")) {
    const target =
      menu.kind === "document"
        ? { kind: "document" as const, id: menu.id }
        : { kind: "portfolio" as const, id: menu.id };
    items.push({ label: t("Seleccionar"), onClick: act(() => onSelect(target)) });
  }
  // Everything that can be created, in one submenu.
  const fresh: MenuItem[] = [];
  /** Create it, then open it. */
  const create = (run: () => Promise<void>) =>
    act(() => void run().then(() => onOpenNote(useVault.getState().activeId ?? "")));
  if (can(PERMISSION.notesCreate)) {
    fresh.push({
      label: t("Nota"),
      onClick: act(() => onOpenNote(vault().createDocument(portfolioId))),
    });
  }
  if (can(PERMISSION.portfoliosManage)) {
    const parentId =
      menu.kind === "portfolio" ? menu.id : menu.kind === "document" ? portfolioId : null;
    fresh.push({
      label: t("Portafolio"),
      onClick: act(() => vault().setDialog({ type: "portfolio", parentId })),
    });
  }
  if (can(PERMISSION.filesUpload)) {
    if (can(PERMISSION.drawingsUse))
      fresh.push({ label: t("Dibujo"), onClick: create(() => createDrawing(portfolioId)) });
    if (latexOn && can(PERMISSION.latexUse))
      fresh.push({ label: t("Documento LaTeX"), onClick: create(() => createLatex(portfolioId)) });
    if (can(PERMISSION.tablesUse))
      fresh.push({ label: t("Tabla"), onClick: create(() => createTable(portfolioId)) });
    if (can(PERMISSION.appsUse))
      fresh.push({ label: t("Aplicación"), onClick: create(() => createApp(portfolioId)) });
    if (officeOn && can(PERMISSION.officeUse))
      for (const { kind, label } of NEW_OFFICE_ITEMS)
        fresh.push({ label: t(label), onClick: create(() => createOffice(kind, portfolioId)) });
  }
  if (fresh.length > 0) items.push({ label: t("Nuevo"), items: fresh });
  if (can(PERMISSION.filesUpload)) {
    items.push({ label: t("Subir archivo"), onClick: () => onUpload(portfolioId, false) });
    items.push({ label: t("Subir carpeta"), onClick: () => onUpload(portfolioId, true) });
  }
  const canCopy = can(PERMISSION.notesCreate) && can(PERMISSION.filesUpload);
  const canGive =
    can(PERMISSION.notesShare) &&
    can(deletePermission("markdown")) &&
    can(deletePermission("file"));
  const copy = (keys: string[]): MenuItem[] =>
    canCopy && (can(PERMISSION.portfoliosManage) || !keys.some((key) => key.startsWith("port:")))
      ? [{ label: t("Copiar"), onClick: act(() => copyKeys(keys)) }]
      : [];
  // Only with a workspace to move them to.
  const mayPlace =
    canCopy && can(deletePermission("markdown")) && can(deletePermission("file")) && hasWorkspace;
  const toWorkspace = (keys: string[]): MenuItem[] =>
    mayPlace && (can(PERMISSION.portfoliosManage) || !keys.some((key) => key.startsWith("port:")))
      ? [
          {
            label: t("Mover a un espacio de trabajo…"),
            onClick: act(() => vault().setDialog({ type: "to-workspace", keys })),
          },
        ]
      : [];
  const give = (keys: string[]): MenuItem[] =>
    canGive && (can(PERMISSION.portfoliosManage) || !keys.some((key) => key.startsWith("port:")))
      ? [
          {
            label: t("Transferir a otro usuario…"),
            onClick: act(() => vault().setDialog({ type: "transfer", keys })),
          },
        ]
      : [];
  /** The colour of folders: none when there is not one among them. */
  const color = (ids: string[]): MenuItem[] => {
    if (ids.length === 0 || !can(PERMISSION.portfoliosManage)) return [];
    const chosen = new Set(ids);
    const now = new Set(
      vault()
        .portfolios.filter((portfolio) => chosen.has(portfolio.id))
        .map((portfolio) => portfolio.color ?? ""),
    );
    return [
      folderColorItem(now.size === 1 ? [...now][0]! : null, (next) =>
        act(() => vault().colorPortfolios(ids, next))(),
      ),
    ];
  };
  if ((menu.kind === "document" || menu.kind === "portfolio") && !menu.background)
    items.push(...copy([`${menu.kind === "document" ? "doc" : "port"}:${menu.id}`]));
  // Into the folder, or beside the document.
  if (copied && canCopy)
    items.push({ label: t("Pegar"), onClick: act(() => void pasteInto(portfolioId)) });
  if (menu.kind === "document" && document) {
    const id = document.id;
    if (can(PERMISSION.notesShare)) {
      items.push({
        label: t("Compartir…"),
        onClick: act(() => vault().setDialog({ type: "share", kind: "document", id })),
      });
    }
    items.push(...toWorkspace([`doc:${id}`]), ...give([`doc:${id}`]));
    if (can(PERMISSION.notesEdit)) {
      items.push({
        label: t("Renombrar"),
        onClick: act(() => vault().setDialog({ type: "rename-document", id })),
      });
    }
    if (canLink) {
      items.push({
        label: t("Vincular"),
        onClick: act(() => vault().setDialog({ type: "link", sourceId: id })),
      });
    }
    if (document.kind === "markdown" && can(PERMISSION.notesCreate)) {
      items.push({
        label: t("Duplicar"),
        onClick: act(() => {
          vault().duplicate(id);
          onOpenNote(vault().activeId ?? "");
        }),
      });
    }
    if (can(exportPermission(document.kind))) {
      items.push({
        label: document.kind === "file" ? t("Descargar") : t("Exportar .md"),
        onClick: act(() => downloadDocument(document)),
      });
    }
    if (document.kind === "markdown" && can(PERMISSION.notesExport)) {
      items.push({
        label: t("Descargar PDF"),
        onClick: act(() => void exportNote(document, "pdf")),
      });
      items.push({
        label: t("Imprimir"),
        onClick: act(() => void exportNote(document, "print")),
      });
    }
    items.push({
      label: t("Propiedades"),
      onClick: act(() => vault().setDialog({ type: "properties", kind: "document", id })),
    });
    if (can(deletePermission(document.kind))) {
      items.push({
        label: t("Eliminar"),
        danger: true,
        onClick: act(() => vault().setDialog({ type: "delete-document", id })),
      });
    }
  }
  const canZip = can(PERMISSION.notesExport) || can(PERMISSION.filesDownload);
  const canGit = gitOn && can(PERMISSION.gitSync);
  if (menu.kind === "root" && canZip) {
    items.push({
      label: t("Descargar todo (.zip)"),
      onClick: act(() => void downloadPortfolio("all")),
    });
  }
  if (menu.kind === "root" && canGit) {
    items.push({
      label: t("Sincronizar todo con Git…"),
      onClick: act(() => vault().setDialog({ type: "git", portfolioId: "all" })),
    });
  }
  if (menu.kind === "portfolio") {
    const id = menu.id;
    if (canZip)
      items.push({ label: t("Descargar (.zip)"), onClick: act(() => void downloadPortfolio(id)) });
    if (canGit)
      items.push({
        label: t("Sincronizar con Git…"),
        onClick: act(() => vault().setDialog({ type: "git", portfolioId: id })),
      });
    items.push({
      label: t("Espacio y permisos…"),
      onClick: act(() => vault().setDialog({ type: "space", portfolioId: id })),
    });
    if (can(PERMISSION.notesShare)) {
      items.push({
        label: t("Compartir…"),
        onClick: act(() => vault().setDialog({ type: "share", kind: "portfolio", id })),
      });
    }
    items.push(...toWorkspace([`port:${id}`]), ...give([`port:${id}`]));
    if (can(PERMISSION.portfoliosManage)) {
      items.push({
        label: t("Renombrar"),
        onClick: act(() => vault().setDialog({ type: "rename-portfolio", id })),
      });
      items.push(...color([id]));
      items.push({
        label: t("Eliminar"),
        danger: true,
        onClick: act(() => vault().setDialog({ type: "delete-portfolio", id })),
      });
    }
    items.push({
      label: t("Propiedades"),
      onClick: act(() => vault().setDialog({ type: "properties", kind: "portfolio", id })),
    });
  }
  // For a multi-selection, expose actions applicable to all selected rows.
  if (menu.many && menu.many.length > 1) {
    const keys = menu.many;
    items.splice(
      0,
      items.length,
      ...copy(keys),
      ...toWorkspace(keys),
      ...give(keys),
      ...color(keys.filter((key) => key.startsWith("port:")).map((key) => key.slice(5))),
      {
        label: t("Eliminar {n} elementos", { n: keys.length }),
        danger: true,
        onClick: act(() => vault().setDialog({ type: "delete-many", keys })),
      },
    );
  }
  // The background's own actions: refresh, arrange.
  if (menu.background)
    items.splice(
      fresh.length > 0 ? 1 : 0,
      0,
      ...menu.background.map((item) => ({ ...item, onClick: act(item.onClick ?? (() => {})) })),
    );
  if (items.length === 0) return null;
  // Portal into body so backdrop-filter panels cannot clip fixed-position menus.
  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-ui="popover"
      className="fixed z-50 max-h-[calc(100dvh-1rem)] w-52 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-2xl"
      style={{
        left: place.left,
        top: place.top,
        maxHeight: place.ready ? place.tallest : undefined,
        visibility: place.ready ? "visible" : "hidden",
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <MenuItems items={items} />
    </div>,
    window.document.body,
  );
}
