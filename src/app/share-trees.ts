import { useEffect } from "react";
import { create } from "zustand";
import { fetchSharedTree } from "@/app/shared-open";
import type { SharedTree } from "@/server/share";

/** The shared folders and documents the windows show, read once per share and kept up to date. */
export const useShareTrees = create<{
  trees: Record<string, SharedTree | "missing">;
  put: (tree: SharedTree) => void;
  load: (shareId: string, fresh?: boolean) => Promise<SharedTree | null>;
}>((set, get) => ({
  trees: {},
  put: (tree) => set((state) => ({ trees: { ...state.trees, [tree.share.id]: tree } })),
  load: async (shareId, fresh = false) => {
    const known = get().trees[shareId];
    if (known && known !== "missing" && !fresh) return known;
    const tree = await fetchSharedTree(shareId, fresh).catch(() => null);
    set((state) => ({ trees: { ...state.trees, [shareId]: tree ?? "missing" } }));
    return tree;
  },
}));

export function useShareTree(shareId: string | null): SharedTree | "missing" | null {
  const tree = useShareTrees((state) => (shareId ? state.trees[shareId] : undefined));
  useEffect(() => {
    if (shareId && !tree) void useShareTrees.getState().load(shareId);
  }, [shareId, tree]);
  return tree ?? null;
}
