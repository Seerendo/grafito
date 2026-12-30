import {
  ClipboardList,
  HeartPulse,
  Settings,
  Stethoscope,
  Users,
  type LucideIcon,
} from "lucide-react";
import { t } from "@/app/i18n";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import { foldText } from "@/domain/search-text";

export type SectionId = "patients" | "admission" | "services";
export type Entry = {
  id: string;
  name: string;
  icon: LucideIcon;
  /** One without it is a branch, there while something inside it is. */
  opens?: SectionId;
  permission?: PermissionKey;
  inside?: Entry[];
};

/**
 * The menu of the window. Each part of the family adds its lines, and they are there for whoever
 * has their permission, which nobody has while the part is off.
 */
export const MENU: Entry[] = [
  {
    id: "clinic",
    name: "Salud",
    icon: HeartPulse,
    inside: [
      {
        id: "patients",
        name: "Pacientes",
        icon: Users,
        opens: "patients",
        permission: PERMISSION.clinicUse,
      },
      {
        id: "admission",
        name: "Admisión",
        icon: ClipboardList,
        opens: "admission",
        permission: PERMISSION.clinicRegister,
      },
      {
        id: "setup",
        name: "Configuración",
        icon: Settings,
        inside: [
          {
            id: "services",
            name: "Servicios",
            icon: Stethoscope,
            opens: "services",
            permission: PERMISSION.clinicManage,
          },
        ],
      },
    ],
  },
];

/** What is left of the menu for somebody, and for what is written to find in it. */
export function keep(
  entries: readonly Entry[],
  can: (key: PermissionKey) => boolean,
  wanted: string,
): Entry[] {
  return entries.flatMap((entry) => {
    if (entry.permission && !can(entry.permission)) return [];
    const named = foldText(t(entry.name)).includes(wanted);
    if (entry.opens) return named ? [entry] : [];
    const inside = keep(entry.inside ?? [], can, named ? "" : wanted);
    return inside.length ? [{ ...entry, inside }] : [];
  });
}
export const leaves = (entries: readonly Entry[]): Entry[] =>
  entries.flatMap((entry) => (entry.opens ? [entry] : leaves(entry.inside ?? [])));

/** What somebody may open, in the order of the menu. */
export const sectionsFor = (can: (key: PermissionKey) => boolean): SectionId[] =>
  leaves(keep(MENU, can, "")).map((entry) => entry.opens!);
export const sectionName = (id: SectionId): string =>
  leaves(MENU).find((entry) => entry.opens === id)!.name;
