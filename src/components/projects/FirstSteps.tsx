import {
  CalendarDays,
  ChevronRight,
  Download,
  Plus,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { t } from "@/app/i18n";
import { PRIMARY } from "@/app/projects/look";
import type { ReadProject } from "@/server/projects/projects";

/** Where a project with nothing in it starts: only what who looks may do. */
export function FirstSteps({
  project,
  onCreate,
  onTab,
}: {
  project: ReadProject;
  onCreate: () => void;
  onTab: (tab: string) => void;
}) {
  const works = project.level >= 2 && !project.archived;
  const steps: { tab: string; icon: LucideIcon; name: string; hint: string }[] =
    project.level === 3 && !project.archived
      ? [
          {
            tab: "participantes",
            icon: UserPlus,
            name: t("Añadir a quien participa"),
            hint: t("Cada persona, con su papel en el proyecto."),
          },
          {
            tab: "ajustes:calendario",
            icon: CalendarDays,
            name: t("Decir qué días se trabaja"),
            hint: t("Sin eso no se calculan las fechas automáticas."),
          },
          {
            tab: "importar",
            icon: Download,
            name: t("Traer trabajo de otro sitio"),
            hint: t("Desde una hoja de cálculo o desde otro programa."),
          },
        ]
      : [];
  return (
    <section
      data-ui="first-steps"
      className="grid gap-4 rounded-xl border border-line bg-surface p-4"
    >
      <div>
        <h2 className="text-base font-semibold">
          {works ? t("Primeros pasos") : t("Sin trabajo todavía")}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {works
            ? t(
                "El trabajo se apunta en paquetes: cada uno es una tarea, una incidencia u otra cosa por hacer.",
              )
            : project.archived
              ? t("Se archivó sin ningún paquete de trabajo.")
              : t("Lo crean quienes trabajan en el proyecto.")}
        </p>
      </div>
      {works ? (
        <button type="button" onClick={onCreate} className={`${PRIMARY} justify-self-start`}>
          <Plus aria-hidden="true" className="size-4" />
          {t("Crear la primera tarea o incidencia")}
        </button>
      ) : null}
      {steps.length ? (
        <ul className="grid gap-2 @3xl:grid-cols-3">
          {steps.map(({ tab, icon: Icon, name, hint }) => (
            <li key={tab}>
              <button
                type="button"
                onClick={() => onTab(tab)}
                className="flex h-full w-full items-start gap-3 rounded-lg border border-line p-3 text-left text-sm hover:bg-elevated"
              >
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-medium">{name}</span>
                  <span className="text-xs text-muted">{hint}</span>
                </span>
                <ChevronRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
