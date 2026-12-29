import { ChevronDown, Lock } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  failed,
  fieldName,
  fieldOf,
  labelOf,
  localDay,
  useSecretCheck,
  type Failure,
} from "@/app/projects/work";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import {
  isEmpty,
  nameOf,
  shownFields,
  withDefaults,
  type FieldValue,
  type FieldValues,
  type FormField,
} from "@/domain/projects/fields";
import { packageCreate, packageForm } from "@/server/packages.functions";
import type { packageChoices } from "@/server/projects/package-parts";
import { projectPeople } from "@/server/projects.functions";
import { Labeled } from "../parts";
import { FieldInput } from "./CustomFields";

type Form = Awaited<ReturnType<typeof packageChoices>>;
type Values = Record<string, FieldValue | null>;
const COLUMNS = "grid gap-4 @md:grid-cols-2";

/** Making a work package: its type and title are enough, the rest can wait. */
export function NewPackage({
  projectId,
  me,
  parent,
  issues = false,
  initial,
  onClose,
  onMade,
}: {
  projectId: string;
  me: string;
  /** Made inside this one. */
  parent?: { id: string; ref: string; title: string } | null;
  /** Only the types of the tracker. */
  issues?: boolean;
  /** What it starts with, when it comes from something already written. */
  initial?: { title: string; description: string };
  onClose: () => void;
  onMade: (ref: string) => void;
}) {
  const [form, setForm] = useState<Form | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [priorityId, setPriorityId] = useState("");
  const [severityId, setSeverityId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [foundVersionId, setFoundVersionId] = useState("");
  const [targetVersionId, setTargetVersionId] = useState("");
  const [reserved, setReserved] = useState(false);
  const [values, setValues] = useState<Values>({});
  const [trouble, setTrouble] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const secret = useSecretCheck();
  const formId = useId();
  const types = (form?.types ?? []).filter((one) => one.creates && (!issues || one.issue));
  const type = types.find((one) => one.id === typeId);
  const milestone = type?.planning === "milestone";
  const backwards = !milestone && !!startDate && !!endDate && endDate < startDate;

  /** Another type: its template, if what is written is empty or another one's; its defaults. */
  const choose = (id: string, all = types) => {
    const next = all.find((one) => one.id === id);
    setTypeId(id);
    if (!next) return;
    setDescription((now) =>
      !now.trim() || all.some((one) => one.template && one.template === now) ? next.template : now,
    );
    const now = { today: localDay(), now: new Date().toISOString(), me };
    const defaults = withDefaults(next.form, { fields: {} }, now).fields as Values;
    // What was written in a field that this type also has, stays.
    setValues((before) => ({
      ...defaults,
      ...Object.fromEntries(
        next.form.flatMap(({ field }) =>
          isEmpty(before[field.id]) ? [] : [[field.id, before[field.id]!]],
        ),
      ),
    }));
  };
  useEffect(() => {
    void packageForm({ data: { projectId } })
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok) return setTrouble(failed(answer));
        setForm(answer);
        const usable = answer.types.filter((one) => one.creates && (!issues || one.issue));
        if (usable[0]) choose(usable[0].id, usable);
      });
    void projectPeople({ data: { id: projectId } })
      .catch(() => null)
      .then((answer) => answer?.ok && setPeople(answer.people));
    // Read once per project; `choose` only sets state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, issues]);

  const orNull = (value: string) => value || null;
  const columns = {
    title,
    description,
    priority_id: orNull(priorityId),
    severity_id: type?.issue ? orNull(severityId) : null,
    assignee_id: orNull(assigneeId),
    start_date: milestone ? orNull(endDate) : orNull(startDate),
    end_date: orNull(endDate),
    found_version_id: type?.issue ? orNull(foundVersionId) : null,
    target_version_id: orNull(targetVersionId),
    parent_id: parent?.id ?? null,
  };
  const filled = Object.fromEntries(
    Object.entries(values).flatMap(([id, value]) => (isEmpty(value) ? [] : [[id, value!]])),
  ) as FieldValues;
  const shown = type ? shownFields(type.form, { columns, fields: filled }) : [];
  const errorOf = (name: string) =>
    trouble?.fields
      .filter((one) => one.field === name || fieldOf(one.field) === name)
      .map((one) => t(one.message, one.vars))
      .join(" ") ?? "";
  const said = (name: string): ReactNode =>
    errorOf(name) ? (
      <span role="alert" className="text-xs text-danger">
        {errorOf(name)}
      </span>
    ) : null;
  /** Those not shown beside a field, with its name. */
  const elsewhere =
    trouble?.fields.filter(
      (one) =>
        !["title", "description", "severityId", "priorityId", "assigneeId"].includes(
          fieldOf(one.field),
        ) && !shown.some((item) => nameOf(item.field.id) === one.field),
    ) ?? [];

  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !type || !title.trim()) return;
    if (backwards) return setMore(true);
    if (!(await secret.check([title, description], "save"))) return;
    setBusy(true);
    setTrouble(null);
    const fields = Object.fromEntries(
      shown.flatMap(({ field }) =>
        Object.hasOwn(filled, field.id) ? [[field.id, filled[field.id]]] : [],
      ),
    );
    const answer = await packageCreate({
      data: {
        projectId,
        typeId,
        title,
        description,
        today: localDay(),
        parentId: parent?.id ?? null,
        priorityId: columns.priority_id,
        severityId: columns.severity_id,
        assigneeId: columns.assignee_id,
        startDate: columns.start_date,
        endDate: columns.end_date,
        foundVersionId: columns.found_version_id,
        targetVersionId: columns.target_version_id,
        reserved,
        fields,
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) return onMade(answer.ref);
    const failure = failed(answer);
    setTrouble(failure);
    // What is wrong in a field folded under «Más datos» is shown.
    const outside = new Set([
      "title",
      ...shown.filter((item) => item.required).map((item) => nameOf(item.field.id)),
    ]);
    if (failure.fields.some((one) => !outside.has(one.field))) setMore(true);
  };
  const options = (kind: string) =>
    form?.choices
      .filter((one) => one.kind === kind)
      .map((one) => (
        <option key={one.id} value={one.id}>
          {t(one.name)}
        </option>
      ));
  const versions = form?.versions.filter((one) => one.state !== "closed") ?? [];
  const lists = { people, teams: form?.teams ?? [], me };
  const input = (item: FormField) => (
    <FieldInput
      key={item.field.id}
      field={item.field}
      label={fieldName(item)}
      value={values[item.field.id] ?? null}
      lists={lists}
      error={errorOf(nameOf(item.field.id))}
      onChange={(value) => setValues((before) => ({ ...before, [item.field.id]: value }))}
    />
  );
  const version = (label: string, value: string, set: (value: string) => void) => (
    <Labeled label={label}>
      <Select value={value} onChange={set}>
        <option value="">{t("Ninguna")}</option>
        {versions.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </Select>
    </Labeled>
  );
  return (
    <Modal
      title={parent ? t("Nuevo paquete en {0}", { 0: parent.ref }) : t("Nuevo paquete")}
      onClose={onClose}
      keepOpen
      wide
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            form={formId}
            disabled={busy || !title.trim() || !typeId}
            className={PRIMARY}
          >
            {t("Crear")}
          </button>
        </div>
      }
    >
      {/* Its faults are said by the page, in the person's language, and not by the browser. */}
      <form
        id={formId}
        noValidate
        onSubmit={(event) => void make(event)}
        data-ui="work-new"
        className="@container grid grid-cols-1 gap-4"
      >
        {types.length ? (
          <p className="text-sm text-muted">
            {t("Un paquete es algo por hacer. Aquí puede ser: {0}.", {
              0: types.map((one) => t(one.name)).join(", "),
            })}
          </p>
        ) : null}
        <div className="grid gap-4 @2xl:grid-cols-[14rem_minmax(0,1fr)]">
          <Labeled label={t("Tipo")}>
            <Select value={typeId} onChange={(id) => choose(id)}>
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
            {said("title")}
          </Labeled>
        </div>
        <div className={`${COLUMNS} empty:hidden`}>
          {shown.filter((item) => item.required).map(input)}
        </div>
        <details
          open={more}
          onToggle={(event) => setMore(event.currentTarget.open)}
          className="group rounded-lg border border-line"
        >
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm hover:bg-elevated [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1">
              {t("Más datos")}
              <span className="text-muted">
                {" · "}
                {t("descripción, prioridad, a quién se asigna, fechas…")}
              </span>
            </span>
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-muted group-open:rotate-180"
            />
          </summary>
          <div className="grid gap-5 border-t border-line p-3">
            <div className="grid items-start gap-5 @2xl:grid-cols-2">
              <Labeled label={t("Descripción")}>
                <textarea
                  value={description}
                  maxLength={50_000}
                  onChange={(event) => setDescription(event.target.value)}
                  className={`${AREA} @2xl:min-h-52`}
                />
                {said("description")}
              </Labeled>
              <div className="grid gap-5">
                <Group title={t("Asignación y prioridad")}>
                  <Labeled label={t("Asignado")}>
                    <Select value={assigneeId} onChange={setAssigneeId}>
                      <option value="">{t("Nadie")}</option>
                      {people.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </Select>
                    {said("assigneeId")}
                  </Labeled>
                  <Labeled label={t("Prioridad")}>
                    <Select value={priorityId} onChange={setPriorityId}>
                      <option value="">{t("Sin prioridad")}</option>
                      {options("priority")}
                    </Select>
                    {said("priorityId")}
                  </Labeled>
                  {type?.issue ? (
                    <Labeled label={t("Gravedad")}>
                      <Select value={severityId} onChange={setSeverityId}>
                        <option value="">{t("Sin gravedad")}</option>
                        {options("severity")}
                      </Select>
                      {said("severityId")}
                    </Labeled>
                  ) : null}
                </Group>
                <Group title={t("Fechas")}>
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
                          onChange={(event) => setStartDate(event.target.value)}
                          className={FIELD}
                        />
                      </Labeled>
                      <Labeled label={t("Termina")}>
                        <input
                          type="date"
                          value={endDate}
                          aria-invalid={backwards || undefined}
                          aria-describedby={backwards ? `${formId}-dates` : undefined}
                          onChange={(event) => setEndDate(event.target.value)}
                          className={FIELD}
                        />
                        {backwards ? (
                          <span id={`${formId}-dates`} role="alert" className="text-xs text-danger">
                            {t("Termina antes de empezar: revisa las fechas.")}
                          </span>
                        ) : null}
                      </Labeled>
                    </>
                  )}
                </Group>
              </div>
            </div>
            {versions.length ? (
              <Group title={t("Versiones")}>
                {type?.issue
                  ? version(t("Encontrado en"), foundVersionId, setFoundVersionId)
                  : null}
                {version(t("Previsto para"), targetVersionId, setTargetVersionId)}
              </Group>
            ) : null}
            <div className={`${COLUMNS} empty:hidden`}>
              {shown.filter((item) => !item.required).map(input)}
            </div>
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={reserved}
                onChange={(event) => setReserved(event.target.checked)}
                className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
              />
              <span className="grid gap-0.5">
                <span className="flex items-center gap-1.5">
                  <Lock aria-hidden="true" className="size-3.5" />
                  {t("Reservado")}
                </span>
                <span className="text-xs text-muted">
                  {t("Solo lo ven sus personas y quien dirige el proyecto.")}
                </span>
              </span>
            </label>
          </div>
        </details>
        {trouble ? (
          <div role="alert" className="grid gap-1 text-sm">
            <p className="text-danger">{t(trouble.error)}</p>
            {elsewhere.map((one) => (
              <p key={one.field + one.message} className="text-muted">
                {labelOf(one.field, type?.form)}: {t(one.message, one.vars)}
              </p>
            ))}
          </div>
        ) : null}
      </form>
      {secret.element}
    </Modal>
  );
}

/** Fields that go together, two in a row where there is room. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      <div className={COLUMNS}>{children}</div>
    </fieldset>
  );
}
