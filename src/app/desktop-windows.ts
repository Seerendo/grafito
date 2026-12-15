import { create } from "zustand";
import {
  clampPosition,
  clampSize,
  frontmost,
  MAX_WINDOWS,
  nextFrame,
  parseWindows,
  sameTarget,
  toFront,
  type DesktopWindow,
  type Frame,
  type Surface,
  type WindowView,
} from "@/domain/vault/windows";

/**
 * The desktop's floating windows (components/vault/DesktopWindows.tsx): which are open, where,
 * in what order and which one has the focus. Kept per person in this browser, so a reload brings
 * the same windows back.
 */

type State = {
  owner: string | null;
  windows: DesktopWindow[];
  /** Back to front: the last one is drawn on top. */
  order: string[];
  focused: string | null;
  surface: Surface;
  setSurface: (surface: Surface) => void;
  /** Load `owner`'s windows from this browser (a different person starts with none). */
  restore: (owner: string) => void;
  /** Open a view: documents, shared documents and the trash reuse their window. */
  /** Bring up the window showing this view, or a new one; `fresh` always opens another. */
  open: (view: WindowView, options?: { fresh?: boolean }) => string;
  /** Show another view in the same window, remembering where it was for its back button. */
  navigate: (id: string, view: WindowView) => void;
  back: (id: string) => void;
  focus: (id: string) => void;
  close: (id: string) => void;
  minimize: (id: string) => void;
  toggleMaximize: (id: string) => void;
  move: (id: string, frame: Frame) => void;
  resize: (id: string, frame: Frame) => void;
  /** Minimize every window, or bring them all back when they already are. */
  showDesktop: () => void;
  /** Close windows whose document or folder is gone. */
  closeWhere: (gone: (view: WindowView) => boolean) => void;
};

const KEY = "grafito.windows:";
let counter = 0;
const newId = () => `w${Date.now().toString(36)}${(counter++).toString(36)}`;

export const useDesktopWindows = create<State>((set, get) => ({
  owner: null,
  windows: [],
  order: [],
  focused: null,
  surface: { width: 1200, height: 800 },
  setSurface: (surface) => set({ surface }),
  restore: (owner) => {
    if (get().owner === owner) return;
    let saved: { windows: DesktopWindow[]; order: string[] } = { windows: [], order: [] };
    try {
      saved = parseWindows(JSON.parse(localStorage.getItem(KEY + owner) ?? "null"));
    } catch {
      // Nothing usable stored: start with no windows.
    }
    set({ owner, ...saved, focused: frontmost(saved.windows, saved.order) });
  },
  open: (view, options) => {
    const { windows, order, surface } = get();
    const existing = options?.fresh
      ? undefined
      : windows.find((window) => sameTarget(window.view, view));
    if (existing) {
      get().focus(existing.id);
      return existing.id;
    }
    // Past the limit the window furthest back makes room.
    const kept =
      windows.length >= MAX_WINDOWS ? windows.filter((window) => window.id !== order[0]) : windows;
    const id = newId();
    const window: DesktopWindow = {
      id,
      view,
      history: [],
      ...nextFrame(kept.length, surface, view),
      minimized: false,
      // New windows fill the desktop, as an explorer does; restoring gives them a frame.
      maximized: true,
    };
    set({
      windows: [...kept, window],
      order: [...order.filter((item) => kept.some((window) => window.id === item)), id],
      focused: id,
    });
    return id;
  },
  navigate: (id, view) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id
          ? { ...window, view, history: [...window.history, window.view].slice(-20) }
          : window,
      ),
    })),
  back: (id) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id && window.history.length > 0
          ? { ...window, view: window.history.at(-1)!, history: window.history.slice(0, -1) }
          : window,
      ),
    })),
  focus: (id) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id && window.minimized ? { ...window, minimized: false } : window,
      ),
      order: toFront(state.order, id),
      focused: id,
    })),
  close: (id) =>
    set((state) => {
      const windows = state.windows.filter((window) => window.id !== id);
      const order = state.order.filter((item) => item !== id);
      return {
        windows,
        order,
        focused: state.focused === id ? frontmost(windows, order) : state.focused,
      };
    }),
  minimize: (id) =>
    set((state) => {
      const windows = state.windows.map((window) =>
        window.id === id ? { ...window, minimized: true } : window,
      );
      return {
        windows,
        focused: state.focused === id ? frontmost(windows, state.order) : state.focused,
      };
    }),
  toggleMaximize: (id) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id ? { ...window, maximized: !window.maximized, minimized: false } : window,
      ),
      order: toFront(state.order, id),
      focused: id,
    })),
  move: (id, frame) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id ? { ...window, ...clampPosition(frame, state.surface) } : window,
      ),
    })),
  resize: (id, frame) =>
    set((state) => ({
      windows: state.windows.map((window) =>
        window.id === id ? { ...window, ...clampSize(frame, state.surface) } : window,
      ),
    })),
  showDesktop: () =>
    set((state) => {
      const anyShown = state.windows.some((window) => !window.minimized);
      const windows = state.windows.map((window) => ({ ...window, minimized: anyShown }));
      return { windows, focused: anyShown ? null : frontmost(windows, state.order) };
    }),
  closeWhere: (gone) =>
    set((state) => {
      const windows = state.windows.filter((window) => !gone(window.view));
      if (windows.length === state.windows.length) return state;
      const order = state.order.filter((item) => windows.some((window) => window.id === item));
      const focused = windows.some((window) => window.id === state.focused)
        ? state.focused
        : frontmost(windows, order);
      return { windows, order, focused };
    }),
}));

// Keep the windows in this browser, a moment after the last change (a drag changes them often).
let timer: ReturnType<typeof setTimeout> | null = null;
useDesktopWindows.subscribe((state, previous) => {
  if (!state.owner || typeof localStorage === "undefined") return;
  if (state.windows === previous.windows && state.order === previous.order) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    try {
      const { owner, windows, order } = useDesktopWindows.getState();
      if (owner) localStorage.setItem(KEY + owner, JSON.stringify({ windows, order }));
    } catch {
      // Storage full or refused: the windows still work, they just are not restored.
    }
  }, 300);
});
