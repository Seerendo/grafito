import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PRIMARY } from "@/app/projects/look";
import { QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { Sprint } from "@/server/projects/sprints";
import { sprintEnd, sprintSave } from "@/server/sprints.functions";
import { Labeled } from "../parts";
import { Actions, Alert } from "../setup/Bits";

export function SprintDialog({
  projectId,
  sprint,
  next,
  onClose,
  onSaved,
}: {
  projectId: string;
  sprint: Sprint | null;
  /** What is proposed for a new one. */
  next: { name: string; startDate: string; endDate: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState({
    name: sprint?.name ?? next.name,
    goal: sprint?.goal ?? "",
    startDate: sprint ? (sprint.startDate ?? "") : next.startDate,
    endDate: sprint ? (sprint.endDate ?? "") : next.endDate,
    capacity: sprint?.capacityPoints == null ? "" : String(sprint.capacityPoints),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (field: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft({ ...draft, [field]: event.target.value });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !draft.name.trim()) return;
    setBusy(true);
    const answer = await sprintSave({
      data: {
        projectId,
        ...(sprint ? { id: sprint.id, version: sprint.version } : {}),
        name: draft.name,
        goal: draft.goal,
        startDate: draft.startDate || null,
        endDate: draft.endDate || null,
        capacityPoints: draft.capacity.trim() ? Math.round(Number(draft.capacity)) : null,
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={sprint ? t("Editar sprint") : t("Nuevo sprint")} onClose={onClose} keepOpen>
      <form data-ui="sprint-form" onSubmit={(event) => void save(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            maxLength={60}
            value={draft.name}
            onChange={set("name")}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Objetivo: qué habrá al terminar")}>
          <textarea
            rows={3}
            maxLength={2000}
            value={draft.goal}
            onChange={set("goal")}
            className={AREA}
          />
        </Labeled>
        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label={t("Empieza")}>
            <input
              type="date"
              value={draft.startDate}
              onChange={set("startDate")}
              className={FIELD}
            />
          </Labeled>
          <Labeled label={t("Termina")}>
            <input type="date" value={draft.endDate} onChange={set("endDate")} className={FIELD} />
          </Labeled>
        </div>
        <Labeled label={t("Lo que cabe, en puntos (opcional)")}>
          <input
            type="number"
            min={0}
            max={100000}
            value={draft.capacity}
            onChange={set("capacity")}
            className={FIELD}
          />
        </Labeled>
        <p className="text-xs text-muted">
          {t(
            "Meter un paquete en un sprint no le cambia las fechas. Los puntos son del equipo: no se convierten en horas ni se cuentan por persona.",
          )}
        </p>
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

/** Ending one asks where what is open goes. */
export function EndDialog({
  sprint,
  planned,
  onClose,
  onDone,
}: {
  sprint: Sprint;
  planned: Sprint[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [to, setTo] = useState(planned[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { packages, packagesDone } = sprint.figures;
  const end = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await sprintEnd({
      data: { id: sprint.id, version: sprint.version, to: to || null },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(failed(answer).error);
    toast(t("Sprint terminado"));
    onDone();
  };
  return (
    <Modal title={t("¿Terminar {0}?", { 0: sprint.name })} onClose={onClose}>
      <form data-ui="sprint-end" onSubmit={(event) => void end(event)} className="grid gap-4">
        <p className="text-sm text-muted">
          {t(
            "Terminados: {0} de {1}. Lo terminado se queda en el sprint, y sus cifras ya no cambian.",
            {
              0: packagesDone,
              1: packages,
            },
          )}
        </p>
        {packages > packagesDone ? (
          <Labeled label={t("Lo que queda abierto va a")}>
            <Select value={to} onChange={setTo}>
              <option value="">{t("El backlog")}</option>
              {planned.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </Select>
          </Labeled>
        ) : null}
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {t("Terminar sprint")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}
