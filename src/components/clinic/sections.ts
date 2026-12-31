import {
  Contact,
  ContactRound,
  HeartPulse,
  FileHeart,
  Settings,
  Stethoscope,
  BookMarked,
  CalendarDays,
  Ticket,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import { t } from "@/app/i18n";
import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import { foldText } from "@/domain/search-text";
import { NurseCap } from "./NurseCap";

export type SectionId = "patients" | "persons" | "appointments" | "nursing" | "care" | "catalogs";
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
        id: "persons",
        name: "Personas",
        icon: ContactRound,
        opens: "persons",
        permission: PERMISSION.clinicUse,
      },
      {
        id: "appointments",
        name: "Citas",
        icon: CalendarDays,
        opens: "appointments",
        permission: PERMISSION.clinicAppoint,
      },
      {
        id: "nursing",
        name: "Enfermería",
        icon: NurseCap,
        opens: "nursing",
        permission: PERMISSION.clinicNurse,
      },
      {
        id: "care",
        name: "Atención médica",
        icon: Stethoscope,
        opens: "care",
        permission: PERMISSION.clinicPractise,
      },
      {
        id: "setup",
        name: "Configuración",
        icon: Settings,
        inside: [
          {
            id: "catalogs",
            name: "Catálogos",
            icon: BookMarked,
            opens: "catalogs",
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

/** What a tab shows, by the place of the window: a section, or one of what the sections list. */
export type Place =
  | { kind: "section"; id: SectionId }
  | { kind: "patient"; id: string }
  | { kind: "person"; id: string }
  | { kind: "appointment"; id: string }
  | { kind: "nursing"; id: string }
  | { kind: "care"; id: string }
  | { kind: "record"; id: string };

const PERSON = "person-";
const APPOINTMENT = "appointment-";
const NURSING = "nursing-";
const CARE = "care-";
const RECORD = "record-";
export const personPlace = (id: string): string => `${PERSON}${id}`;
export const appointmentPlace = (id: string): string => `${APPOINTMENT}${id}`;
export const nursingPlace = (id: string): string => `${NURSING}${id}`;
export const carePlace = (id: string): string => `${CARE}${id}`;
export const recordPlace = (id: string): string => `${RECORD}${id}`;

export function placeOf(key: string): Place {
  const section = leaves(MENU).find((entry) => entry.opens === key);
  if (section) return { kind: "section", id: section.opens! };
  if (key.startsWith(PERSON)) return { kind: "person", id: key.slice(PERSON.length) };
  if (key.startsWith(APPOINTMENT))
    return { kind: "appointment", id: key.slice(APPOINTMENT.length) };
  if (key.startsWith(NURSING)) return { kind: "nursing", id: key.slice(NURSING.length) };
  if (key.startsWith(CARE)) return { kind: "care", id: key.slice(CARE.length) };
  if (key.startsWith(RECORD)) return { kind: "record", id: key.slice(RECORD.length) };
  return { kind: "patient", id: key };
}

/** What a tab is called until it says it itself. */
export function lookOf(key: string): { name: string; icon: LucideIcon } {
  const place = placeOf(key);
  if (place.kind === "patient") return { name: t("Paciente"), icon: User };
  if (place.kind === "person") return { name: t("Persona"), icon: Contact };
  if (place.kind === "appointment") return { name: t("Cita médica"), icon: Ticket };
  if (place.kind === "nursing") return { name: t("Enfermería"), icon: NurseCap };
  if (place.kind === "care") return { name: t("Atención médica"), icon: Stethoscope };
  if (place.kind === "record") return { name: t("Historia clínica"), icon: FileHeart };
  const { name, icon } = leaves(MENU).find((entry) => entry.opens === place.id)!;
  return { name: t(name), icon };
}
