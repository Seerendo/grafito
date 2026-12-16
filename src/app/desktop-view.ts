import { create } from "zustand";
import { DEFAULT_SORT, parseSort, sortValue, type Sort } from "@/domain/vault/desktop";

/**
 * How the folders of the desktop look (components/vault/Desktop.tsx). `focus` is the document a
 * single click picked. Folders and documents open in floating windows
 * (components/vault/DesktopWindows.tsx); each window shows its own details (`details`) beside
 * what it holds.
 */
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
  focus: string | null;
  /** The right panel beside the desktop, as a file explorer's details pane. A preference. */
  details: boolean;
  /** Folders as large icons (tiles) or as a list with columns. A preference. */
  look: "tiles" | "list";
  /** The order of icons and rows in every folder. A preference. */
  sort: Sort;
  setFocus: (focus: string | null) => void;
  setDetails: (on: boolean) => void;
  setLook: (look: "tiles" | "list") => void;
  setSort: (sort: Sort) => void;
};

export const useDesktopView = create<DesktopView>((set) => ({
  focus: null,
  details: typeof window === "undefined" ? true : stored(DETAILS_KEY, true),
  look: typeof window !== "undefined" && storedText(LOOK_KEY) === "list" ? "list" : "tiles",
  sort: typeof window === "undefined" ? DEFAULT_SORT : parseSort(storedText(SORT_KEY)),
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
