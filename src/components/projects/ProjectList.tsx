import { FolderKanban, Plus, Settings } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { KINDS, PLAIN, PRIMARY, showDay, asTree } from "@/app/projects/look";
import { openProjectSettings } from "@/app/projects/settings";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { projectsList } from "@/server/projects.functions";
import type { ListedProject } from "@/server/projects/projects";
import { NewProject } from "./NewProject";
import { Dot } from "./parts";

type Which = "mine" | "all" | "archived" | "all-archived";

export function ProjectList({
  reach,
  templates,
  onOpen,
}: {
  reach: { create: boolean; all: boolean; configure: boolean };
  templates: boolean;
  onOpen: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [which, setWhich] = useState<Which>(reach.all ? "all" : "mine");
  const [found, setFound] = useState<{ projects: ListedProject[]; more: boolean } | null>(null);
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        const all = which === "all" || which === "all-archived";
        const archived = which === "archived" || which === "all-archived";
        void projectsList({ data: { query, all, archived, templates } })
          .catch(() => null)
          .then((answer) => {
            if (!live) return;
            if (answer?.ok) setFound(answer);
            setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
          });
      },
      query ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, which, templates]);
  const rows = useMemo(() => asTree(found?.projects ?? []), [found]);
  return (
    <div data-ui="project-list" className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar por nombre o código")}
          className="h-11 min-w-48 flex-1"
        />
        <Select
          label={t("Qué proyectos ver")}
          value={which}
          onChange={(value) => setWhich(value as Which)}
          className="w-full text-sm @lg:w-52"
        >
          {reach.all ? <option value="all">{t("Todos")}</option> : null}
          <option value="mine">{t("En los que participo")}</option>
          <option value="archived">{t("Archivados")}</option>
          {reach.all ? <option value="all-archived">{t("Todos los archivados")}</option> : null}
        </Select>
        {reach.configure ? (
          <button
            type="button"
            title={t("Tipos, campos, flujos y permisos, en Administración")}
            onClick={() => openProjectSettings("")}
            className={PLAIN}
          >
            <Settings className="size-4" />
            {t("Configurar proyectos")}
          </button>
        ) : null}
        {reach.create ? (
          <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
            <Plus className="size-4" />
            {templates ? t("Nueva plantilla") : t("Nuevo proyecto")}
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !found ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : rows.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {rows.map(({ project, depth }) => (
            <li key={project.id}>
              <button
                type="button"
                data-project={project.code}
                onClick={() => onOpen(project.id)}
                style={{ paddingLeft: `${1 + Math.min(depth, 6) * 1.25}rem` }}
                className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 py-3 pr-4 text-left text-sm hover:bg-elevated"
              >
                <span className="w-24 shrink-0 font-mono text-xs text-muted">{project.code}</span>
                <span className="min-w-40 flex-1">
                  <span className="block font-medium [overflow-wrap:anywhere]">{project.name}</span>
                  <span className="block text-xs text-muted">
                    {project.kind === "project" ? "" : `${t(KINDS[project.kind])} · `}
                    {project.orgName}
                    {project.leadName ? ` · ${project.leadName}` : ""}
                  </span>
                  {project.unmanaged ? (
                    <span className="block text-xs text-muted">
                      {t("Lo dirigen los administradores")}
                    </span>
                  ) : null}
                </span>
                {templates ? null : (
                  <>
                    <span className="w-32 shrink-0">
                      <Dot tag={project.state} />
                    </span>
                    <span className="hidden w-28 shrink-0 text-right text-muted tabular-nums @3xl:inline">
                      {showDay(project.endDate)}
                    </span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
          <FolderKanban aria-hidden="true" className="size-9 text-faint" />
          <p className="max-w-md text-sm text-muted">
            {query
              ? t("No hay ninguno con ese nombre o código.")
              : templates
                ? t(
                    "Una plantilla guarda los textos, los ajustes y los papeles de un proyecto, para empezar otros desde ella.",
                  )
                : which === "mine"
                  ? t("No participas en ningún proyecto todavía.")
                  : t("No hay ninguno.")}
          </p>
        </div>
      )}
      {found?.more ? (
        <p className="text-sm text-muted">{t("Hay más: escribe parte del nombre para verlos.")}</p>
      ) : null}
      {making ? (
        <NewProject template={templates} onClose={() => setMaking(false)} onMade={onOpen} />
      ) : null}
    </div>
  );
}
