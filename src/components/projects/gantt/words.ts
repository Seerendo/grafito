import { t } from "@/app/i18n";
import type { GanttOnPaper } from "@/app/projects/gantt-pdf";
import { dateText, tickText } from "./text";

/** What a drawing of the Gantt says, for paper and for a file. */
export const ganttWords = () => ({
  code: t("Código"),
  title: t("Título"),
  start: t("Comienzo"),
  finish: t("Fin"),
  today: t("Hoy"),
  critical: t("Crítico"),
  baseline: t("Línea base"),
  milestone: t("Hito"),
  blocked: t("Bloqueado"),
  done: t("Terminado"),
  tick: tickText,
  date: dateText,
});
export const paperWords = (): GanttOnPaper["words"] => ({
  ...ganttWords(),
  facts: { start: t("Comienzo"), finish: t("Fin"), days: t("Días"), progress: t("Avance") },
  fitted: t("Con esa escala harían falta demasiadas hojas: va todo a lo ancho de una."),
});
