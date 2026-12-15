/**
 * The desktop's floating windows (components/vault/DesktopWindows.tsx): what each one shows,
 * where it sits and how big it is, and their order from back to front. The surface is the area
 * the windows move in (the main area minus the taskbar); every size is in pixels.
 */

/** What a window shows. */
export type WindowView =
  | { kind: "folder"; folderId: string | null }
  | { kind: "shares"; workspaces: boolean }
  | { kind: "share"; shareId: string; portfolioId: string | null }
  | { kind: "document"; docId: string }
  | { kind: "shared-doc"; shareId: string; docId: string }
  | { kind: "trash" }
  | { kind: "admin" };

export type Frame = { x: number; y: number; width: number; height: number };

export type DesktopWindow = Frame & {
  id: string;
  view: WindowView;
  /** Folder windows keep the folders they came through, for their back button. */
  history: WindowView[];
  minimized: boolean;
  maximized: boolean;
};

export type Surface = { width: number; height: number };

export const MIN_WIDTH = 320;
export const MIN_HEIGHT = 220;
/** How much of a window must stay on the surface, so its title bar can be grabbed again. */
export const KEEP_VISIBLE = 96;
export const TITLE_HEIGHT = 40;
/** Each new window opens this much lower and to the right of the last one. */
export const CASCADE = 32;
export const MAX_WINDOWS = 20;

/** Documents (and shared documents) get one window each; a second open brings it forward. */
export function sameTarget(a: WindowView, b: WindowView): boolean {
  if (a.kind === "document" && b.kind === "document") return a.docId === b.docId;
  if (a.kind === "shared-doc" && b.kind === "shared-doc")
    return a.shareId === b.shareId && a.docId === b.docId;
  if (a.kind === "trash" && b.kind === "trash") return true;
  if (a.kind === "admin" && b.kind === "admin") return true;
  return false;
}

/** Where a new window opens: cascading from the top left, sized to the surface. */
export function nextFrame(count: number, surface: Surface, view: WindowView): Frame {
  const wide = view.kind === "document" || view.kind === "shared-doc";
  const width = Math.max(
    Math.min(MIN_WIDTH, surface.width),
    Math.round(surface.width * (wide ? 0.72 : 0.6)),
  );
  const height = Math.max(
    Math.min(MIN_HEIGHT, surface.height),
    Math.round(surface.height * (wide ? 0.85 : 0.7)),
  );
  const room = {
    x: Math.max(0, surface.width - width),
    y: Math.max(0, surface.height - height),
  };
  const step = count * CASCADE;
  return {
    x: room.x ? 24 + (step % Math.max(1, room.x - 24)) : 0,
    y: room.y ? 16 + (step % Math.max(1, room.y - 16)) : 0,
    width,
    height,
  };
}

/** Keep a moved window grabbable: its title bar stays on the surface. */
export function clampPosition(frame: Frame, surface: Surface): Frame {
  const keep = Math.min(KEEP_VISIBLE, frame.width);
  return {
    ...frame,
    x: Math.min(Math.max(frame.x, keep - frame.width), surface.width - keep),
    y: Math.min(Math.max(frame.y, 0), Math.max(0, surface.height - TITLE_HEIGHT)),
  };
}

/** A resized window: not smaller than the minimum, not past the surface's right and bottom. */
export function clampSize(frame: Frame, surface: Surface): Frame {
  const maxWidth = Math.max(MIN_WIDTH, surface.width - Math.max(0, frame.x));
  const maxHeight = Math.max(MIN_HEIGHT, surface.height - frame.y);
  return {
    ...frame,
    width: Math.round(Math.min(Math.max(frame.width, MIN_WIDTH), maxWidth)),
    height: Math.round(Math.min(Math.max(frame.height, MIN_HEIGHT), maxHeight)),
  };
}

/** Bring `id` to the front: the last of the order is drawn on top. */
export function toFront(order: readonly string[], id: string): string[] {
  return [...order.filter((item) => item !== id), id];
}

/** The window that should have the focus: the frontmost one not minimized. */
export function frontmost(windows: readonly DesktopWindow[], order: readonly string[]) {
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const window = windows.find((item) => item.id === order[index]);
    if (window && !window.minimized) return window.id;
  }
  return null;
}

/**
 * What a click on a window's taskbar button does: the window in front is minimized; a
 * minimized or hidden one comes back to the front.
 */
export function taskbarAction(
  window: DesktopWindow,
  focused: string | null,
): "minimize" | "restore" {
  return window.id === focused && !window.minimized ? "minimize" : "restore";
}

/** Ids kept from storage: the vault's own ids, never markup or paths. */
const id = /^[\w.:-]{1,200}$/;

function parseView(raw: unknown): WindowView | null {
  if (!raw || typeof raw !== "object") return null;
  const view = raw as Record<string, unknown>;
  const ok = (value: unknown): value is string => typeof value === "string" && id.test(value);
  const optional = (value: unknown) => value === null || ok(value);
  switch (view.kind) {
    case "folder":
      return optional(view.folderId)
        ? { kind: "folder", folderId: (view.folderId as string | null) ?? null }
        : null;
    case "shares":
      return { kind: "shares", workspaces: view.workspaces === true };
    case "share":
      return ok(view.shareId) && optional(view.portfolioId)
        ? {
            kind: "share",
            shareId: view.shareId,
            portfolioId: (view.portfolioId as string | null) ?? null,
          }
        : null;
    case "document":
      return ok(view.docId) ? { kind: "document", docId: view.docId } : null;
    case "shared-doc":
      return ok(view.shareId) && ok(view.docId)
        ? { kind: "shared-doc", shareId: view.shareId, docId: view.docId }
        : null;
    case "trash":
      return { kind: "trash" };
    case "admin":
      return { kind: "admin" };
    default:
      return null;
  }
}

const number = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;

/** Windows read back from the browser's storage: only well-formed ones, at most MAX_WINDOWS. */
export function parseWindows(raw: unknown): { windows: DesktopWindow[]; order: string[] } {
  const empty = { windows: [], order: [] };
  if (!raw || typeof raw !== "object") return empty;
  const data = raw as { windows?: unknown; order?: unknown };
  if (!Array.isArray(data.windows)) return empty;
  const windows: DesktopWindow[] = [];
  for (const item of data.windows.slice(0, MAX_WINDOWS)) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const view = parseView(entry.view);
    if (!view || typeof entry.id !== "string" || !id.test(entry.id)) continue;
    if (windows.some((window) => window.id === entry.id)) continue;
    const history = Array.isArray(entry.history)
      ? entry.history
          .slice(-20)
          .map(parseView)
          .filter((step): step is WindowView => step !== null)
      : [];
    windows.push({
      id: entry.id,
      view,
      history,
      x: number(entry.x, 24),
      y: number(entry.y, 16),
      width: Math.max(MIN_WIDTH, number(entry.width, 640)),
      height: Math.max(MIN_HEIGHT, number(entry.height, 480)),
      minimized: entry.minimized === true,
      maximized: entry.maximized === true,
    });
  }
  const known = new Set(windows.map((window) => window.id));
  const listed = Array.isArray(data.order)
    ? data.order.filter((item): item is string => typeof item === "string" && known.has(item))
    : [];
  const order = [...new Set(listed)];
  for (const window of windows) if (!order.includes(window.id)) order.unshift(window.id);
  return { windows, order };
}
