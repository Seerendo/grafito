import { useEffect } from "react";
import { usePermissions } from "@/app/permissions";
import { refreshPluginFlags, usePluginActive } from "@/app/plugins";
import { PERMISSION } from "@/domain/permissions";

/** Whether this person has the projects: their role, and the extension on. */
export function useProjectsAvailable(): boolean {
  const can = usePermissions();
  const active = usePluginActive("proyectos");
  useEffect(() => {
    void refreshPluginFlags();
    const onFocus = () => void refreshPluginFlags();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  return active && can(PERMISSION.projectsUse);
}
