import {
  Briefcase,
  CalendarDays,
  FileText,
  Folder,
  FolderKanban,
  Mail,
  MessagesSquare,
  Network,
  Shield,
  Trash2,
  UserRound,
  Video,
  Users,
  type LucideIcon,
} from "lucide-react";
import { leaveCall } from "@/app/calls/live";
import { t } from "@/app/i18n";
import { frontGraph, useDesktopWindows } from "@/app/desktop-windows";
import { holdsWindow } from "@/app/window-context";
import { MODULE_SCREENS } from "@/app/module-windows";
import { useShareTrees } from "@/app/share-trees";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { iconKind } from "@/domain/vault/desktop";
import type { DesktopWindow, WindowView } from "@/domain/vault/windows";
import { ICONS, TINT } from "./desktop-icons";
import { folderLook } from "./folder-look";

/** Close a window, letting go of the document it was editing or showing. */
export function closeWindow(window: DesktopWindow, sure = false) {
  if (!sure && holdsWindow(window.id, () => closeWindow(window, true))) {
    // What it asks is in it.
    useDesktopWindows.getState().focus(window.id);
    return;
  }
  const view = window.view;
  if (view.kind === "document" && useVault.getState().activeId === view.docId) {
    useVault.getState().closeActive();
  }
  if (view.kind === "shared-doc") {
    const shared = useSharedView.getState();
    if (shared.docId === view.docId && shared.tree?.share.id === view.shareId) shared.closeShared();
  }
  if (view.kind === "calls") leaveCall();
  useDesktopWindows.getState().close(window.id);
}

/** Close the graph's window when it is in front, or open it (Ctrl G, the search's command). */
export function toggleGraphWindow(): void {
  const front = frontGraph();
  if (front) useDesktopWindows.getState().close(front.id);
  else useVault.getState().setGraph(true);
}

/** A window's title and icon, from what it shows. */
export function useWindowLabel(view: WindowView): {
  title: string;
  icon: LucideIcon;
  tint: string;
} {
  const document = useVault((state) =>
    view.kind === "document"
      ? (state.documents.find((item) => item.id === view.docId) ?? null)
      : null,
  );
  const folder = useVault((state) =>
    view.kind === "folder" && view.folderId
      ? (state.portfolios.find((item) => item.id === view.folderId) ?? null)
      : null,
  );
  const tree = useShareTrees((state) =>
    view.kind === "share" || view.kind === "shared-doc" || (view.kind === "graph" && view.shareId)
      ? state.trees[view.shareId as string]
      : undefined,
  );
  const shared = tree && tree !== "missing" ? tree : null;
  switch (view.kind) {
    case "folder":
      return {
        title: folder?.name ?? t("Carpeta Personal"),
        icon: Folder,
        tint: folderLook(folder?.color).tint,
      };
    case "shares":
      return view.workspaces
        ? { title: t("Espacios de trabajo"), icon: Briefcase, tint: TINT.folder ?? "" }
        : { title: t("Compartidos conmigo"), icon: Users, tint: TINT.folder ?? "" };
    case "share": {
      const inside = view.portfolioId
        ? shared?.portfolios.find((item) => item.id === view.portfolioId)
        : undefined;
      return {
        title: inside?.name ?? shared?.share.title ?? t("Cargando…"),
        icon: Folder,
        tint: folderLook(inside?.color).tint,
      };
    }
    case "document": {
      const kind = document ? iconKind(document) : "note";
      return {
        title: document?.title || t("Sin título"),
        icon: ICONS[kind],
        tint: TINT[kind] ?? "text-muted",
      };
    }
    case "shared-doc": {
      const item = shared?.documents.find((entry) => entry.id === view.docId);
      return { title: item?.title ?? t("Cargando…"), icon: FileText, tint: "text-muted" };
    }
    case "trash":
      return { title: t("Papelera"), icon: Trash2, tint: "text-muted" };
    case "admin":
      return { title: t("Administración"), icon: Shield, tint: "text-muted" };
    case "mail":
      return { title: t("Correo electrónico"), icon: Mail, tint: "text-muted" };
    case "calendar":
      return { title: t("Calendario"), icon: CalendarDays, tint: "text-muted" };
    case "chat":
      return { title: t("Chat"), icon: MessagesSquare, tint: "text-muted" };
    case "calls":
      return { title: t("Videollamadas"), icon: Video, tint: "text-muted" };
    case "projects":
      return { title: t("Proyectos"), icon: FolderKanban, tint: "text-muted" };
    case "module": {
      const { name, icon } = MODULE_SCREENS[view.id];
      return { title: t(name), icon, tint: "text-muted" };
    }
    case "account":
      return { title: t("Cuenta"), icon: UserRound, tint: "text-muted" };
    case "graph":
      return {
        title: shared ? t("Grafo de «{0}»", { 0: shared.share.title }) : t("Grafo"),
        icon: Network,
        tint: "text-muted",
      };
  }
}
