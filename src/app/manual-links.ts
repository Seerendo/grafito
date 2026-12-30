import { can } from "@/app/permissions";
import { canIn, usePlace } from "@/app/places";
import { pluginEnabled, usePluginEnabled } from "@/app/plugins";
import { PERMISSION } from "@/domain/permissions";

/** Linking by hand: the extension Vínculos is on and the role allows it. */
export function useCanLink(shareId?: string): boolean {
  const on = usePluginEnabled("vinculos");
  usePlace(shareId);
  return canIn(PERMISSION.linksManage, shareId) && on;
}

/** The same outside React. */
export const canLink = (): boolean => pluginEnabled("vinculos") && can(PERMISSION.linksManage);
