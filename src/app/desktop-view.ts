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
 * Folders and documents open in floating windows (components/vault/DesktopWindows.tsx); each
 * window shows its own details (`details`) beside what it holds.
 */
export type DesktopPlace = "start" | "personal" | "shared" | "spaces";

const KEY = "grafito.desktop";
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
  /** The right panel beside the desktop, as a file explorer's details pane. A preference. */
  details: boolean;
  /** Folders as large icons (tiles) or as a list with columns. A preference. */
  look: "tiles" | "list";
  /** The order of icons and rows in every folder. A preference. */
  sort: Sort;
  setOn: (on: boolean) => void;
  setPlace: (place: DesktopPlace) => void;
  setFocus: (focus: string | null) => void;
  setDetails: (on: boolean) => void;
  setLook: (look: "tiles" | "list") => void;
  setSort: (sort: Sort) => void;
};

export const useDesktopView = create<DesktopView>((set) => ({
  on: typeof window === "undefined" ? false : stored(KEY, false),
  place: "start",
  focus: null,
  details: typeof window === "undefined" ? true : stored(DETAILS_KEY, true),
  look: typeof window !== "undefined" && storedText(LOOK_KEY) === "list" ? "list" : "tiles",
  sort: typeof window === "undefined" ? DEFAULT_SORT : parseSort(storedText(SORT_KEY)),
  setOn: (on) => {
    keep(KEY, on);
    set({ on, focus: null });
  },
  setPlace: (place) => set({ place, focus: null }),
  setFocus: (focus) => set({ focus }),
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
