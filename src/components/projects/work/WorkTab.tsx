import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { viewOf } from "@/app/projects/views";
import type { ReadProject } from "@/server/projects/projects";
import { WorkViews } from "../views/WorkViews";
import { NewPackage } from "./NewPackage";
import { WorkList } from "./WorkList";

/** The work of a project: one place, as a tree, a table, a board or in time; and its trash. */
export function WorkTab({
  project,
  me,
  onOpen,
}: {
  project: ReadProject;
  me: string;
  onOpen: (ref: string) => void;
}) {
  const [trash, setTrash] = useState(false);
  const [making, setMaking] = useState(false);
  const works = project.level >= 2;
  // What is inside each one, under it, until they choose otherwise.
  const first = useMemo(
    () =>
      viewOf(
        "table",
        { where: [{ field: "closed", op: "is", value: false }] },
        { columns: ["ref", "title", "statusId", "priorityId", "assigneeId", "due"], tree: true },
      ),
    [],
  );
  if (trash)
    return (
      <WorkList project={project} me={me} trash onBack={() => setTrash(false)} onOpen={onOpen} />
    );
  const create =
    works && !project.archived ? (
      <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
        <Plus className="size-4" />
        {t("Nuevo paquete")}
      </button>
    ) : null;
  return (
    <>
      <WorkViews
        place={`project ${project.id}`}
        projectId={project.id}
        manages={project.level === 3 && !project.archived}
        title={project.name}
        first={first}
        blank={{ text: t("Todavía no hay trabajo abierto en este proyecto.") }}
        create={
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {works ? (
              <button
                type="button"
                onClick={() => setTrash(true)}
                aria-label={t("Papelera")}
                title={t("Papelera")}
                className={PLAIN}
              >
                <Trash2 className="size-4" />
              </button>
            ) : null}
            {create}
          </div>
        }
        onOpen={onOpen}
      />
      {making ? (
        <NewPackage
          projectId={project.id}
          me={me}
          onClose={() => setMaking(false)}
          onMade={onOpen}
        />
      ) : null}
    </>
  );
}
