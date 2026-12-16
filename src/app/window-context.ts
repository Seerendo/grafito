import { createContext, useContext, useEffect, useRef } from "react";
import { useDesktopWindows } from "@/app/desktop-windows";
import type { WindowView } from "@/domain/vault/windows";

/**
 * What a screen drawn inside a desktop window knows of it (components/vault/DesktopWindows.tsx):
 * which window it is, whether it is in front, and how many times it was asked to refresh.
 */
export type WindowInfo = { id: string; focused: boolean; refreshed: number };

export const WindowContext = createContext<WindowInfo>({ id: "", focused: true, refreshed: 0 });

export const useWindowInfo = () => useContext(WindowContext);

/** The view of the window this is drawn in, when it is of that kind, and how to change it. */
export function useWindowView<K extends WindowView["kind"]>(
  kind: K,
): [Extract<WindowView, { kind: K }> | null, (view: Extract<WindowView, { kind: K }>) => void] {
  const { id } = useWindowInfo();
  const view = useDesktopWindows(
    (state) => state.windows.find((window) => window.id === id)?.view ?? null,
  );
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
