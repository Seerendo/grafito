import { can, useCan } from "@/app/permissions";
import { pluginEnabled, usePluginEnabled } from "@/app/plugins";
import { PERMISSION } from "@/domain/permissions";

/** Linking by hand: the extension Vínculos is on and the role allows it. */
export function useCanLink(): boolean {
  const on = usePluginEnabled("vinculos");
  return useCan(PERMISSION.linksManage) && on;
}

/** The same outside React. */
export const canLink = (): boolean => pluginEnabled("vinculos") && can(PERMISSION.linksManage);
