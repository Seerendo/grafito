import { t } from "@/app/i18n";
import { showDay } from "@/app/projects/look";
import { showMinutes } from "@/app/projects/time";
import { doneOf, scopeOf, type Figures, type Unit } from "@/domain/projects/sprint";
import type { SprintState } from "@/server/projects/sprints";

/** How the sprints are said. */

export const SPRINT_STATE: Record<SprintState, string> = {
  planned: "Por empezar",
  active: "En curso",
  done: "Terminado",
};
export const UNIT_NAME: Record<Unit, string> = {
  points: "Puntos de historia",
  packages: "Paquetes",
  minutes: "Esfuerzo",
};
export const pointsText = (value: number): string =>
  value === 1 ? t("1 punto") : t("{0} puntos", { 0: Math.round(value * 10) / 10 });
export const amount = (value: number, unit: Unit): string =>
  unit === "minutes"
    ? showMinutes(Math.round(value))
    : unit === "points"
      ? pointsText(value)
      : t("{0} paquetes", { 0: Math.round(value * 10) / 10 });

/** What a sprint is measured in, until somebody says another: what its packages have. */
export const unitOf = (figures: Figures): Unit =>
  figures.points ? "points" : figures.minutes ? "minutes" : "packages";
export const doneText = (figures: Figures, unit: Unit): string =>
  t("{0} de {1}", {
    0: unit === "minutes" ? showMinutes(doneOf(figures, unit)) : String(doneOf(figures, unit)),
    1: amount(scopeOf(figures, unit), unit),
  });
export const spanOf = (sprint: { startDate: string | null; endDate: string | null }): string =>
  sprint.startDate && sprint.endDate
    ? `${showDay(sprint.startDate)} – ${showDay(sprint.endDate)}`
    : sprint.startDate
      ? t("Desde el {0}", { 0: showDay(sprint.startDate) })
      : t("Sin fechas");
