import { useEffect } from "react";
import { create } from "zustand";
import type { Layout } from "@/domain/vault/desktop-layout";
import { parseLayout, parseWallpaper, wallpaperValue } from "@/domain/vault/desktop-layout";
import type { Wallpaper } from "@/domain/vault/desktop-layout";
import { desktopState, saveDesktopLayout, saveDesktopWallpaper } from "@/server/desktop.functions";

/**
 * The desktop view's layouts (where the icons of each arranged desktop sit) and background, kept
 * on the server per person (server/desktop.ts). Other tabs of the same browser hear of a change
 * at once through a BroadcastChannel; other devices read them again when the window comes back.
 */

type State = {
  /** The person these layouts belong to: a sign-in as somebody else starts empty. */
  owner: string | null;
  loaded: boolean;
  layouts: Record<string, Layout>;
  wallpaper: Wallpaper;
  /** Save (or with null forget) one desktop's layout. */
  setLayout: (place: string, layout: Layout | null) => void;
  setWallpaper: (wallpaper: Wallpaper) => void;
};

type Message =
  { owner: string; place: string; layout: Layout | null } | { owner: string; wallpaper: string };

const CHANNEL = "grafito-desktop";
let channel: BroadcastChannel | null = null;

function post(message: Message) {
  try {
    channel?.postMessage(message);
  } catch {
    // A closed channel only means the other tabs read it again on focus.
  }
}

export const useDesktopLayout = create<State>((set, get) => ({
  owner: null,
  loaded: false,
  layouts: {},
  wallpaper: { kind: "none" },
  setLayout: (place, layout) => {
    const { owner, layouts } = get();
    const next = { ...layouts };
    if (layout) next[place] = layout;
    else delete next[place];
    set({ layouts: next });
    if (!owner) return;
    post({ owner, place, layout });
    void saveDesktopLayout({ data: { place, layout } }).catch((error: unknown) =>
      console.error("[desktop] layout", error),
    );
  },
  setWallpaper: (wallpaper) => {
    const { owner } = get();
    set({ wallpaper });
    if (!owner) return;
    const value = wallpaperValue(wallpaper);
    post({ owner, wallpaper: value });
    void saveDesktopWallpaper({ data: { wallpaper: value } }).catch((error: unknown) =>
      console.error("[desktop] wallpaper", error),
    );
  },
}));

/** Read again at most this often when the window comes back. */
const REFRESH_MS = 15_000;

async function load(owner: string) {
  try {
    const state = await desktopState();
    if (useDesktopLayout.getState().owner !== owner) return;
    useDesktopLayout.setState({
      loaded: true,
      layouts: state.layouts,
      wallpaper: parseWallpaper(state.wallpaper),
    });
  } catch (error) {
    console.error("[desktop] load", error);
  }
}

/**
 * Keep the desktop's layouts for `owner`: read them once, follow the other tabs, and read them
 * again when the window comes back after a while (another device may have changed them).
 */
export function useDesktopLayoutSync(owner: string | null, active: boolean) {
  useEffect(() => {
    if (!owner || !active) return;
    if (useDesktopLayout.getState().owner !== owner) {
      useDesktopLayout.setState({
        owner,
        loaded: false,
        layouts: {},
        wallpaper: { kind: "none" },
      });
    }
    let readAt = 0;
    const refresh = () => {
      if (Date.now() - readAt < REFRESH_MS) return;
      readAt = Date.now();
      void load(owner);
    };
    refresh();

    const listen = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    channel = listen;
    if (listen) {
      listen.onmessage = (event: MessageEvent<Message>) => {
        const message = event.data;
        if (!message || message.owner !== owner) return;
        if ("wallpaper" in message) {
          useDesktopLayout.setState({ wallpaper: parseWallpaper(message.wallpaper) });
          return;
        }
        const layouts = { ...useDesktopLayout.getState().layouts };
        const layout = message.layout ? parseLayout(message.layout) : null;
        if (layout) layouts[message.place] = layout;
        else delete layouts[message.place];
        useDesktopLayout.setState({ layouts });
      };
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      if (channel === listen) channel = null;
      listen?.close();
    };
  }, [owner, active]);
}
