import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useDesktopWindows } from "@/app/desktop-windows";
import type { WindowView } from "@/domain/vault/windows";

/**
 * What a screen drawn inside a desktop window knows of it (components/vault/DesktopWindows.tsx):
 * which window it is, whether it is in front, and how many times it was asked to refresh.
 */
export type WindowInfo = { id: string; focused: boolean; refreshed: number };

export const WindowContext = createContext<WindowInfo>({ id: "", focused: true, refreshed: 0 });

export const useWindowInfo = () => useContext(WindowContext);

/**
 * The view of the window this is drawn in, when it is of that kind, and how to change it. Drawn
 * outside any window (a light Hub), it is kept here.
 */
export function useWindowView<K extends WindowView["kind"]>(
  kind: K,
): [Extract<WindowView, { kind: K }> | null, (view: Extract<WindowView, { kind: K }>) => void] {
  const { id } = useWindowInfo();
  const view = useDesktopWindows(
    (state) => state.windows.find((window) => window.id === id)?.view ?? null,
  );
  const [own, setOwn] = useState<Extract<WindowView, { kind: K }> | null>(null);
  if (!id) return [own, setOwn];
  return [
    view?.kind === kind ? (view as Extract<WindowView, { kind: K }>) : null,
    (next) => useDesktopWindows.getState().setView(id, next),
  ];
}

/** Run `refresh` each time the window's refresh button is pressed (never on mount). */
export function useWindowRefresh(refresh: () => void) {
  const { refreshed } = useWindowInfo();
  const seen = useRef(refreshed);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (seen.current === refreshed) return;
    seen.current = refreshed;
    latest.current();
  }, [refreshed]);
}

/** What asks before its window is closed, because something in it is not saved. */
const holding = new Map<string, (close: () => void) => void>();
/** Whether it asks by itself; it closes the window if it is told so. */
export function holdsWindow(id: string, close: () => void): boolean {
  const ask = holding.get(id);
  ask?.(close);
  return Boolean(ask);
}
/** With something not saved, `ask` is called instead of closing the window, and the browser asks. */
export function useHoldWindow(unsaved: boolean, ask: (close: () => void) => void) {
  const { id } = useWindowInfo();
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    if (!unsaved) return;
    const mine = (close: () => void) => latest.current(close);
    if (id) holding.set(id, mine);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      if (holding.get(id) === mine) holding.delete(id);
      window.removeEventListener("beforeunload", warn);
    };
  }, [id, unsaved]);
}
