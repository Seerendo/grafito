import { t } from "@/app/i18n";
import type { ProjectProgress } from "@/server/projects/progress";
import { showTime } from "./look";

/** What the figure counted and what it leaves out. */
export function countedOf(read: ProjectProgress): string {
  const plural = (count: number, one: string, many: string) =>
    t(count === 1 ? one : many, { 0: count });
  if (read.method === "manual")
    return read.at === null
      ? t("nadie lo ha escrito todavía")
      : t("lo escribió {0} el {1}", { 0: read.by || t("Alguien"), 1: showTime(read.at) });
  if (read.method === "effort")
    return t("{0} de {1} paquetes tienen estimación", {
      0: read.counted,
      1: read.counted + read.missing,
    });
  if (read.method === "deliverables")
    return t("{0} de {1} entregables aprobados", { 0: read.finished, 1: read.counted });
  if (read.method === "weighted")
    return plural(read.counted, "{0} paquete con peso", "{0} paquetes con peso");
  return t("{0} de {1} tareas sin subtareas, terminadas", { 0: read.finished, 1: read.counted });
}
