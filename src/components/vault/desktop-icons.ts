import {
  Archive,
  Briefcase,
  CalendarDays,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  Film,
  Folder,
  FolderKanban,
  House,
  LayoutDashboard,
  Mail,
  MessagesSquare,
  PenTool,
  Presentation,
  Shield,
  Sheet,
  Sigma,
  Trash2,
  Users,
  Video,
  type LucideIcon,
} from "lucide-react";
import { useMemo } from "react";
import { intl, t } from "@/app/i18n";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopLayout } from "@/app/desktop-layout";
import { useAccountProfile } from "@/app/account-profile";
import { useCallsAvailable } from "@/app/calls/available";
import { useProjectsAvailable } from "@/app/projects/available";
import { useModuleWindows } from "@/app/module-windows";
import { useMailAvailable } from "@/app/mail/available";
import { usePermissions } from "@/app/permissions";
import { PERMISSION } from "@/domain/permissions";
import { useVault } from "@/app/vault/store";
import {
  extensionOfName,
  folderEntries,
  sortEntries,
  type EntryFacts,
  type IconKind,
} from "@/domain/vault/desktop";
import type { FolderColor } from "@/domain/vault/folder-colors";
import type { Layout } from "@/domain/vault/desktop-layout";

/**
 * What the desktop's components share (Desktop.tsx, DesktopWindows.tsx): the icon and colour
 * of each kind of item, the start icons, saved layouts and the shares inbox.
 */

export const ICONS: Record<IconKind, LucideIcon> = {
  folder: Folder,
  note: FileText,
  table: Sheet,
  app: LayoutDashboard,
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
export const TINT: Partial<Record<IconKind, string>> = {
  folder: "text-accent",
  pdf: "text-red-400",
  word: "text-sky-400",
  excel: "text-emerald-400",
  table: "text-emerald-400",
  app: "text-amber-400",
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
  /** Of a folder. */
  color?: FolderColor;
  /** Folders take drops: documents and folders moved, or files from the computer. */
  drop?: boolean;
  /** Dates, size and file name, for the list and the details. */
  facts?: EntryFacts;
};

/** The saved layout of the desktop `place`, and how to keep a new one. */
export function usePlaceLayout(place: string) {
  const layout = useDesktopLayout((state) => state.layouts[place] ?? null);
  return {
    layout,
    onArrange: (next: Layout) => useDesktopLayout.getState().setLayout(place, next),
  };
}

const VAULT_PLACES = (): DesktopIcon[] => [
  { key: "place:personal", name: t("Carpeta Personal"), kind: "folder", icon: House },
  { key: "place:shared", name: t("Compartidos conmigo"), kind: "folder", icon: Users },
  { key: "place:spaces", name: t("Espacios de trabajo"), kind: "folder", icon: Briefcase },
];

/** The places of the vault as the start desktop shows them. */
export function useStartIcons(): DesktopIcon[] {
  const mail = useMailAvailable();
  const calls = useCallsAvailable();
  const projects = useProjectsAvailable();
  const modules = useModuleWindows();
  const profile = useAccountProfile();
  const admin = profile.isAdmin || Boolean(profile.canAdmin);
  const can = usePermissions();
  // Without reading the vault there is still the mail and the administration.
  const reads = can(PERMISSION.notesRead);
  return [
    ...(reads ? VAULT_PLACES() : []),
    ...(mail
      ? [{ key: "place:mail", name: t("Correo electrónico"), kind: "mail" as const, icon: Mail }]
      : []),
    ...(can(PERMISSION.calendarUse)
      ? [
          {
            key: "place:calendar",
            name: t("Calendario"),
            kind: "file" as const,
            icon: CalendarDays,
          },
        ]
      : []),
    ...(can(PERMISSION.chatUse)
      ? [{ key: "place:chat", name: t("Chat"), kind: "file" as const, icon: MessagesSquare }]
      : []),
    ...(calls
      ? [{ key: "place:calls", name: t("Videollamadas"), kind: "file" as const, icon: Video }]
      : []),
    ...(projects
      ? [
          {
            key: "place:projects",
            name: t("Proyectos"),
            kind: "file" as const,
            icon: FolderKanban,
          },
        ]
      : []),
    ...modules.map(({ id, name, icon }) => ({
      key: `place:${id}`,
      name: t(name),
      kind: "file" as const,
      icon,
    })),
    ...(reads
      ? [{ key: "place:trash", name: t("Papelera"), kind: "file" as const, icon: Trash2 }]
      : []),
    ...(admin
      ? [{ key: "place:admin", name: t("Administración"), kind: "file" as const, icon: Shield }]
      : []),
  ];
}

/** A kind of item as a file explorer names it. */
export function typeLabel(kind: IconKind, fileName?: string): string {
  const extension = extensionOfName(fileName).toUpperCase();
  switch (kind) {
    case "folder":
      return t("Carpeta");
    case "note":
      return t("Nota");
    case "table":
      return t("Tabla");
    case "app":
      return t("Aplicación");
    case "drawing":
      return t("Dibujo");
    case "latex":
      return t("Documento LaTeX");
    case "pdf":
      return t("Documento PDF");
    case "word":
      return t("Documento de Word");
    case "excel":
      return t("Hoja de cálculo");
    case "powerpoint":
      return t("Presentación");
    case "image":
      return extension ? t("Imagen {0}", { 0: extension }) : t("Imagen");
    case "media":
      return t("Audio o video");
    case "mail":
      return t("Correo");
    case "archive":
      return t("Archivo comprimido");
    default:
      return extension ? t("Archivo {0}", { 0: extension }) : t("Archivo");
  }
}

export function formatWhen(at: number | undefined): string {
  if (at === undefined) return "";
  return new Date(at).toLocaleString(intl(), { dateStyle: "short", timeStyle: "short" });
}

/** The entries of a personal folder in the chosen order, with what the list shows of them. */
export function usePersonalEntries(folderId: string | null) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const sort = useDesktopView((state) => state.sort);
  return useMemo(
    () => sortEntries(folderEntries(portfolios, documents, folderId, intl()), sort, intl()),
    [portfolios, documents, folderId, sort],
  );
}

/** The background's own items in a folder's menu. */
export function backgroundItems(place: string, arranged: boolean, refresh: () => void) {
  return [
    { label: t("Actualizar"), onClick: refresh },
    ...(arranged
      ? [
          {
            label: t("Ordenar iconos"),
            onClick: () => useDesktopLayout.getState().setLayout(place, null),
          },
        ]
      : []),
  ];
}
