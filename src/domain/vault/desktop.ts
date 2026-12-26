import type { FolderColor } from "./folder-colors.ts";
import { extensionOf } from "../file-extensions.ts";
import { isAppName } from "./app.ts";
import { isDrawingName } from "./drawing.ts";
import { isLatexName } from "./latex.ts";
import { isTableName } from "./table.ts";

/**
 * The desktop view: the vault drawn as icons on a desktop, folders opened in place. Pure rules
 * here (what icon a document gets, the order of a folder, moving through the grid, the marquee);
 * the screen is components/vault/Desktop.tsx.
 */

export type IconKind =
  | "folder"
  | "note"
  | "table"
  | "app"
  | "drawing"
  | "latex"
  | "pdf"
  | "word"
  | "excel"
  | "powerpoint"
  | "image"
  | "media"
  | "mail"
  | "archive"
  | "file";

const BY_EXTENSION: Record<string, IconKind> = {
  pdf: "pdf",
  doc: "word",
  docx: "word",
  odt: "word",
  rtf: "word",
  xls: "excel",
  xlsx: "excel",
  ods: "excel",
  csv: "excel",
  ppt: "powerpoint",
  pptx: "powerpoint",
  odp: "powerpoint",
  eml: "mail",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  tar: "archive",
  gz: "archive",
};

const IMAGES = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "svg", "heic"]);
const MEDIA = new Set(["mp3", "wav", "flac", "ogg", "m4a", "mp4", "mkv", "avi", "mov", "webm"]);

/** The icon a document gets: notes, Grafito's own files, then by the file's extension. */
export function iconKind(document: {
  kind: "markdown" | "file";
  file?: { name: string } | null;
}): IconKind {
  if (document.kind === "markdown") return "note";
  const name = document.file?.name ?? "";
  if (isTableName(name)) return "table";
  if (isAppName(name)) return "app";
  if (isDrawingName(name)) return "drawing";
  if (isLatexName(name)) return "latex";
  const extension = extensionOf(name);
  if (IMAGES.has(extension)) return "image";
  if (MEDIA.has(extension)) return "media";
  return BY_EXTENSION[extension] ?? "file";
}

/** What the details and the list show of an icon, where known. */
export type EntryFacts = {
  /** Milliseconds; shared documents only carry when they changed. */
  createdAt?: number;
  updatedAt?: number;
  /** Bytes of an uploaded file. */
  size?: number;
  /** The file's own name, with its extension (titles leave it out). */
  fileName?: string;
};

/** One icon of a folder: its selection key (`port:` or `doc:`), as the directory uses them. */
export type DesktopEntry = EntryFacts &
  (
    | { key: `port:${string}`; kind: "folder"; id: string; name: string; color?: FolderColor }
    | { key: `doc:${string}`; kind: IconKind; id: string; name: string }
  );

export type EntryDocument = {
  id: string;
  title: string;
  portfolioId: string | null;
  kind: "markdown" | "file";
  file?: { name: string; size?: number } | null;
  /** A note's text; its size is what it weighs in UTF-8. Lazy shared notes carry none. */
  content?: string;
  lazy?: boolean;
  createdAt?: number;
  updatedAt?: number | string;
};

function millis(value: number | string | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** What a folder holds as icons: folders first, then documents, each by name. */
export function folderEntries(
  portfolios: readonly { id: string; name: string; parentId: string | null; color?: FolderColor }[],
  documents: readonly EntryDocument[],
  parentId: string | null,
  locale = "es",
): DesktopEntry[] {
  const folders = portfolios
    .filter((portfolio) => portfolio.parentId === parentId)
    .map((portfolio): DesktopEntry => ({
      key: `port:${portfolio.id}`,
      kind: "folder",
      id: portfolio.id,
      name: portfolio.name,
      ...(portfolio.color ? { color: portfolio.color } : {}),
    }));
  const files = documents
    .filter((document) => document.portfolioId === parentId)
    .map((document): DesktopEntry => {
      const entry: DesktopEntry = {
        key: `doc:${document.id}`,
        kind: iconKind(document),
        id: document.id,
        name: document.title,
      };
      const createdAt = millis(document.createdAt);
      const updatedAt = millis(document.updatedAt);
      if (createdAt !== undefined) entry.createdAt = createdAt;
      if (updatedAt !== undefined) entry.updatedAt = updatedAt;
      if (document.kind === "markdown" && typeof document.content === "string" && !document.lazy)
        entry.size = new TextEncoder().encode(document.content).length;
      if (document.file) {
        entry.fileName = document.file.name;
        if (typeof document.file.size === "number") entry.size = document.file.size;
      }
      return entry;
    });
  return sortEntries([...folders, ...files], DEFAULT_SORT, locale);
}

export const SORT_KEYS = ["name", "updated", "created", "type", "size"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type Sort = { by: SortKey; desc: boolean };
export const DEFAULT_SORT: Sort = { by: "name", desc: false };

/** A file's extension in lower case, from its own name; "" when it has none. */
export function extensionOfName(name: string | undefined): string {
  const match = /\.([^./\\]{1,16})$/.exec(name ?? "");
  return match ? match[1]!.toLowerCase() : "";
}

/** What sorting by type compares: the kind of icon, then the extension. */
function typeOf(entry: DesktopEntry): string {
  return `${entry.kind}:${extensionOfName(entry.fileName)}`;
}

/**
 * Icons in the order a file explorer gives them: folders always first, both groups by the
 * chosen key (name breaks ties), the direction flipping only that key. A missing date or size
 * goes last whatever the direction.
 */
export function sortEntries(
  entries: readonly DesktopEntry[],
  sort: Sort,
  locale = "es",
): DesktopEntry[] {
  const byName = (a: DesktopEntry, b: DesktopEntry) =>
    a.name.localeCompare(b.name, locale, { sensitivity: "base", numeric: true }) ||
    a.id.localeCompare(b.id);
  const sign = sort.desc ? -1 : 1;
  const numeric = (pick: (entry: DesktopEntry) => number | undefined) => {
    return (a: DesktopEntry, b: DesktopEntry) => {
      const x = pick(a);
      const y = pick(b);
      if (x === undefined && y === undefined) return byName(a, b);
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      return (x - y) * sign || byName(a, b);
    };
  };
  const compare =
    sort.by === "updated"
      ? numeric((entry) => entry.updatedAt)
      : sort.by === "created"
        ? numeric((entry) => entry.createdAt)
        : sort.by === "size"
          ? numeric((entry) => entry.size)
          : sort.by === "type"
            ? (a: DesktopEntry, b: DesktopEntry) =>
                typeOf(a).localeCompare(typeOf(b)) * sign || byName(a, b)
            : (a: DesktopEntry, b: DesktopEntry) => byName(a, b) * sign;
  const folders = entries.filter((entry) => entry.kind === "folder").sort(compare);
  const files = entries.filter((entry) => entry.kind !== "folder").sort(compare);
  return [...folders, ...files];
}

/** A sort as stored ("updated:desc"); anything unknown gives the default. */
export function parseSort(raw: string | null | undefined): Sort {
  const [by, direction] = (raw ?? "").split(":");
  if (!SORT_KEYS.includes(by as SortKey)) return DEFAULT_SORT;
  return { by: by as SortKey, desc: direction === "desc" };
}

export const sortValue = (sort: Sort) => `${sort.by}:${sort.desc ? "desc" : "asc"}`;

/** Bytes as people read them: 0 B, 12 KB, 3,4 MB. */
export function formatBytes(bytes: number, locale = "es"): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** Everything below a folder (it excluded): its folders and documents at any depth. */
export function descendantsOf<
  P extends { id: string; parentId: string | null },
  D extends { portfolioId: string | null },
>(
  portfolios: readonly P[],
  documents: readonly D[],
  folderId: string | null,
): { portfolios: P[]; documents: D[] } {
  const inside = new Set<string | null>([folderId]);
  const found: P[] = [];
  // Parents before children is not guaranteed: repeat until nothing new joins.
  for (let grew = true; grew;) {
    grew = false;
    for (const portfolio of portfolios) {
      if (inside.has(portfolio.id) || !inside.has(portfolio.parentId)) continue;
      inside.add(portfolio.id);
      found.push(portfolio);
      grew = true;
    }
  }
  return {
    portfolios: found,
    documents: documents.filter((document) => inside.has(document.portfolioId)),
  };
}

/** The folders from the top down to `id` (included), for the path above the icons. */
export function trailTo(
  portfolios: readonly { id: string; name: string; parentId: string | null }[],
  id: string | null,
): { id: string; name: string }[] {
  const byId = new Map(portfolios.map((portfolio) => [portfolio.id, portfolio]));
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  let current = id ? byId.get(id) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    out.unshift({ id: current.id, name: current.name });
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return out;
}

/** The keys from the anchor to `key`, both included, in the order shown (Shift+click). */
export function rangeOf(order: readonly string[], anchor: string | null, key: string): string[] {
  const to = order.indexOf(key);
  if (to < 0) return [];
  const from = anchor ? order.indexOf(anchor) : -1;
  if (from < 0) return [key];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export type Box = { left: number; top: number; right: number; bottom: number };

/** The box between two pointer positions, whichever way it was dragged. */
export function boxOf(from: { x: number; y: number }, to: { x: number; y: number }): Box {
  return {
    left: Math.min(from.x, to.x),
    top: Math.min(from.y, to.y),
    right: Math.max(from.x, to.x),
    bottom: Math.max(from.y, to.y),
  };
}

/** The icons a marquee touches. */
export function inBox(icons: readonly { key: string; box: Box }[], box: Box): string[] {
  return icons
    .filter(
      (icon) =>
        icon.box.left < box.right &&
        icon.box.right > box.left &&
        icon.box.top < box.bottom &&
        icon.box.bottom > box.top,
    )
    .map((icon) => icon.key);
}
