import { intl, t } from "@/app/i18n";
import type { DependencyType } from "@/domain/projects/schedule";
import type { PlannedRow } from "@/server/projects/planning";

/** The words of the plan, for the screens that show it. */

export const LINK_LABEL: Record<DependencyType, string> = {
  FS: "Empieza cuando la otra termina",
  SS: "Empieza cuando la otra empieza",
  FF: "Termina cuando la otra termina",
  SF: "Termina cuando la otra empieza",
};

/** What the plan warns of, by its code. */
export const WARNING_LABEL: Record<string, string> = {
  conflict: "Su fecha está puesta a mano y no cumple lo que espera",
  out_of_sequence: "Empezó antes de lo que dicen sus dependencias",
  deadline: "Termina después de su fecha límite",
  non_working: "Tiene una fecha en un día que no se trabaja",
  undated: "No tiene fechas y de él dependen otros",
  no_capacity: "Quien lo hace no tiene horas de trabajo en su calendario",
  no_effort: "Su duración sale del esfuerzo, y no tiene esfuerzo estimado",
  ignored_dependency: "Una de sus dependencias no cuenta: es con algo cancelado o sin fechas",
};

/** «3 d», «1 d natural»: how long after the other one; nothing when it is right after. */
export function lagText(lag: number, unit: "working" | "calendar"): string {
  if (!lag) return "";
  const one = Math.abs(lag) === 1;
  const days = new Intl.NumberFormat(intl(), { signDisplay: "always" }).format(lag);
  return unit === "working"
    ? t(one ? "{0} día laborable" : "{0} días laborables", { 0: days })
    : t(one ? "{0} día natural" : "{0} días naturales", { 0: days });
}

/** Each one after the one it is in, with how deep it is. */
export function planTree(rows: readonly PlannedRow[]): { row: PlannedRow; depth: number }[] {
  const inside = new Map<string | null, PlannedRow[]>();
  for (const row of rows) {
    const list = inside.get(row.parentId);
    if (list) list.push(row);
    else inside.set(row.parentId, [row]);
  }
  const out: { row: PlannedRow; depth: number }[] = [];
  const left = (inside.get(null) ?? []).map((row) => ({ row, depth: 0 })).reverse();
  for (let one = left.pop(); one; one = left.pop()) {
    out.push(one);
    const children = inside.get(one.row.id) ?? [];
    for (let at = children.length - 1; at >= 0; at -= 1)
      left.push({ row: children[at]!, depth: one.depth + 1 });
  }
  return out;
}
