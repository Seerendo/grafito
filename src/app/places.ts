import { useEffect } from "react";
import { create } from "zustand";
import { can, inRole, isClosed, usePermissions } from "@/app/permissions";
import type { PermissionKey } from "@/domain/permissions";

/**
 * What makes documents is on or off by the organization of where each one is (docs/MODULES-DESIGN.md):
 * for one's own that is in the permissions, and for what others share, here, by its share.
 */
const usePlaces = create<{ closed: Record<string, readonly string[]> }>(() => ({ closed: {} }));

export function setPlaces(shares: readonly { id: string; closed: readonly string[] }[]): void {
  usePlaces.setState({ closed: Object.fromEntries(shares.map((one) => [one.id, one.closed])) });
}

/** Whether it is on where it is, whatever their role says. */
export function isOn(key: PermissionKey, shareId?: string): boolean {
  const closed = shareId ? usePlaces.getState().closed[shareId] : undefined;
  return closed ? !closed.includes(key) : !isClosed(key);
}

/** Whether their role has it and it is on there. */
export function canIn(key: PermissionKey, shareId?: string): boolean {
  return shareId && usePlaces.getState().closed[shareId]
    ? inRole(key) && isOn(key, shareId)
    : can(key);
}

/** Shows again whatever goes by it, and reads it when what is shared was opened by its address. */
export function usePlace(shareId?: string): void {
  usePermissions();
  const known = usePlaces((state) => !shareId || Boolean(state.closed[shareId]));
  usePlaces((state) => (shareId ? state.closed[shareId] : null));
  useEffect(() => {
    if (known) return;
    void import("@/server/share.functions")
      .then(({ sharedWithMe }) => sharedWithMe())
      .then(setPlaces)
      .catch(() => undefined);
  }, [known]);
}
