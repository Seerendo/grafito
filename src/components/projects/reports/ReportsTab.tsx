import { t } from "@/app/i18n";
import type { ReadProject } from "@/server/projects/projects";
import { PaperBoard } from "./PaperBoard";
import { ReportBoard } from "./ReportBoard";

/** The reports of a project: a table to look at and to change, or a PDF designed with its parts. */
export function ReportsTab({
  project,
  paper,
  onPaper,
  onOpen,
}: {
  project: ReadProject;
  paper: boolean;
  onPaper: (paper: boolean) => void;
  onOpen: (ref: string) => void;
}) {
  const manages = project.level === 3 && !project.archived;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 @4xl:h-full @4xl:grid-rows-[auto_minmax(0,1fr)]">
      <div role="group" aria-label={t("Qué informe")} className="flex gap-2">
        {[
          { on: !paper, name: t("Tablas y cifras"), go: () => onPaper(false) },
          { on: paper, name: t("Diseñar un PDF"), go: () => onPaper(true) },
        ].map(({ on, name, go }) => (
          <button
            key={name}
            type="button"
            aria-pressed={on}
            onClick={go}
            className={`min-h-11 rounded-md border px-4 text-sm ${
              on ? "border-accent font-medium text-fg" : "border-line text-muted hover:text-fg"
            }`}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="min-w-0 @4xl:min-h-0">
        {paper ? (
          <PaperBoard key={project.id} project={project} manages={manages} />
        ) : (
          <ReportBoard
            place={`project ${project.id}`}
            projectId={project.id}
            manages={manages}
            title={project.name}
            onOpen={onOpen}
          />
        )}
      </div>
    </div>
  );
}
