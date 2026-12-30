/**
 * The desktop's floating windows (components/vault/DesktopWindows.tsx): what each one shows,
 * where it sits and how big it is, and their order from back to front. The surface is the area
 * the windows move in (the main area minus the taskbar); every size is in pixels.
 */

import { isModuleWindow, type ModuleWindowId } from "../modules/windows.ts";

/** What a window shows. */
export type WindowView =
  | { kind: "folder"; folderId: string | null }
  | { kind: "shares"; workspaces: boolean }
  | { kind: "share"; shareId: string; portfolioId: string | null }
  | { kind: "document"; docId: string }
  | { kind: "shared-doc"; shareId: string; docId: string }
  | { kind: "trash" }
  | ({ kind: "admin" } & AdminPlace)
  | ({ kind: "mail" } & MailPlace)
  | ({ kind: "calendar" } & CalendarPlace)
  | ({ kind: "chat" } & ChatPlace)
  | ({ kind: "calls" } & CallsPlace)
  | ({ kind: "projects" } & ProjectsPlace)
  | { kind: "account"; section: string | null }
  /** Those of the modules in domain/modules/windows.ts, each with the place it understands. */
  | { kind: "module"; id: ModuleWindowId; place?: string }
  /** The graph of the personal vault, or of a shared portfolio or workspace. */
  | { kind: "graph"; shareId: string | null };

/** What the administration is asked to open: a part of the settings of the projects. */
export type AdminPlace = { projects?: string };

/** Where the mail window is: a mailbox or a folder, or the Agenda with its view and date. */
export type MailPlace = {
  /** inbox (default), flagged, sent, drafts, archive, junk, trash */
  box?: string;
  folder?: string;
  account?: string;
  agenda?: boolean;
  /** Agenda: day, week, month (default), list; and the date it shows (YYYY-MM-DD). */
  view?: string;
  date?: string;
};

/** What the calendar shows: day, week (default), month or list, and its date (YYYY-MM-DD). */
export type CalendarPlace = { view?: string; date?: string };

/** What the chat shows: a conversation, or only their list. */
export type ChatPlace = { conversation?: string };

/** What the video calls show: one of them, one that is planned, or their list. */
export type CallsPlace = { call?: string; plan?: string };

/** What the projects show: a work package, a project and its tab, what is around one, or a part of the list. */
export type ProjectsPlace = {
  project?: string;
  tab?: string;
  work?: string;
  /** `person:…`, `team:…`, `project:…` or `package:…`. */
  graph?: string;
};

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

/** Everything gets one window; a second open brings it forward (unless a new one is asked for). */
export function sameTarget(a: WindowView, b: WindowView): boolean {
  if (a.kind === "document" && b.kind === "document") return a.docId === b.docId;
  if (a.kind === "shared-doc" && b.kind === "shared-doc")
    return a.shareId === b.shareId && a.docId === b.docId;
  if (a.kind === "module" && b.kind === "module") return a.id === b.id;
  if (a.kind === "folder" && b.kind === "folder") return a.folderId === b.folderId;
  if (a.kind === "graph" && b.kind === "graph") return a.shareId === b.shareId;
  if (a.kind === "shares" && b.kind === "shares") return a.workspaces === b.workspaces;
  if (a.kind === "share" && b.kind === "share")
    return a.shareId === b.shareId && a.portfolioId === b.portfolioId;
  return (
    a.kind === b.kind &&
    ["trash", "admin", "mail", "calendar", "chat", "calls", "projects", "account"].includes(a.kind)
  );
}

/**
 * The window a view opens in: one that shows it, or one that came through it (the Carpeta
 * Personal, now in one of its folders), which goes back to it.
 */
export function windowFor(
  windows: readonly DesktopWindow[],
  view: WindowView,
): { id: string; returns: boolean } | null {
  const exact = windows.find((window) => sameTarget(window.view, view));
  if (exact) return { id: exact.id, returns: false };
  const passed = windows.find((window) => window.history.some((step) => sameTarget(step, view)));
  return passed ? { id: passed.id, returns: true } : null;
}

/**
 * Whether a view asks for a place inside its window, as a package of the projects or a day of the
 * calendar: a window that was already open goes there. Asked for with no place, it stays as it was.
 */
export function asksForPlace(view: WindowView): boolean {
  return Object.entries(view).some(
    ([key, value]) =>
      key !== "kind" &&
      !(view.kind === "module" && key === "id") &&
      value !== null &&
      value !== undefined &&
      value !== false,
  );
}

/** Move a taskbar button to `index`: the windows' own order is the taskbar's. */
export function reorder<T extends { id: string }>(items: readonly T[], id: string, index: number) {
  const from = items.findIndex((item) => item.id === id);
  if (from < 0) return [...items];
  const next = items.filter((item) => item.id !== id);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, items[from]!);
  return next;
}

/** Where a new window opens: cascading from the top left, sized to the surface. */
export function nextFrame(count: number, surface: Surface, view: WindowView): Frame {
  const wide = [
    "document",
    "shared-doc",
    "graph",
    "calendar",
    "calls",
    "projects",
    "module",
  ].includes(view.kind);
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

/** The borders a resize moves: any side, or the two of a corner. */
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * A window resized by dragging one of its borders or corners: the opposite side stays where it
 * was, the size never goes below the minimum nor past the surface.
 */
export function resizeFrom(
  start: Frame,
  edge: Edge,
  dx: number,
  dy: number,
  surface: Surface,
): Frame {
  let { x, y, width, height } = start;
  if (edge.includes("e")) width += dx;
  if (edge.includes("s")) height += dy;
  if (edge.includes("w")) {
    const right = start.x + start.width;
    x = Math.min(Math.max(Math.min(0, start.x), start.x + dx), right - MIN_WIDTH);
    width = right - x;
  }
  if (edge.includes("n")) {
    const bottom = start.y + start.height;
    y = Math.min(Math.max(0, start.y + dy), bottom - MIN_HEIGHT);
    height = bottom - y;
  }
  return clampSize({ x: Math.round(x), y: Math.round(y), width, height }, surface);
}

/**
 * Where a maximized window lands when it is dragged by its title: back to its own size, with
 * the pointer (`at`, on the surface) holding the same part of the title bar.
 */
export function unmaximized(frame: Frame, at: { x: number; y: number }, surface: Surface): Frame {
  const width = Math.min(frame.width, surface.width);
  const height = Math.min(frame.height, surface.height);
  const share = surface.width > 0 ? at.x / surface.width : 0.5;
  return clampPosition({ x: Math.round(at.x - share * width), y: 0, width, height }, surface);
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

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar place from storage or the address. */
export function parseCalendarPlace(raw: Record<string, unknown>): CalendarPlace {
  const { view, date } = raw;
  return {
    ...(typeof view === "string" && ["day", "week", "month", "list", "year"].includes(view)
      ? { view }
      : {}),
    ...(typeof date === "string" && DATE.test(date) && !Number.isNaN(Date.parse(date))
      ? { date }
      : {}),
  };
}

/** Ids kept from storage: the vault's own ids, never markup or paths. */
const id = /^[\w.:-]{1,200}$/;

/** A mail place from storage or the address: only short, plain values. */
export function parseMailPlace(raw: Record<string, unknown>): MailPlace {
  const place: MailPlace = {};
  for (const key of ["box", "folder", "account", "view", "date"] as const) {
    const value = raw[key];
    if (typeof value === "string" && id.test(value)) place[key] = value;
  }
  if (raw.agenda === true) place.agenda = true;
  return place;
}

/** A chat place from storage or the address. */
export function parseChatPlace(raw: Record<string, unknown>): ChatPlace {
  const { conversation } = raw;
  return typeof conversation === "string" && id.test(conversation) ? { conversation } : {};
}

/** A place of the video calls from storage or the address. */
export function parseCallsPlace(raw: Record<string, unknown>): CallsPlace {
  const place: CallsPlace = {};
  for (const key of ["call", "plan"] as const) {
    const value = raw[key];
    if (typeof value === "string" && id.test(value)) place[key] = value;
  }
  return place;
}

/** A place of the projects from storage or the address: an id or a code. */
export function parseProjectsPlace(raw: Record<string, unknown>): ProjectsPlace {
  const place: ProjectsPlace = {};
  for (const key of ["project", "tab", "work"] as const) {
    const value = raw[key];
    if (typeof value === "string" && id.test(value)) place[key] = value;
  }
  const { graph } = raw;
  if (typeof graph === "string" && /^(person|team|project|package):/.test(graph)) {
    if (id.test(graph.slice(graph.indexOf(":") + 1))) place.graph = graph;
  }
  return place;
}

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
    case "mail":
      return { kind: "mail", ...parseMailPlace(view) };
    case "calendar":
      return { kind: "calendar", ...parseCalendarPlace(view) };
    case "chat":
      return { kind: "chat", ...parseChatPlace(view) };
    case "calls":
      return { kind: "calls", ...parseCallsPlace(view) };
    case "projects":
      return { kind: "projects", ...parseProjectsPlace(view) };
    case "account":
      return { kind: "account", section: ok(view.section) ? view.section : null };
    case "module":
      return isModuleWindow(view.id)
        ? { kind: "module", id: view.id, ...(ok(view.place) ? { place: view.place } : {}) }
        : null;
    case "graph":
      return optional(view.shareId)
        ? { kind: "graph", shareId: (view.shareId as string | null) ?? null }
        : null;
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
