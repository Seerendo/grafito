import { extensionOf } from "../file-extensions.ts";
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
  if (isDrawingName(name)) return "drawing";
  if (isLatexName(name)) return "latex";
  const extension = extensionOf(name);
  if (IMAGES.has(extension)) return "image";
  if (MEDIA.has(extension)) return "media";
  return BY_EXTENSION[extension] ?? "file";
}

/** One icon of a folder: its selection key (`port:` or `doc:`), as the directory uses them. */
export type DesktopEntry =
  | { key: `port:${string}`; kind: "folder"; id: string; name: string }
  | { key: `doc:${string}`; kind: IconKind; id: string; name: string };

/** What a folder holds as icons: folders first, then documents, each by name. */
export function folderEntries(
  portfolios: readonly { id: string; name: string; parentId: string | null }[],
  documents: readonly {
    id: string;
    title: string;
    portfolioId: string | null;
    kind: "markdown" | "file";
    file?: { name: string } | null;
  }[],
  parentId: string | null,
  locale = "es",
): DesktopEntry[] {
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, locale, { sensitivity: "base", numeric: true });
  const folders = portfolios
    .filter((portfolio) => portfolio.parentId === parentId)
    .map((portfolio): DesktopEntry => ({
      key: `port:${portfolio.id}`,
      kind: "folder",
      id: portfolio.id,
      name: portfolio.name,
    }))
    .sort(byName);
  const files = documents
    .filter((document) => document.portfolioId === parentId)
    .map((document): DesktopEntry => ({
      key: `doc:${document.id}`,
      kind: iconKind(document),
      id: document.id,
      name: document.title,
    }))
    .sort(byName);
  return [...folders, ...files];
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

export type GridKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

/**
 * The icon the arrow keys move to in a grid filled row by row. Left and right run through the
 * whole list; up and down keep the column and stop at the edges. -1 (nothing chosen yet) starts
 * at the first icon.
 */
export function gridStep(index: number, count: number, columns: number, key: GridKey): number {
  if (count <= 0) return -1;
  if (index < 0 || index >= count) return key === "End" ? count - 1 : 0;
  const width = Math.max(1, columns);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowRight":
      return Math.min(count - 1, index + 1);
    case "ArrowUp":
      return index - width >= 0 ? index - width : index;
    case "ArrowDown":
      return index + width < count ? index + width : index;
    case "Home":
      return 0;
    case "End":
      return count - 1;
  }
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
