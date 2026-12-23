import { useEffect } from "react";
import { usePermissions } from "@/app/permissions";
import { refreshPluginFlags, usePluginActive } from "@/app/plugins";
import { PERMISSION } from "@/domain/permissions";

/** Whether this person has the video calls: their role, and the extension on with LiveKit there. */
export function useCallsAvailable(): boolean {
  const can = usePermissions();
  const active = usePluginActive("videollamadas");
  useEffect(() => {
    void refreshPluginFlags();
    const onFocus = () => void refreshPluginFlags();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  return active && can(PERMISSION.callsUse);
}
