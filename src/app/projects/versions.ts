import { t } from "@/app/i18n";
import { METHOD_NAME, showDay } from "@/app/projects/look";
import { versionMethod, type ReleaseGroup } from "@/domain/projects/releases";
import type { Method } from "@/server/projects/progress";
import type { ProjectVersion } from "@/server/projects/versions";

/** How the versions are said. */

export const GROUP_NAME: Record<ReleaseGroup, string> = {
  planned: "Previsto, sin terminar",
  pending: "Errores pendientes",
  fixed: "Errores corregidos",
  done: "Terminado",
  requirements: "Requerimientos",
  deliverables: "Entregables",
  milestones: "Hitos",
};

/** «62 % · por paquetes · 8 contados»; with nothing to count, that. */
export const progressText = ({ progress }: ProjectVersion, method: Method): string =>
  progress.percent === null
    ? t("Avance no disponible")
    : t("{0} % · {1} · {2} contados", {
        0: progress.percent,
        1: t(METHOD_NAME[versionMethod(method)]),
        2: progress.counted,
      });

export const datesText = (version: Pick<ProjectVersion, "startDate" | "dueDate">): string =>
  version.dueDate
    ? version.startDate
      ? `${showDay(version.startDate)} – ${showDay(version.dueDate)}`
      : t("Prevista para el {0}", { 0: showDay(version.dueDate) })
    : t("Sin fecha prevista");

/** What has to be looked at, in words. */
export const warningsOf = (version: ProjectVersion): string[] => [
  ...(version.late ? [t("Ya pasó su fecha prevista.")] : []),
  ...(version.finishesAfter
    ? [
        version.finishesAfter === 1
          ? t("1 paquete termina después de esa fecha.")
          : t("{0} paquetes terminan después de esa fecha.", { 0: version.finishesAfter }),
      ]
    : []),
];
