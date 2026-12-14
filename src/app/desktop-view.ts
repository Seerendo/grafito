import { create } from "zustand";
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
 */
export type DesktopPlace = "start" | "personal" | "shared" | "spaces";

const KEY = "grafito.desktop";

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

type DesktopView = {
  on: boolean;
  place: DesktopPlace;
  focus: string | null;
  setOn: (on: boolean) => void;
  setPlace: (place: DesktopPlace) => void;
  setFocus: (focus: string | null) => void;
};

export const useDesktopView = create<DesktopView>((set) => ({
  on: typeof window === "undefined" ? false : stored(),
  place: "start",
  focus: null,
  setOn: (on) => {
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // Private windows may refuse storage; the choice still applies now.
    }
    set({ on, focus: null });
  },
  setPlace: (place) => set({ place, focus: null }),
  setFocus: (focus) => set({ focus }),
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
