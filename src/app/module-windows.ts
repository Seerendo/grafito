import { Boxes, HeartPulse, type LucideIcon } from "lucide-react";
import { lazy, type ComponentType } from "react";
import { usePermissions } from "@/app/permissions";
import { MODULE_WINDOWS, type ModuleWindowId } from "@/domain/modules/windows";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";

type ModuleWindow = {
  name: string;
  icon: LucideIcon;
  /** The one that opens its module (`opens` in the registry): gone while it is off. */
  permission: PermissionKey;
  /** Its own download: whoever never opens it never gets it. */
  screen: ComponentType;
};

/** What the desktop shows of each module that brings its window. */
export const MODULE_SCREENS: Record<ModuleWindowId, ModuleWindow> = {
  stock: {
    name: "Inventario",
    icon: Boxes,
    permission: PERMISSION.stockUse,
    screen: lazy(() =>
      import("@/components/stock/StockScreen").then((module) => ({ default: module.StockScreen })),
    ),
  },
  clinic: {
    name: "Salud",
    icon: HeartPulse,
    permission: PERMISSION.clinicUse,
    screen: lazy(() =>
      import("@/components/clinic/ClinicScreen").then((module) => ({
        default: module.ClinicScreen,
      })),
    ),
  },
};

/** Those this person has. */
export function useModuleWindows(): ({ id: ModuleWindowId } & ModuleWindow)[] {
  const can = usePermissions();
  return MODULE_WINDOWS.map((id) => ({ id, ...MODULE_SCREENS[id] })).filter((one) =>
    can(one.permission),
  );
}
