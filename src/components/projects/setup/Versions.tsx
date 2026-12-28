import { Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY, showDay } from "@/app/projects/look";
import { QUIET, SECTION, VERSION_STATE } from "@/app/projects/setup";
import { failed, tried, type Failure } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { ProjectVersion, VersionState } from "@/server/projects/versions";
import { versionRemove, versionSave, versionsList } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
import { Actions, Alert } from "./Bits";

type Draft = { id?: string; name: string; state: VersionState; dueDate: string };

const countText = (version: ProjectVersion) =>
  t("Paquetes: {0}; cerrados: {1} (de los que puedes ver)", {
    0: version.packages,
    1: version.closed,
  });

/** The versions of a project: in which one something was found, and in which one it will be. */
export function Versions({ projectId, locked }: { projectId: string; locked: boolean }) {
  const [versions, setVersions] = useState<ProjectVersion[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<ProjectVersion | null>(null);
  const load = useCallback(async () => {
    const answer = await versionsList({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setVersions(answer.versions);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <section data-ui="project-versions" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Versiones")}</h2>
        <button
          type="button"
          disabled={locked}
          onClick={() => setEditing({ name: "", state: "open", dueDate: "" })}
          className={PLAIN}
        >
          <Plus className="size-4" />
          {t("Nueva versión")}
        </button>
      </div>
      <Alert text={error} />
      {!versions ? (
        error ? null : (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        )
      ) : versions.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguna.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {versions.map((version) => (
            <li
              key={version.id}
              data-version={version.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="[overflow-wrap:anywhere]">
                  {version.name}
                  <span className="ml-2 text-xs text-muted">{t(VERSION_STATE[version.state])}</span>
                </p>
                <p className="text-xs text-muted">
                  {version.dueDate
                    ? t("Prevista para el {0}", { 0: showDay(version.dueDate) })
                    : t("Sin fecha prevista")}
                </p>
                <p className="text-xs text-muted">{countText(version)}</p>
              </div>
              <button
                type="button"
                disabled={locked}
                onClick={() =>
                  setEditing({
                    id: version.id,
                    name: version.name,
                    state: version.state,
                    dueDate: version.dueDate ?? "",
                  })
                }
                aria-label={t("Editar {0}", { 0: version.name })}
                className={QUIET}
              >
                <Pencil className="size-4" />
                <span className="hidden @xl:inline">{t("Editar")}</span>
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() => setRemoving(version)}
                aria-label={t("Quitar {0}", { 0: version.name })}
                className={QUIET}
              >
                <Trash2 className="size-4" />
                <span className="hidden @xl:inline">{t("Quitar")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <VersionDialog
          projectId={projectId}
          draft={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      ) : null}
      {removing ? (
        <Sure
          title={t("¿Quitar la versión {0}?", { 0: removing.name })}
          text={t("Solo se quita si ningún paquete la usa; si la usan, ciérrala.")}
          action={t("Quitar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await tried(versionRemove({ data: { projectId, id: removing.id } }));
            setRemoving(null);
            await load();
          }}
        />
      ) : null}
    </section>
  );
}

function VersionDialog({
  projectId,
  draft,
  onClose,
  onSaved,
}: {
  projectId: string;
  draft: Draft;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [next, setNext] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !next.name.trim()) return;
    setBusy(true);
    const answer = await versionSave({
      data: { ...next, projectId, dueDate: next.dueDate || null },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) await onSaved();
    else setFailure(failed(answer));
  };
  return (
    <Modal title={draft.id ? t("Editar versión") : t("Nueva versión")} onClose={onClose} keepOpen>
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            value={next.name}
            maxLength={60}
            autoFocus
            onChange={(event) => setNext({ ...next, name: event.target.value })}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Fecha prevista")}>
          <input
            type="date"
            value={next.dueDate}
            onChange={(event) => setNext({ ...next, dueDate: event.target.value })}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Estado")}>
          <Select
            value={next.state}
            onChange={(state) => setNext({ ...next, state: state as VersionState })}
          >
            {Object.entries(VERSION_STATE).map(([state, label]) => (
              <option key={state} value={state}>
                {t(label)}
              </option>
            ))}
          </Select>
        </Labeled>
        <Alert text={failure?.error ?? ""} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !next.name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
