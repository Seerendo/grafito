import { create } from "zustand";
import { DEFAULT_SORT, parseSort, sortValue, type Sort } from "@/domain/vault/desktop";
import { useDirectoryPick } from "./directory-pick";
import { useSharedView } from "./shared-view";
import { useTrashView } from "./trash-view";
import { useVault } from "./vault/store";

/**
 * The desktop view (components/vault/Desktop.tsx): the vault drawn as icons instead of the tree.
 * Whether it is on is a browser preference. `place` says which desktop is shown when nothing is
 * open: the start (Carpeta Personal, Compartidos conmigo, Papelera…), the personal folders (the
 * folder is the vault's selectedPortfolioId, so new notes and uploads land there), or the list of
 * shares or workspaces. A shared folder is the shared view's own tree and portfolio.
 * `focus` is the document a single click picked: the right panel shows it without opening it.
 * The right panel (`details`) shows beside a folder that holds something, or an open document.
 */
export type DesktopPlace = "start" | "personal" | "shared" | "spaces";

const KEY = "grafito.desktop";
const WINDOWS_KEY = "grafito.desktop.windows";
const DETAILS_KEY = "grafito.desktop.details";
const LOOK_KEY = "grafito.desktop.look";
const SORT_KEY = "grafito.desktop.sort";

function storedText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function keepText(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse storage; the choice still applies now.
  }
}

function stored(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "1";
  } catch {
    return fallback;
  }
}

function keep(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    // Private windows may refuse storage; the choice still applies now.
  }
}

type DesktopView = {
  on: boolean;
  place: DesktopPlace;
  focus: string | null;
  /**
   * Folders and documents open in floating windows over the desktop
   * (components/vault/DesktopWindows.tsx) instead of taking its place. A browser preference.
   */
  windows: boolean;
  /**
   * With windows, which open document the right panel follows: the person's own (the vault's
   * active document) or the shared one, whichever window was focused last.
   */
  panel: "own" | "shared";
  /** The right panel beside the desktop, as a file explorer's details pane. A preference. */
  details: boolean;
  /** Folders as large icons (tiles) or as a list with columns. A preference. */
  look: "tiles" | "list";
  /** The order of icons and rows in every folder. A preference. */
  sort: Sort;
  /**
   * The personal folder the right panel describes: the one shown, or the focused window's;
   * null when no folder is in front (the start, a document, a share…). `filled` when it holds
   * something, since an empty folder shows no panel.
   */
  here: { folderId: string | null; filled: boolean } | null;
  /** A folder a single click picked, described instead of the folder it is in. */
  focusFolder: string | null;
  setOn: (on: boolean) => void;
  setWindows: (on: boolean) => void;
  setPanel: (panel: "own" | "shared") => void;
  setPlace: (place: DesktopPlace) => void;
  setFocus: (focus: string | null) => void;
  setFocusFolder: (id: string | null) => void;
  setDetails: (on: boolean) => void;
  setLook: (look: "tiles" | "list") => void;
  setSort: (sort: Sort) => void;
  setHere: (here: { folderId: string | null; filled: boolean } | null) => void;
};

export const useDesktopView = create<DesktopView>((set) => ({
  on: typeof window === "undefined" ? false : stored(KEY, false),
  place: "start",
  focus: null,
  windows: typeof window === "undefined" ? true : stored(WINDOWS_KEY, true),
  panel: "own",
  details: typeof window === "undefined" ? true : stored(DETAILS_KEY, true),
  look: typeof window !== "undefined" && storedText(LOOK_KEY) === "list" ? "list" : "tiles",
  sort: typeof window === "undefined" ? DEFAULT_SORT : parseSort(storedText(SORT_KEY)),
  here: null,
  focusFolder: null,
  setOn: (on) => {
    keep(KEY, on);
    set({ on, focus: null, focusFolder: null });
  },
  setWindows: (on) => {
    keep(WINDOWS_KEY, on);
    set({ windows: on, focus: null, focusFolder: null });
  },
  setPanel: (panel) => set({ panel }),
  setPlace: (place) => set({ place, focus: null, focusFolder: null }),
  setFocus: (focus) => set({ focus }),
  setFocusFolder: (focusFolder) => set({ focusFolder }),
  setDetails: (details) => {
    keep(DETAILS_KEY, details);
    set({ details });
  },
  setLook: (look) => {
    keepText(LOOK_KEY, look);
    set({ look });
  },
  setSort: (sort) => {
    keepText(SORT_KEY, sortValue(sort));
    set({ sort });
  },
  setHere: (here) => {
    const now = useDesktopView.getState().here;
    if (now?.folderId === here?.folderId && now?.filled === here?.filled) return;
    set({ here });
  },
}));

/** Back to the start desktop, from anywhere. */
export function goToStart() {
  useSharedView.getState().closeShared();
  useTrashView.getState().setOpen(false);
  useDirectoryPick.getState().clear();
  useVault.getState().closeActive();
  useDesktopView.getState().setPlace("start");
}

/** Open the personal folder `id` (null: the Carpeta Personal itself) as a desktop. */
export function goToPersonal(id: string | null) {
  useSharedView.getState().closeShared();
  useTrashView.getState().setOpen(false);
  useDirectoryPick.getState().clear();
  const vault = useVault.getState();
  vault.closeActive();
  vault.setSelectedPortfolio(id);
  useDesktopView.getState().setPlace("personal");
}

/** The list of shares, or of workspaces, as a desktop. */
export function goToShares(workspaces: boolean) {
  useSharedView.getState().closeShared();
  useTrashView.getState().setOpen(false);
  useDirectoryPick.getState().clear();
  useDesktopView.getState().setPlace(workspaces ? "spaces" : "shared");
}
