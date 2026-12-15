import {
  Archive,
  Briefcase,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  Film,
  Folder,
  House,
  Mail,
  PenTool,
  Presentation,
  Shield,
  Sheet,
  Sigma,
  Trash2,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { intl, t } from "@/app/i18n";
import { useDesktopView } from "@/app/desktop-view";
import { useDesktopLayout } from "@/app/desktop-layout";
import { useAccountProfile } from "@/app/account-profile";
import { useMailAvailable } from "@/app/mail/available";
import { useVault } from "@/app/vault/store";
import {
  extensionOfName,
  folderEntries,
  sortEntries,
  type EntryFacts,
  type IconKind,
} from "@/domain/vault/desktop";
import type { Layout } from "@/domain/vault/desktop-layout";
import { sharedWithMe } from "@/server/share.functions";

/**
 * What the desktop's components share (Desktop.tsx, DesktopWindows.tsx): the icon and colour
 * of each kind of item, the start icons, saved layouts and the shares inbox.
 */

export const ICONS: Record<IconKind, LucideIcon> = {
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
export const TINT: Partial<Record<IconKind, string>> = {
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

/** The places of the vault as the start desktop shows them. */
export function useStartIcons(): DesktopIcon[] {
  const mail = useMailAvailable();
  const profile = useAccountProfile();
  const admin = profile.isAdmin || Boolean(profile.canAdmin);
  const inbox = useInbox();
  const hasSpaces = Boolean(inbox?.some((item) => item.workspace));
  return [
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
    { key: "place:trash", name: t("Papelera"), kind: "file", icon: Trash2 },
    ...(admin
      ? [{ key: "place:admin", name: t("Administración"), kind: "file" as const, icon: Shield }]
      : []),
  ];
}

/** A personal folder (or the Carpeta Personal) as icons, with the directory's menus. */
type Inbox = Awaited<ReturnType<typeof sharedWithMe>>;
let lastInbox: { owner: string | null; items: Inbox } | null = null;

/** What others shared with this person, kept between desktops and asked again on each visit. */
export function useInbox(): Inbox | null {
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
