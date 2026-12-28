import { FolderKanban } from "lucide-react";
import { t } from "@/app/i18n";
import { PRIMARY } from "@/app/projects/look";

/** What every tab says while there is no project: nothing of theirs is drawn before, to go away. */
export function NoProjects({ create, onProjects }: { create: boolean; onProjects: () => void }) {
  return (
    <div
      data-ui="no-projects"
      className="mx-auto grid max-w-lg justify-items-center gap-3 px-6 py-16 text-center"
    >
      <FolderKanban aria-hidden="true" className="size-10 text-faint" />
      <h2 className="text-lg font-semibold">{t("Todavía no tienes ningún proyecto")}</h2>
      <p className="text-sm text-muted">
        {create
          ? t("Crea el primero: aquí saldrá su trabajo, su tiempo y sus relaciones.")
          : t("Cuando te añadan a uno, aquí saldrá su trabajo, su tiempo y sus relaciones.")}
      </p>
      {create ? (
        <button type="button" onClick={onProjects} className={PRIMARY}>
          {t("Ir a Proyectos")}
        </button>
      ) : null}
    </div>
  );
}
