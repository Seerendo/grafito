import { create } from "zustand";
import { BUILD } from "@/lib/build";

/**
 * The build the server runs, when it is not the one of this page: Grafito was updated while it
 * was open. Whoever closes the notice does not see it again until the next one.
 */
export const useNewer = create<{ build: string | null; closed: string | null }>(() => ({
  build: null,
  closed: null,
}));

export function setServerBuild(build: string): void {
  const newer = build && build !== BUILD ? build : null;
  if (useNewer.getState().build !== newer) useNewer.setState({ build: newer });
}
