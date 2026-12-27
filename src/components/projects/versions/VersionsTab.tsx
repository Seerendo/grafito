import { Plus, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { VERSION_STATE } from "@/app/projects/setup";
import { datesText, progressText, warningsOf } from "@/app/projects/versions";
import { failed, localDay, useWorkNews } from "@/app/projects/work";
import type { ReadProject } from "@/server/projects/projects";
import { versionRoadmap } from "@/server/versions.functions";
import { Roadmap } from "./Roadmap";
import { VersionDialog } from "./VersionDialog";
import { VersionPage } from "./VersionPage";

type Found = Extract<Awaited<ReturnType<typeof versionRoadmap>>, { ok: true }>;

/** The versions of a project along time, and each one with what goes in it. */
export function VersionsTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await versionRoadmap({
      data: { projectId: project.id, today: localDay() },
    }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setFound(answer);
  }, [project.id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === project.id,
    () => void load(),
  );
  if (!found)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  if (open)
    return (
      <VersionPage
        key={open}
        projectId={project.id}
        id={open}
        people={found.people}
        onBack={() => {
          setOpen(null);
          void load();
        }}
        onOpen={onOpen}
      />
    );
  const { versions, method, may } = found;
  return (
    <div data-ui="versions" className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-base font-semibold">{t("Hoja de ruta")}</h2>
        {may ? (
          <button
            type="button"
            onClick={() => setMaking(true)}
            className={versions.length ? PLAIN : PRIMARY}
          >
            <Plus className="size-4" />
            {t("Nueva versión")}
          </button>
        ) : null}
      </div>
      {versions.length ? (
        <>
          <Roadmap versions={versions} method={method} onOpen={setOpen} />
          <ul className="grid gap-3 @3xl:grid-cols-2">
            {versions.map((version) => (
              <li
                key={version.id}
                data-version={version.id}
                className="grid content-start gap-2 rounded-xl border border-line bg-surface p-4 text-sm"
              >
                <button
                  type="button"
                  onClick={() => setOpen(version.id)}
                  className="min-h-6 justify-self-start text-left text-base font-semibold [overflow-wrap:anywhere] hover:underline"
                >
                  {version.name}
                </button>
                <p className="text-muted">
                  {t(VERSION_STATE[version.state])} · {datesText(version)}
                  {version.ownerName ? ` · ${version.ownerName}` : ""}
                </p>
                {version.progress.percent === null ? null : (
                  <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${version.progress.percent}%` }}
                    />
                  </div>
                )}
                <p className="text-muted">{progressText(version, method)}</p>
                {warningsOf(version).map((warning) => (
                  <p key={warning} className="flex items-center gap-2 text-danger">
                    <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
                    {warning}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-muted">
          {t("Todavía no hay ninguna. Una versión reúne lo que sale junto y para cuándo.")}
        </p>
      )}
      {making ? (
        <VersionDialog
          projectId={project.id}
          version={null}
          people={found.people}
          onClose={() => setMaking(false)}
          onSaved={() => {
            setMaking(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
