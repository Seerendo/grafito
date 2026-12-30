import { useEffect } from "react";
import { create } from "zustand";
import { setPlaces } from "@/app/places";
import { useVault } from "@/app/vault/store";
import { sharedWithMe } from "@/server/share.functions";

/**
 * What others shared with this person, workspaces included: one list for the desktop's icons and
 * its windows. Read when something first shows it, when the browser comes back to the front
 * (at most every half minute) and whenever it is known to have changed.
 */
export type Inbox = Awaited<ReturnType<typeof sharedWithMe>>;

const useInboxStore = create<{ owner: string | null; items: Inbox | null; unread: boolean }>(
  () => ({ owner: null, items: null, unread: false }),
);

const FRESH_MS = 30_000;
let readAt = 0;
let reading: Promise<void> | null = null;

/** Read it again now. */
export function refreshInbox(): Promise<void> {
  const owner = useVault.getState().owner;
  if (!owner) return Promise.resolve();
  reading ??= sharedWithMe()
    .then((items) => {
      readAt = Date.now();
      setPlaces(items);
      if (useVault.getState().owner === owner)
        useInboxStore.setState({ owner, items, unread: false });
    })
    .catch(() => useInboxStore.setState({ unread: true }))
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** The list, or null until it is first read. */
export function useInbox(): Inbox | null {
  const owner = useVault((state) => state.owner);
  const state = useInboxStore();
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible" && Date.now() - readAt > FRESH_MS)
        void refreshInbox();
    };
    void refreshInbox();
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [owner]);
  return state.owner === owner ? state.items : null;
}

/** The last time it was asked for there was no answer. */
export const useInboxUnread = (): boolean => useInboxStore((state) => state.unread);

/** Whether the list has a workspace. It is read only when nothing had read it yet. */
export function useHasWorkspace(): boolean {
  const owner = useVault((state) => state.owner);
  useEffect(() => {
    if (useInboxStore.getState().owner !== owner) void refreshInbox();
  }, [owner]);
  return useInboxStore((state) =>
    Boolean(state.owner === owner && state.items?.some((item) => item.workspace)),
  );
}
