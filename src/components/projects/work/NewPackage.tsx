import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { packageCreate, packageForm } from "@/server/packages.functions";
import type { PackageType } from "@/server/projects/packages";
import { projectPeople } from "@/server/projects.functions";
import { Labeled } from "../parts";

type Choice = { id: string; kind: string; name: string };

/** Making a work package: its type and title are enough, the rest can wait. */
export function NewPackage({
  projectId,
  parent,
  onClose,
  onMade,
}: {
  projectId: string;
  /** Made inside this one. */
  parent?: { id: string; ref: string; title: string } | null;
  onClose: () => void;
  onMade: (ref: string) => void;
}) {
  const [types, setTypes] = useState<PackageType[]>([]);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priorityId, setPriorityId] = useState("");
  const [severityId, setSeverityId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void packageForm({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return setError(answer?.error ?? "No se pudo completar.");
        setTypes(answer.types);
        setChoices(answer.choices);
        setTypeId((before) => before || (answer.types[0]?.id ?? ""));
      });
    void projectPeople({ data: { id: projectId } })
      .catch(() => null)
      .then((answer) => answer?.ok && setPeople(answer.people));
  }, [projectId]);
  const type = types.find((one) => one.id === typeId);
  const milestone = type?.planning === "milestone";

  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const orNull = (value: string) => value || null;
    const answer = await packageCreate({
      data: {
        projectId,
        typeId,
        title,
        description,
        parentId: parent?.id ?? null,
        priorityId: orNull(priorityId),
        severityId: type?.issue ? orNull(severityId) : null,
        assigneeId: orNull(assigneeId),
        startDate: milestone ? orNull(endDate) : orNull(startDate),
        endDate: orNull(endDate),
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onMade(answer.ref);
    else setError(answer?.error ?? "No se pudo completar.");
  };
  const options = (kind: string) =>
    choices
      .filter((one) => one.kind === kind)
      .map((one) => (
        <option key={one.id} value={one.id}>
          {t(one.name)}
        </option>
      ));
  return (
    <Modal
      title={parent ? t("Nuevo paquete en {0}", { 0: parent.ref }) : t("Nuevo paquete")}
      onClose={onClose}
      keepOpen
    >
      <form onSubmit={(event) => void make(event)} data-ui="work-new" className="grid gap-4">
        <Labeled label={t("Tipo")}>
          <Select value={typeId} onChange={setTypeId}>
            {types.map((one) => (
              <option key={one.id} value={one.id}>
                {t(one.name)}
              </option>
            ))}
          </Select>
        </Labeled>
        <Labeled label={t("Título")}>
          <input
            autoFocus
            required
            value={title}
            maxLength={300}
            onChange={(event) => setTitle(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <details>
          <summary className="flex h-11 cursor-pointer items-center text-sm text-muted hover:text-fg">
            {t("Más datos")}
          </summary>
          <div className="grid gap-4 pt-2">
            <Labeled label={t("Descripción")}>
              <textarea
                value={description}
                maxLength={50_000}
                onChange={(event) => setDescription(event.target.value)}
                className={AREA}
              />
            </Labeled>
            <div className="grid gap-4 @md:grid-cols-2">
              <Labeled label={t("Prioridad")}>
                <Select value={priorityId} onChange={setPriorityId}>
                  <option value="">{t("Sin prioridad")}</option>
                  {options("priority")}
                </Select>
              </Labeled>
              {type?.issue ? (
                <Labeled label={t("Gravedad")}>
                  <Select value={severityId} onChange={setSeverityId}>
                    <option value="">{t("Sin gravedad")}</option>
                    {options("severity")}
                  </Select>
                </Labeled>
              ) : null}
              <Labeled label={t("Asignado")}>
                <Select value={assigneeId} onChange={setAssigneeId}>
                  <option value="">{t("Nadie")}</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </Labeled>
              {milestone ? (
                <Labeled label={t("Fecha")}>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                    className={FIELD}
                  />
                </Labeled>
              ) : (
                <>
                  <Labeled label={t("Empieza")}>
                    <input
                      type="date"
                      value={startDate}
                      max={endDate || undefined}
                      onChange={(event) => setStartDate(event.target.value)}
                      className={FIELD}
                    />
                  </Labeled>
                  <Labeled label={t("Termina")}>
                    <input
                      type="date"
                      value={endDate}
                      min={startDate || undefined}
                      onChange={(event) => setEndDate(event.target.value)}
                      className={FIELD}
                    />
                  </Labeled>
                </>
              )}
            </div>
          </div>
        </details>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !title.trim() || !typeId} className={PRIMARY}>
            {t("Crear")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
