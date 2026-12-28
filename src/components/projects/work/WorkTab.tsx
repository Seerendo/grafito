import { Plus } from "lucide-react";
import { useMemo, useState, type ComponentProps } from "react";
import { t } from "@/app/i18n";
import { PRIMARY } from "@/app/projects/look";
import { viewOf } from "@/app/projects/views";
import type { ReadProject } from "@/server/projects/projects";
import { WorkViews } from "../views/WorkViews";
import { NewPackage } from "./NewPackage";
import { WorkList } from "./WorkList";

/** The work of a project: one place, as a tree, a table, a board or in time; and its trash. */
export function WorkTab({
  project,
  me,
  board = false,
  side,
  onReport,
  onOpen,
}: {
  project: ReadProject;
  me: string;
  /** As a board, in a place of its own. */
  board?: boolean;
  side: ComponentProps<typeof WorkViews>["side"];
  onReport: () => void;
  onOpen: (ref: string) => void;
}) {
  const [trash, setTrash] = useState(false);
  const [making, setMaking] = useState(false);
  const works = project.level >= 2;
  // What is inside each one, under it, until they choose otherwise.
  const first = useMemo(
    () =>
      board
        ? viewOf("board", {}, { group: "statusId" })
        : viewOf(
            "table",
            { where: [{ field: "closed", op: "is", value: false }] },
            {
              columns: [
                "ref",
                "title",
                "typeId",
                "statusId",
                "assigneeId",
                "priorityId",
                "due",
                "progress",
              ],
              tree: true,
            },
          ),
    [board],
  );
  if (trash)
    return (
      <WorkList project={project} me={me} trash onBack={() => setTrash(false)} onOpen={onOpen} />
    );
  const create =
    works && !project.archived ? (
      <button
        type="button"
        onClick={() => setMaking(true)}
        aria-label={t("Nuevo paquete")}
        title={t("Crear una tarea, una incidencia u otro trabajo")}
        className={`${PRIMARY} ml-auto`}
      >
        <Plus className="size-4" />
        <span className="hidden @sm:inline">{t("Nuevo paquete")}</span>
      </button>
    ) : null;
  return (
    <>
      <WorkViews
        place={`${board ? "board" : "project"} ${project.id}`}
        side={side}
        only={board ? "board" : undefined}
        projectId={project.id}
        manages={project.level === 3 && !project.archived}
        title={project.name}
        first={first}
        blank={{ text: t("Todavía no hay trabajo abierto en este proyecto.") }}
        create={create}
        adds={create !== null}
        onReport={onReport}
        also={
          works ? [{ label: t("Papelera de paquetes"), onClick: () => setTrash(true) }] : undefined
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
