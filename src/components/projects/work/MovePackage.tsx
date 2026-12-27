import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { packageMove } from "@/server/packages.functions";
import { projectsList } from "@/server/projects.functions";
import type { ListedProject } from "@/server/projects/projects";

/** Taking a package, with all inside it, to another project where one works. */
export function MovePackage({
  pkg,
  onClose,
  onMoved,
}: {
  pkg: { id: string; ref: string; projectId: string };
  onClose: () => void;
  onMoved: (moved: { ref: string; lost: string[] }) => void;
}) {
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<ListedProject[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        void projectsList({ data: { query } })
          .catch(() => null)
          .then((answer) => {
            if (!live || !answer?.ok) return;
            setProjects(
              answer.projects.filter((one) => one.level >= 2 && one.id !== pkg.projectId),
            );
          });
      },
      query ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, pkg.projectId]);
  const move = async (project: ListedProject) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const answer = await packageMove({ data: { id: pkg.id, projectId: project.id } }).catch(
      () => null,
    );
    setBusy(false);
    if (answer?.ok) onMoved(answer);
    else setError(answer?.error ?? "No se pudo completar.");
  };
  return (
    <Modal title={t("Mover {0} a otro proyecto", { 0: pkg.ref })} onClose={onClose}>
      <div data-ui="work-move" aria-busy={busy} className="grid gap-4">
        <p className="text-sm text-muted">
          {t(
            "Va con todo lo que tiene dentro y recibe otra referencia; la anterior sigue llevando a él.",
          )}
        </p>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar por nombre o código")}
          className="h-11"
        />
        {!projects ? (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        ) : projects.length ? (
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {projects.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void move(project)}
                  className="flex min-h-11 w-full flex-wrap items-center gap-x-3 px-3 py-2 text-left text-sm hover:bg-elevated disabled:opacity-50"
                >
                  <span className="font-mono text-xs text-muted">{project.code}</span>
                  <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{project.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t("No trabajas en ningún otro proyecto.")}</p>
        )}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <button type="button" onClick={onClose} className={`${PLAIN} justify-self-end`}>
          {t("Cancelar")}
        </button>
      </div>
    </Modal>
  );
}
