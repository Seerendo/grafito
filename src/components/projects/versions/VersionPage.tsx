import { ArrowLeft, FileText, Pencil, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";
import { VERSION_STATE } from "@/app/projects/setup";
import { datesText, GROUP_NAME, progressText, warningsOf } from "@/app/projects/versions";
import { failed, iconOf, localDay, useWorkNews } from "@/app/projects/work";
import { RELEASE_GROUPS } from "@/domain/projects/releases";
import type { ReadVersion } from "@/server/projects/versions";
import { versionRead } from "@/server/versions.functions";
import { Dot } from "../parts";
import { Prose, Section } from "../work/PackageParts";
import { VersionDialog } from "./VersionDialog";

const LIST = "divide-y divide-line rounded-xl border border-line bg-surface text-sm";

/** One version: what goes in it by kind, the documents of that, and its notes. */
export function VersionPage({
  projectId,
  id,
  people,
  onBack,
  onOpen,
}: {
  projectId: string;
  id: string;
  people: { id: string; name: string }[];
  onBack: () => void;
  onOpen: (ref: string) => void;
}) {
  const [read, setRead] = useState<ReadVersion | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const load = useCallback(async () => {
    const answer = await versionRead({ data: { projectId, id, today: localDay() } }).catch(
      () => null,
    );
    setError(answer?.ok ? "" : failed(answer).error);
    if (answer?.ok) setRead(answer.read);
  }, [projectId, id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === projectId,
    () => void load(),
  );
  const back = (
    <button type="button" onClick={onBack} className={PLAIN}>
      <ArrowLeft className="size-4" />
      {t("Todas las versiones")}
    </button>
  );
  if (!read)
    return (
      <div className="grid justify-items-start gap-4">
        {back}
        <p role={error ? "alert" : "status"} className="text-sm text-muted">
          {error ? t(error) : t("Cargando…")}
        </p>
      </div>
    );
  const { version, groups, documents } = read;
  const filled = RELEASE_GROUPS.filter((group) => groups[group].length);
  return (
    <div data-ui="version" className="mx-auto grid w-full max-w-4xl gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        {read.may ? (
          <button type="button" onClick={() => setEditing(true)} className={PLAIN}>
            <Pencil className="size-4" />
            {t("Editar")}
          </button>
        ) : null}
      </div>
      <header className="grid gap-1 text-sm">
        <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{version.name}</h2>
        <p className="text-muted">
          {t(VERSION_STATE[version.state])} · {datesText(version)}
          {version.ownerName ? ` · ${t("Responsable: {0}", { 0: version.ownerName })}` : ""}
        </p>
        <p className="text-muted">{progressText(version, read.method)}</p>
        {warningsOf(version).map((warning) => (
          <p key={warning} className="flex items-center gap-2 text-danger">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            {warning}
          </p>
        ))}
      </header>
      {version.description ? <Prose source={version.description} title={version.name} /> : null}
      {version.notes ? (
        <Section title={t("Notas de la versión")}>
          <div data-ui="version-notes" className="rounded-xl border border-line bg-surface p-4">
            <Prose source={version.notes} title={t("Notas de la versión")} />
          </div>
        </Section>
      ) : null}
      {filled.map((group) => (
        <Section key={group} title={`${t(GROUP_NAME[group])} (${groups[group].length})`}>
          <ul data-group={group} className={LIST}>
            {groups[group].map((item) => {
              const Icon = iconOf(item.type.icon);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(item.ref)}
                    className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left hover:bg-elevated"
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    <span className="font-mono text-xs text-muted">{item.ref}</span>
                    <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{item.title}</span>
                    <Dot tag={item.status} />
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      ))}
      {filled.length ? null : (
        <p className="text-sm text-muted">
          {t(
            "No hay ningún paquete previsto para ella. Se dice en cada paquete, en «Previsto para».",
          )}
        </p>
      )}
      {read.cancelled || read.more ? (
        <p className="text-sm text-muted">
          {read.cancelled ? t("Cancelados, que no se muestran: {0}.", { 0: read.cancelled }) : ""}{" "}
          {read.more ? t("Hay más paquetes de los que caben.") : ""}
        </p>
      ) : null}
      {documents.length ? (
        <Section title={t("Documentos")}>
          <ul className={LIST}>
            {documents.map((document) => (
              <li key={document.id}>
                <button
                  type="button"
                  onClick={() => onOpen(document.packageRef)}
                  className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left hover:bg-elevated"
                >
                  <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {document.view.title}
                  </span>
                  <span className="text-xs text-muted">
                    {t("en {0}", { 0: document.packageRef })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {editing ? (
        <VersionDialog
          projectId={projectId}
          version={version}
          people={people}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
