import type { Least, Severity } from "@/domain/projects/findings";

/** How a finding is said. */

export const SEVERITY: Record<Severity, { name: string; color: string }> = {
  critical: { name: "Crítica", color: "red" },
  high: { name: "Grave", color: "amber" },
  medium: { name: "Media", color: "blue" },
  low: { name: "Leve", color: "slate" },
};

export const LEAST_NAME: Record<Least, string> = {
  critical: "De los críticos",
  high: "De los graves y críticos",
  medium: "De los medios para arriba",
  low: "De todos",
  none: "De ninguno: se crean a mano",
};

/** What the other side says of one that is over. */
const WHY: Record<string, string> = {
  fixed: "Corregido allí",
  dismissed: "Descartado allí",
  auto_dismissed: "Descartado allí",
  resolved: "Resuelto allí",
};
export const goneName = (why: string): string => WHY[why] ?? "Ya no se ve";
