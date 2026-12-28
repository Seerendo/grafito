import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  FIELD_TYPE,
  faultsOf,
  ICON_BUTTON,
  QUIET,
  type Setup,
  type SetupType,
} from "@/app/projects/setup";
import { failed, type Failure } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { nameOf, shownWhenSchema, type Field, type ShownWhen } from "@/domain/projects/fields";
import { workFormSave } from "@/server/work-setup.functions";
import { Actions, Alert, Check, Faults } from "./Bits";

type Row = {
  fieldId: string;
  section: string;
  required: boolean;
  hidden: boolean;
  shownWhen: ShownWhen | null;
};
type Condition = ShownWhen[number];

const MAX_CONDITIONS = 5;
const rowOf = ({ fieldId, section, required, hidden, shownWhen }: Row): Row => ({
  fieldId,
  section,
  required,
  hidden,
  shownWhen,
});

/**
 * The form of a type, or what one project changes in it: in a project, what the type has is
 * inherited and can only be made required or hidden; the project may add fields of its own.
 */
export function FormEditor({
  setup,
  type,
  projectId,
  locked = false,
  onClose,
  onSaved,
}: {
  setup: Setup;
  type: SetupType;
  projectId: string | null;
  locked?: boolean;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const rowsFor = (project: string | null) =>
    setup.rows
      .filter((row) => row.typeId === type.id && row.projectId === project)
      .sort((a, b) => a.position - b.position)
      .map(rowOf);
  const inherited = projectId ? rowsFor(null) : [];
  const [first] = useState(() => rowsFor(projectId));
  const [rows, setRows] = useState(first);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [wrong, setWrong] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [adding, setAdding] = useState("");
  const fieldOf = new Map(setup.fields.map((field) => [field.id, field]));
  const fromType = new Set(inherited.map((row) => row.fieldId));
  const own = rows.filter((row) => !fromType.has(row.fieldId));
  const inForm = [...inherited, ...own].flatMap((row) => fieldOf.get(row.fieldId) ?? []);
  const free = setup.fields.filter(
    (field) =>
      !field.archived && !rows.some((row) => row.fieldId === field.id) && !fromType.has(field.id),
  );
  const dirty = JSON.stringify(rows) !== JSON.stringify(first);

  const change = (fieldId: string, next: Partial<Row>) =>
    setRows((before) => before.map((row) => (row.fieldId === fieldId ? { ...row, ...next } : row)));
  const move = (fieldId: string, by: -1 | 1) =>
    setRows((before) => {
      const list = [...before];
      const at = list.findIndex((row) => row.fieldId === fieldId);
      // Only among those the list shows: in a project, its own fields.
      let to = at + by;
      while (list[to] && fromType.has(list[to]!.fieldId)) to += by;
      if (at < 0 || !list[to]) return before;
      [list[at], list[to]] = [list[to]!, list[at]!];
      return list;
    });
  /** In a project, a field of the type: only what differs from the type is kept. */
  const override = (above: Row, required: boolean, hidden: boolean) =>
    setRows((before) => {
      const rest = before.filter((row) => row.fieldId !== above.fieldId);
      if (required === above.required && !hidden) return rest;
      const row = { ...above, required, hidden, shownWhen: null };
      return [row, ...rest];
    });

  const save = async () => {
    if (busy) return;
    const bad = new Set(
      rows
        .filter((row) => row.shownWhen && !shownWhenSchema.safeParse(row.shownWhen).success)
        .map((row) => row.fieldId),
    );
    setWrong(bad);
    if (bad.size) return;
    setBusy(true);
    // Those of the type go first, in its order; then the project's own.
    const sent = projectId
      ? [
          ...inherited.flatMap((above) => rows.filter((row) => row.fieldId === above.fieldId)),
          ...own,
        ]
      : rows;
    const answer = await workFormSave({
      data: { typeId: type.id, projectId, rows: sent },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      setFailure(failed(answer));
      return;
    }
    await onSaved();
    onClose();
  };
  const title = projectId
    ? t("Formulario de {0} en este proyecto", { 0: t(type.name) })
    : t("Formulario de {0}", { 0: t(type.name) });
  const general = failure?.fields.filter((one) => !one.field.startsWith("fields.")) ?? [];

  return (
    <>
      <Modal
        title={title}
        onClose={() => (dirty ? setLeaving(true) : onClose())}
        wide
        keepOpen
        dirty={false}
      >
        <div data-ui="work-form" className="grid gap-4 @container">
          {projectId ? (
            <section className="grid gap-2">
              <h3 className="text-sm font-semibold">{t("Del tipo")}</h3>
              {inherited.length === 0 ? (
                <p className="text-sm text-muted">{t("El tipo no tiene campos propios.")}</p>
              ) : (
                <ul className="divide-y divide-line rounded-md border border-line">
                  {inherited.map((above) => {
                    const field = fieldOf.get(above.fieldId);
                    const mine = rows.find((row) => row.fieldId === above.fieldId);
                    const required = mine?.required ?? above.required;
                    const hidden = mine?.hidden ?? false;
                    return (
                      <li key={above.fieldId} className="grid gap-1 p-3">
                        <p className="text-sm">
                          {field ? t(field.name) : above.fieldId}
                          <span className="ml-2 text-xs text-muted">
                            {field ? t(FIELD_TYPE[field.type]) : ""}
                            {above.section ? ` · ${above.section}` : ""}
                          </span>
                        </p>
                        <div className="flex flex-wrap gap-x-4">
                          <Check
                            label={t("Obligatorio")}
                            checked={required}
                            disabled={locked || above.required}
                            hint={above.required ? t("Lo exige el tipo.") : undefined}
                            onChange={(on) => override(above, on, hidden)}
                          />
                          <Check
                            label={t("Oculto en este proyecto")}
                            checked={hidden}
                            disabled={locked || above.required}
                            onChange={(on) => override(above, required, on)}
                          />
                        </div>
                        <Faults faults={faultsOf(failure, nameOf(above.fieldId))} />
                      </li>
                    );
                  })}
                </ul>
              )}
              <h3 className="mt-2 text-sm font-semibold">{t("Solo de este proyecto")}</h3>
            </section>
          ) : null}
          {own.length === 0 ? (
            <p className="text-sm text-muted">{t("Todavía no hay ningún campo.")}</p>
          ) : (
            <ol className="grid gap-2">
              {own.map((row, index) => {
                const field = fieldOf.get(row.fieldId);
                const name = field ? t(field.name) : row.fieldId;
                return (
                  <li
                    key={row.fieldId}
                    data-form-field={row.fieldId}
                    className="grid gap-2 rounded-md border border-line p-3"
                  >
                    <div className="flex items-center gap-1">
                      <p className="min-w-0 flex-1 text-sm">
                        <span className="[overflow-wrap:anywhere]">{name}</span>
                        <span className="ml-2 text-xs text-muted">
                          {field ? t(FIELD_TYPE[field.type]) : ""}
                        </span>
                      </p>
                      <button
                        type="button"
                        disabled={locked || index === 0}
                        onClick={() => move(row.fieldId, -1)}
                        aria-label={t("Subir {0}", { 0: name })}
                        className={ICON_BUTTON}
                      >
                        <ArrowUp className="size-4" />
                      </button>
                      <button
                        type="button"
                        disabled={locked || index === own.length - 1}
                        onClick={() => move(row.fieldId, 1)}
                        aria-label={t("Bajar {0}", { 0: name })}
                        className={ICON_BUTTON}
                      >
                        <ArrowDown className="size-4" />
                      </button>
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() =>
                          setRows((before) => before.filter((one) => one.fieldId !== row.fieldId))
                        }
                        aria-label={t("Quitar {0} del formulario", { 0: name })}
                        className={ICON_BUTTON}
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                    <div className="grid gap-2 @xl:grid-cols-[1fr_auto] @xl:items-center">
                      <input
                        value={row.section}
                        maxLength={80}
                        disabled={locked}
                        placeholder={t("Sección")}
                        aria-label={t("Sección de {0}", { 0: name })}
                        onChange={(event) => change(row.fieldId, { section: event.target.value })}
                        className={FIELD}
                      />
                      <Check
                        label={t("Obligatorio")}
                        checked={row.required}
                        disabled={locked}
                        onChange={(on) => change(row.fieldId, { required: on })}
                      />
                    </div>
                    <Conditions
                      name={name}
                      value={row.shownWhen}
                      others={inForm.filter((other) => other.id !== row.fieldId)}
                      disabled={locked}
                      onChange={(shownWhen) => change(row.fieldId, { shownWhen })}
                    />
                    <Faults
                      faults={[
                        ...(wrong.has(row.fieldId) ? [t("Completa sus condiciones.")] : []),
                        ...faultsOf(failure, nameOf(row.fieldId)),
                      ]}
                    />
                  </li>
                );
              })}
            </ol>
          )}
          {free.length && !locked ? (
            <div className="flex flex-wrap items-end gap-2">
              <Select
                value={adding}
                onChange={setAdding}
                label={t("Campo que añadir")}
                className="min-w-0 flex-1 basis-48"
              >
                <option value="">{t("Elige un campo")}</option>
                {free.map((field) => (
                  <option key={field.id} value={field.id}>
                    {t(field.name)}
                  </option>
                ))}
              </Select>
              <button
                type="button"
                disabled={!adding}
                onClick={() => {
                  setRows((before) => [
                    ...before,
                    {
                      fieldId: adding,
                      section: "",
                      required: false,
                      hidden: false,
                      shownWhen: null,
                    },
                  ]);
                  setAdding("");
                }}
                className={PLAIN}
              >
                <Plus className="size-4" />
                {t("Añadir campo")}
              </button>
            </div>
          ) : null}
          <Alert text={failure?.error ?? ""} />
          <Faults faults={general.map((one) => t(one.message, one.vars))} />
          <Actions>
            <button
              type="button"
              onClick={() => (dirty ? setLeaving(true) : onClose())}
              className={QUIET}
            >
              {t("Cancelar")}
            </button>
            <button
              type="button"
              disabled={locked || busy || !dirty}
              onClick={() => void save()}
              className={PRIMARY}
            >
              {busy ? t("Guardando…") : t("Guardar")}
            </button>
          </Actions>
        </div>
      </Modal>
      {leaving ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setLeaving(false)}
          onYes={async () => onClose()}
        />
      ) : null}
    </>
  );
}

/** «Only if…»: up to five conditions on the other fields of the form, all of them true. */
function Conditions({
  name,
  value,
  others,
  disabled,
  onChange,
}: {
  name: string;
  value: ShownWhen | null;
  others: Field[];
  disabled: boolean;
  onChange: (value: ShownWhen | null) => void;
}) {
  const list = value ?? [];
  const put = (index: number, next: Condition | null) => {
    const after = list.flatMap((one, at) => (at !== index ? [one] : next ? [next] : []));
    onChange(after.length ? after : null);
  };
  if (!others.length) return null;
  return (
    <fieldset className="grid gap-2 text-sm" disabled={disabled}>
      <legend className="mb-1 text-muted">{t("Solo si…")}</legend>
      {list.map((condition, index) => {
        const other = others.find((field) => nameOf(field.id) === condition.field);
        const closed = other?.type === "select" || other?.type === "boolean";
        const kind = "in" in condition ? "in" : condition.filled ? "filled" : "empty";
        const values: { id: string | boolean; label: string }[] =
          other?.type === "boolean"
            ? [
                { id: true, label: t("Sí") },
                { id: false, label: t("No") },
              ]
            : (other?.options.choices ?? [])
                .filter(
                  (choice) =>
                    !choice.archived || ("in" in condition && condition.in.includes(choice.id)),
                )
                .map((choice) => ({ id: choice.id, label: choice.name }));
        return (
          <div key={index} className="grid gap-2 rounded-md bg-inset/50 p-2">
            <div className="grid gap-2 @xl:grid-cols-[1fr_1fr_auto]">
              <Select
                value={condition.field}
                label={t("Condición {0} de {1}: campo", { 0: index + 1, 1: name })}
                onChange={(field) => put(index, { field, filled: true })}
              >
                {others.map((field) => (
                  <option key={field.id} value={nameOf(field.id)}>
                    {t(field.name)}
                  </option>
                ))}
              </Select>
              <Select
                value={kind}
                label={t("Condición {0} de {1}: qué tiene", { 0: index + 1, 1: name })}
                onChange={(next) =>
                  put(
                    index,
                    next === "in"
                      ? { field: condition.field, in: [] }
                      : { field: condition.field, filled: next === "filled" },
                  )
                }
              >
                <option value="filled">{t("Tiene valor")}</option>
                <option value="empty">{t("Está vacío")}</option>
                {closed ? <option value="in">{t("Es uno de")}</option> : null}
              </Select>
              <button
                type="button"
                onClick={() => put(index, null)}
                aria-label={t("Quitar la condición {0}", { 0: index + 1 })}
                className={ICON_BUTTON}
              >
                <X className="size-4" />
              </button>
            </div>
            {"in" in condition ? (
              <div className="flex flex-wrap gap-x-4">
                {values.map((one) => (
                  <Check
                    key={String(one.id)}
                    label={one.label}
                    checked={condition.in.includes(one.id)}
                    onChange={(on) =>
                      put(index, {
                        field: condition.field,
                        in: on
                          ? [...condition.in, one.id]
                          : condition.in.filter((had) => had !== one.id),
                      })
                    }
                  />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
      {list.length < MAX_CONDITIONS ? (
        <button
          type="button"
          onClick={() => onChange([...list, { field: nameOf(others[0]!.id), filled: true }])}
          className={`${QUIET} justify-self-start`}
        >
          <Plus className="size-4" />
          {t("Añadir condición")}
        </button>
      ) : null}
    </fieldset>
  );
}
