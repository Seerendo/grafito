import { create } from "zustand";
import { readDesktopLayouts } from "@/app/desktop-layout";
import { refreshInbox } from "@/app/inbox";
import { prepareRestore } from "@/app/office";
import { refreshPluginFlags } from "@/app/plugins";
import { useShareTrees } from "@/app/share-trees";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import type { DesktopWindow } from "@/domain/vault/windows";

/** How many times each window was refreshed, and which ones are being refreshed now. */
export const useRefreshes = create<{
  counts: Record<string, number>;
  busy: Record<string, boolean>;
}>(() => ({ counts: {}, busy: {} }));

const DESKTOP = "desktop";

/** Long enough for the button to show that something happened. */
const SHOWN_MS = 400;

async function run(id: string, work: Promise<unknown>) {
  if (useRefreshes.getState().busy[id]) return;
  const mark = (on: boolean) =>
    useRefreshes.setState((state) => ({ busy: { ...state.busy, [id]: on } }));
  mark(true);
  await Promise.all([
    work.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, SHOWN_MS)),
  ]);
  mark(false);
}

const sync = () => {
  const owner = useVault.getState().owner;
  return owner ? syncVault(owner) : Promise.resolve();
};

/** Read again what a window shows, as a browser's reload does, without losing a draft. */
export function refreshWindow({ id, view }: DesktopWindow): void {
  const again = () =>
    useRefreshes.setState((state) => ({
      counts: { ...state.counts, [id]: (state.counts[id] ?? 0) + 1 },
    }));
  switch (view.kind) {
    case "folder":
      void run(id, sync());
      return;
    case "shares":
      void run(id, refreshInbox());
      return;
    case "share":
      void run(id, useShareTrees.getState().load(view.shareId, true));
      return;
    case "shared-doc":
      void run(
        id,
        useShareTrees
          .getState()
          .load(view.shareId, true)
          .then((tree) => {
            const shared = useSharedView.getState();
            if (tree && shared.docId === view.docId && shared.tree?.share.id === view.shareId)
              shared.openShared(tree, view.docId);
          }),
      );
      return;
    case "document":
      // What is not saved yet goes first; if it cannot be saved, the window stays as it is.
      void run(id, prepareRestore(view.docId).then(sync).then(again));
      return;
    case "trash":
      void run(id, sync().then(again));
      return;
    default:
      again();
      void run(id, Promise.resolve());
  }
}

/** Read again what the desktop itself shows: the vault, the shares, the modules, its icons. */
export function refreshDesktop(): void {
  void run(
    DESKTOP,
    Promise.all([sync(), refreshInbox(), refreshPluginFlags(), readDesktopLayouts()]),
  );
}
