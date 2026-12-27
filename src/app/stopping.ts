import { create } from "zustand";

/**
 * When Grafito will stop to be updated (server/federation/updates.ts), as the session pulse says
 * it. Whoever closes the notice does not see it again for that hour.
 */
export const useStopping = create<{ at: number | null; closed: number | null }>(() => ({
  at: null,
  closed: null,
}));

export function setStopping(at: number | null): void {
  if (useStopping.getState().at !== at) useStopping.setState({ at });
}
