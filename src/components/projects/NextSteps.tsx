import { Check, ChevronRight, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import type { ReadProject } from "@/server/projects/projects";

const KEY = "grafito.projects.guide:";
const hidden = (id: string) => {
  try {
    return localStorage.getItem(KEY + id) === "1";
  } catch {
    return false;
  }
};

/** What is missing in a project that has begun, one thing after another, until all of it is there. */
export function NextSteps({
  project,
  onTab,
}: {
  project: ReadProject;
  onTab: (tab: string) => void;
}) {
  const [away, setAway] = useState(() => hidden(project.id));
  const { begun } = project;
  if (!begun || away || project.archived || project.template) return null;
  const steps = [
    {
      done: !!(project.description || project.goals || project.scope),
      tab: "ajustes:datos",
      name: t("Contar para qué es"),
      hint: t("Qué se busca y hasta dónde llega."),
    },
    {
      done: project.members.length > 1,
      tab: "participantes",
      name: t("Añadir a quien participa"),
      hint: t("Cada persona, con su papel en el proyecto."),
    },
    {
      done: begun.assigned,
      tab: "trabajo",
      name: t("Repartir el trabajo"),
      hint: t("En la tabla, pulsa la celda «Asignado» de cada paquete."),
    },
    {
      done: begun.calendar,
      tab: "ajustes:calendario",
      name: t("Decir qué días se trabaja"),
      hint: t("Sin eso no se calculan las fechas automáticas."),
    },
    {
      done: begun.dated,
      tab: "gantt",
      name: t("Poner fechas"),
      hint: t("En el Gantt, arrastra la barra o elige «Cambiar fechas»."),
    },
    {
      done: begun.linked,
      tab: "gantt",
      name: t("Decir qué va antes de qué"),
      hint: t("Une dos barras del Gantt, o hazlo en «Plan y avance» de un paquete."),
    },
  ];
  const left = steps.filter((step) => !step.done);
  if (!left.length) return null;
  return (
    <section
      data-ui="next-steps"
      aria-label={t("Lo siguiente")}
      className="rounded-xl border border-line bg-surface"
    >
      <div className="flex items-center gap-3 pl-4">
        <h2 className="text-base font-semibold">{t("Lo siguiente")}</h2>
        <p className="flex-1 text-sm text-muted">
          {t("{0} de {1} hechos", { 0: steps.length - left.length, 1: steps.length })}
        </p>
        <button
          type="button"
          aria-label={t("No mostrar más estos pasos")}
          title={t("No mostrar más estos pasos")}
          onClick={() => {
            try {
              localStorage.setItem(KEY + project.id, "1");
            } catch {
              // Without storage they come back with the page.
            }
            setAway(true);
          }}
          className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <X className="size-4" />
        </button>
      </div>
      <ol className="divide-y divide-line border-t border-line">
        {steps.map((step) => (
          <li key={step.name}>
            {step.done ? (
              <p className="flex min-h-11 items-center gap-3 px-4 text-sm text-muted">
                <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
                <span>
                  {step.name}
                  <span className="sr-only"> · {t("Hecho")}</span>
                </span>
              </p>
            ) : (
              <button
                type="button"
                onClick={() => onTab(step.tab)}
                className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-elevated"
              >
                <span
                  aria-hidden="true"
                  className="size-4 shrink-0 rounded-full border border-muted"
                />
                <span className="flex min-w-0 flex-1 flex-wrap gap-x-3">
                  <span className="font-medium">{step.name}</span>
                  <span className="text-muted">{step.hint}</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
