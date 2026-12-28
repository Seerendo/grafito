import type { Clock, SlaEvent } from "@/domain/desk/clock";

/** How the times of the service desk are said. */

export const CLOCK_NAME: Record<Clock, string> = {
  first: "Primera respuesta",
  solve: "Resolución",
};
export const SLA_EVENT: Record<SlaEvent, string> = {
  "first-warned": "Queda poco para la primera respuesta",
  "first-breached": "Pasa el plazo de la primera respuesta",
  "solve-warned": "Queda poco para resolverlo",
  "solve-breached": "Pasa el plazo para resolverlo",
};
