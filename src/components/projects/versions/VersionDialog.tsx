import { FileText } from "lucide-react";
import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { QUIET, VERSION_STATE } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { ProjectVersion, VersionState } from "@/server/projects/versions";
import { versionNotesDraft, versionWrite } from "@/server/versions.functions";
import { Labeled } from "../parts";
import { Actions, Alert } from "../setup/Bits";

/** Everything about a version. Its notes may start from what was finished, and are only proposed. */
export function VersionDialog({
  projectId,
  version,
  people,
  onClose,
  onSaved,
}: {
  projectId: string;
  version: (ProjectVersion & { notes: string }) | null;
  people: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [draft, setDraft] = useState({
    name: version?.name ?? "",
    state: version?.state ?? ("open" as VersionState),
    description: version?.description ?? "",
    startDate: version?.startDate ?? "",
    dueDate: version?.dueDate ?? "",
    ownerId: version?.ownerId ?? "",
    notes: version?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [left, setLeft] = useState("");
  const set = (field: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft({ ...draft, [field]: event.target.value });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !draft.name.trim()) return;
    setBusy(true);
    const answer = await versionWrite({
      data: {
        ...draft,
        projectId,
        ...(version ? { id: version.id, version: version.version } : {}),
        startDate: draft.startDate || null,
        dueDate: draft.dueDate || null,
        ownerId: draft.ownerId || null,
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(failed(answer).error);
    if (answer.open)
      toast(t("Publicada con {0} paquetes sin terminar: siguen en ella.", { 0: answer.open }));
    onSaved(answer.id);
  };
  const propose = async () => {
    if (!version || busy) return;
    setBusy(true);
    const answer = await versionNotesDraft({
      data: {
        projectId,
        id: version.id,
        headings: {
          features: t("Novedades"),
          fixes: t("Errores corregidos"),
          others: t("Otros cambios"),
        },
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(failed(answer).error);
    setError("");
    setLeft(
      [
        answer.markdown ? "" : t("No hay nada terminado que contar."),
        answer.left
          ? t("Fuera quedan {0}: son reservados o de una clasificación más alta.", {
              0: answer.left,
            })
          : "",
        answer.more ? t("Hay más paquetes de los que caben.") : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    // Under what was written: nothing is lost.
    if (answer.markdown)
      setDraft((now) => ({
        ...now,
        notes: now.notes.trim() ? `${now.notes.trim()}\n\n${answer.markdown}` : answer.markdown,
      }));
  };
  const owned =
    version?.ownerId && !people.some((one) => one.id === version.ownerId)
      ? [{ id: version.ownerId, name: version.ownerName }, ...people]
      : people;
  return (
    <Modal
      title={version ? t("Editar versión") : t("Nueva versión")}
      onClose={onClose}
      keepOpen
      wide
    >
      <form data-ui="version-form" onSubmit={(event) => void save(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            maxLength={60}
            value={draft.name}
            onChange={set("name")}
            className={FIELD}
          />
        </Labeled>
        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label={t("Empieza (opcional)")}>
            <input
              type="date"
              value={draft.startDate}
              onChange={set("startDate")}
              className={FIELD}
            />
          </Labeled>
          <Labeled label={t("Fecha prevista")}>
            <input type="date" value={draft.dueDate} onChange={set("dueDate")} className={FIELD} />
          </Labeled>
          <Labeled label={t("Estado")}>
            <Select
              value={draft.state}
              onChange={(state) => setDraft({ ...draft, state: state as VersionState })}
            >
              {Object.entries(VERSION_STATE).map(([state, label]) => (
                <option key={state} value={state}>
                  {t(label)}
                </option>
              ))}
            </Select>
          </Labeled>
          <Labeled label={t("Responsable")}>
            <Select value={draft.ownerId} onChange={(ownerId) => setDraft({ ...draft, ownerId })}>
              <option value="">{t("Nadie")}</option>
              {owned.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </Select>
          </Labeled>
        </div>
        <Labeled label={t("Descripción")}>
          <textarea
            rows={3}
            maxLength={50_000}
            value={draft.description}
            onChange={set("description")}
            className={AREA}
          />
        </Labeled>
        <Labeled label={t("Notas de la versión: las lee todo el que ve el proyecto")}>
          <textarea
            rows={6}
            maxLength={50_000}
            value={draft.notes}
            onChange={set("notes")}
            className={AREA}
          />
        </Labeled>
        {version ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void propose()}
            className={`${PLAIN} justify-self-start`}
          >
            <FileText className="size-4" />
            {t("Proponer con lo terminado")}
          </button>
        ) : null}
        {left ? (
          <p role="status" className="text-sm text-muted">
            {left}
          </p>
        ) : null}
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !draft.name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
