import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { importOpenProject } from "@/server/imports.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Check } from "../setup/Bits";

/** Which project of which OpenProject, and with whose key. */
export function ServerDialog({
  projectId,
  onClose,
  onDone,
}: {
  projectId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [project, setProject] = useState("");
  const [inside, setInside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await importOpenProject({
      data: { projectId, url, key, project, allowPrivate: inside },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={t("Un proyecto de OpenProject")} onClose={onClose} keepOpen>
      <form data-ui="import-server" onSubmit={(event) => void send(event)} className="grid gap-4">
        <p className="text-sm text-muted">
          {t(
            "Solo se lee: allí no se cambia nada. Llega lo que vea la persona de la clave, sin subproyectos.",
          )}
        </p>
        <Labeled label={t("Dirección del servidor")}>
          <input
            autoFocus
            required
            type="url"
            value={url}
            maxLength={500}
            placeholder="https://proyectos.ejemplo.org"
            onChange={(event) => setUrl(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Identificador del proyecto, o su dirección")}>
          <input
            required
            value={project}
            maxLength={500}
            spellCheck={false}
            onChange={(event) => setProject(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Clave de la API")}>
          <input
            required
            type="password"
            autoComplete="off"
            value={key}
            maxLength={500}
            onChange={(event) => setKey(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <p className="text-xs text-muted">
          {t(
            "La creas en OpenProject, en Mi cuenta → Tokens de acceso. Aquí se guarda cifrada y se borra al terminar.",
          )}
        </p>
        <Check
          label={t("Está en la red interna")}
          checked={inside}
          onChange={setInside}
          hint={t("Solo lo permite quien configura los proyectos.")}
        />
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? t("Comprobando…") : t("Leer")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
