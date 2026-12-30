import { useEffect } from "react";
import { create } from "zustand";
import type { Inbox } from "@/domain/vault/discovery";
import { discoveryFeed, type DiscoveryRequest } from "@/server/discovery.functions";
import { useVault } from "./vault/store";
import { useDesktopWindows } from "./desktop-windows";

type Feed = Inbox & { owner: string | null; busy: boolean; failed: boolean; show: boolean };
const empty: Feed = {
  owner: null,
  watches: [],
  alerts: [],
  pending: false,
  more: false,
  busy: false,
  failed: false,
  show: false,
};
const store = create<Feed>(() => empty);
let request = 0;
let listing: number | undefined;
export function useDiscovery() {
  const owner = useVault((s) => s.owner);
  const state = store();
  return state.owner === owner ? state : empty;
}
export const showDiscovery = (show: boolean) => store.setState({ show });

export function revealDiscovery(id: string) {
  useVault.getState().selectInGraph(id);
  showDiscovery(true);
  useDesktopWindows.getState().open({ kind: "graph", shareId: null });
}

export async function syncDiscovery(data: DiscoveryRequest = { action: "list" }) {
  const { owner, busy } = store.getState();
  if (!owner || busy || useVault.getState().owner !== owner) return;
  if (data.action === "list" && listing === request) return;
  const id = ++request;
  if (data.action === "list") listing = id;
  else store.setState({ busy: true, failed: false });
  try {
    const updates = await discoveryFeed({ data });
    if (request === id && useVault.getState().owner === owner)
      store.setState({ ...updates, busy: false, failed: false });
  } catch {
    if (request === id)
      store.setState({
        busy: false,
        failed: true,
        alerts: [],
        watches: [],
        pending: false,
        more: false,
      });
  } finally {
    if (listing === id) listing = undefined;
  }
}

/** One stream for the personal desktop. Never copy subscriptions into a shared graph. */
export function useDiscoverySync(owner: string | null, enabled: boolean) {
  const documents = useVault((s) => s.documents);
  const following = store((s) => s.watches.length > 0);
  const pending = store((s) => s.pending);
  useEffect(() => {
    request++;
    store.setState({ ...empty, owner: enabled ? owner : null });
    if (!owner || !enabled) return;
    void syncDiscovery();
    const refresh = () => {
      if (!document.hidden) void syncDiscovery();
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(() => {
      const feed = store.getState();
      if (feed.watches.length || feed.failed) refresh();
    }, 30000);
    return () => {
      request++;
      store.setState(empty);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [owner, enabled]);
  useEffect(() => {
    if (!enabled || !following) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) void syncDiscovery();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [enabled, following, documents]);
  useEffect(() => {
    if (!pending || !enabled) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void syncDiscovery();
    }, 6500);
    return () => window.clearInterval(timer);
  }, [enabled, pending]);
}
