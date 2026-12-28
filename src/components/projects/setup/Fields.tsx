import { ChevronDown, Pencil, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  FIELD_TYPE,
  fieldDraft,
  hasDecimals,
  isNumber,
  isWritten,
  newChoice,
  optionsOf,
  QUIET,
  SECTION,
  useSender,
  type FieldDraft,
  type Setup,
} from "@/app/projects/setup";
import { failed, type Failure } from "@/app/projects/work";
import { MenuButton } from "@/components/ui/MenuButton";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import {
  allowsMany,
  FIELD_TYPES,
  isLink,
  type FieldType,
  type FieldValue,
} from "@/domain/projects/fields";
import { workFieldSave } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
import { FieldInput } from "../work/CustomFields";
import { Actions, Alert, Check } from "./Bits";

const saving = (draft: FieldDraft, archived = draft.archived) => ({
  id: draft.id,
  name: draft.name,
  type: draft.type,
  multiple: allowsMany(draft.type) && draft.multiple,
  options: optionsOf(draft),
  archived,
});

/** The custom fields that the forms of the types can ask for. */
export function Fields({ setup, reload }: { setup: Setup; reload: () => Promise<unknown> }) {
  const { busy, send } = useSender(reload);
  const [editing, setEditing] = useState<FieldDraft | null>(null);
  const file = (field: Setup["fields"][number]) => {
    if (busy === null)
      void send(field.id, () =>
        workFieldSave({ data: saving(fieldDraft(field), !field.archived) }),
      );
  };
  return (
    <section data-ui="work-fields" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Campos propios")}</h2>
        <button type="button" onClick={() => setEditing(fieldDraft())} className={PLAIN}>
          <Plus className="size-4" />
          {t("Nuevo campo")}
        </button>
      </div>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "Aquí se crean los campos. Dónde se piden, y si son obligatorios, se dice en el formulario de cada tipo; un proyecto puede cambiarlo en sus Ajustes. Todos sirven para filtrar las vistas.",
        )}
      </p>
      {setup.fields.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
      ) : (
        // Narrow, each field is a block: its name, its format and where it is used, one under another.
        <table className="block w-full border-collapse text-left text-sm @xl:table">
          <thead className="sr-only text-xs text-muted @xl:not-sr-only @xl:table-header-group">
            <tr className="border-b border-line">
              <th className="py-2 pr-4 font-medium">{t("Campo")}</th>
              <th className="py-2 pr-4 font-medium">{t("Dónde se usa")}</th>
              <th className="py-2 font-medium">
                <span className="sr-only">{t("Acciones")}</span>
              </th>
            </tr>
          </thead>
          <tbody className="block divide-y divide-line @xl:table-row-group">
            {setup.fields.map((field) => (
              <tr
                key={field.id}
                data-field={field.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-start py-2 align-top @xl:table-row"
              >
                <td className="min-w-0 py-1 pr-2 @xl:py-3 @xl:pr-4">
                  <p
                    className={`[overflow-wrap:anywhere] ${field.archived ? "text-muted" : "text-fg"}`}
                  >
                    {t(field.name)}
                    {field.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {t(FIELD_TYPE[field.type])}
                    {field.multiple ? ` · ${t("Varios valores")}` : ""}
                  </p>
                </td>
                <td className="col-span-2 row-start-2 min-w-0 py-1 @xl:py-3 @xl:pr-4">
                  <span className="block text-xs text-muted @xl:hidden">{t("Dónde se usa")}</span>
                  <Uses setup={setup} fieldId={field.id} />
                </td>
                <td className="py-1">
                  <MenuButton
                    label={t("Acciones de {0}", { 0: t(field.name) })}
                    items={() => [
                      { label: t("Editar"), onClick: () => setEditing(fieldDraft(field)) },
                      {
                        label: field.archived ? t("Recuperar") : t("Archivar"),
                        onClick: () => file(field),
                      },
                    ]}
                    className="flex h-11 items-center gap-1 rounded-md border border-line px-3 text-sm @xl:hidden"
                  >
                    {busy === field.id ? t("Guardando…") : t("Acciones")}
                    <ChevronDown aria-hidden="true" className="size-4" />
                  </MenuButton>
                  <div className="hidden justify-end @xl:flex">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setEditing(fieldDraft(field))}
                      aria-label={t("Editar {0}", { 0: t(field.name) })}
                      className={QUIET}
                    >
                      <Pencil className="size-4" />
                      {t("Editar")}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => file(field)}
                      className={QUIET}
                    >
                      {busy === field.id
                        ? t("Guardando…")
                        : field.archived
                          ? t("Recuperar")
                          : t("Archivar")}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing ? (
        <FieldDialog
          draft={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** The types that ask for a field and in how many projects; the names, only of those one may see. */
function Uses({ setup, fieldId }: { setup: Setup; fieldId: string }) {
  const uses = setup.uses.filter((one) => one.fieldId === fieldId && (one.everywhere || one.count));
  if (!uses.length) return <span className="text-muted">{t("En ningún formulario todavía.")}</span>;
  return (
    <ul className="grid gap-1">
      {uses.map((one) => (
        <li key={one.typeId}>
          <details>
            <summary className="cursor-pointer">
              {t(setup.types.find((type) => type.id === one.typeId)?.name ?? one.typeId)}
              <span className="text-muted">
                {" · "}
                {one.count === 1 ? t("1 proyecto") : t("{0} proyectos", { 0: one.count })}
                {one.required ? ` · ${t("Obligatorio")}` : ""}
                {one.everywhere ? "" : ` · ${t("Solo donde se añadió")}`}
              </span>
            </summary>
            <p className="py-1 pl-4 text-xs text-muted [overflow-wrap:anywhere]">
              {one.projects.map((project) => project.name).join(", ")}
              {one.count > one.projects.length
                ? ` ${t("Y {0} más.", { 0: one.count - one.projects.length })}`
                : ""}
            </p>
          </details>
        </li>
      ))}
    </ul>
  );
}

const HELP: Record<FieldType, string> = {
  text: "Una línea: un nombre, un número de serie.",
  long: "Varios párrafos, con formato.",
  integer: "Sin decimales; puedes ponerle mínimo y máximo.",
  decimal: "Con los decimales que digas.",
  percent: "Un número con el signo %.",
  money: "Una cantidad en la moneda que elijas; la moneda no se cambia después.",
  date: "Un día del calendario.",
  datetime: "Un día y una hora; cada persona la ve en la suya.",
  boolean: "Una casilla: sí o no.",
  select: "Se elige de una lista tuya; con «Varios valores», más de una.",
  user: "Alguien que participa en el proyecto.",
  team: "Uno de los equipos.",
  project: "Enlaza otro proyecto que la persona pueda ver.",
  package: "Enlaza otro paquete de trabajo.",
  document: "Enlaza un documento de Grafito.",
  url: "Una dirección web que se abre con un toque.",
  email: "Una dirección de correo.",
  minutes: "Un tiempo, escrito como 1h 30m.",
};

function FieldDialog({
  draft,
  onClose,
  onSaved,
}: {
  draft: FieldDraft;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [next, setNext] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const known = new Set(draft.choices.map((choice) => choice.id));
  const set = <K extends keyof FieldDraft>(key: K, value: FieldDraft[K]) =>
    setNext((before) => ({ ...before, [key]: value }));
  const { type } = next;
  const choices = next.choices;
  const setChoice = (index: number, change: Partial<FieldDraft["choices"][number]>) =>
    set(
      "choices",
      choices.map((choice, at) => (at === index ? { ...choice, ...change } : choice)),
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !next.name.trim()) return;
    setBusy(true);
    const answer = await workFieldSave({ data: saving(next) }).catch(() => null);
    setBusy(false);
    if (answer?.ok) await onSaved();
    else setFailure(failed(answer));
  };
  const number = (key: "min" | "max" | "decimals", label: string, extra = {}) => (
    <Labeled label={label}>
      <input
        type="number"
        inputMode="decimal"
        value={next[key]}
        onChange={(event) => set(key, event.target.value)}
        className={FIELD}
        {...extra}
      />
    </Labeled>
  );
  return (
    <Modal
      title={draft.id ? t("Editar campo") : t("Nuevo campo")}
      onClose={onClose}
      keepOpen
      dirty={JSON.stringify(next) !== JSON.stringify(draft)}
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <Labeled label={t("Nombre")}>
          <input
            value={next.name}
            maxLength={60}
            autoFocus
            onChange={(event) => set("name", event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Tipo")}>
          {draft.id ? (
            <input value={t(FIELD_TYPE[type])} disabled className={`${FIELD} opacity-60`} />
          ) : (
            <Select
              value={type}
              onChange={(value) =>
                setNext({ ...fieldDraft(), name: next.name, type: value as FieldType })
              }
            >
              {FIELD_TYPES.map((one) => (
                <option key={one} value={one}>
                  {t(FIELD_TYPE[one])}
                </option>
              ))}
            </Select>
          )}
          {draft.id ? (
            <span className="text-xs text-muted">{t("El tipo de un campo no se cambia.")}</span>
          ) : null}
          <span className="text-xs text-muted">{t(HELP[type])}</span>
        </Labeled>
        {allowsMany(type) ? (
          <Check
            label={t("Varios valores")}
            checked={next.multiple}
            disabled={!!draft.id}
            onChange={(on) => set("multiple", on)}
          />
        ) : null}
        {isNumber(type) ? (
          <div className="grid gap-3 @md:grid-cols-2">
            {number("min", t("Mínimo"))}
            {number("max", t("Máximo"))}
            {hasDecimals(type) ? number("decimals", t("Decimales"), { min: 0, max: 6 }) : null}
            {type === "money" ? (
              <Labeled label={t("Moneda")}>
                <input
                  value={next.currency}
                  maxLength={3}
                  disabled={!!draft.id}
                  onChange={(event) =>
                    set("currency", event.target.value.toUpperCase().replace(/[^A-Z]/g, ""))
                  }
                  className={`${FIELD} font-mono uppercase`}
                />
              </Labeled>
            ) : null}
          </div>
        ) : null}
        {type === "select" ? (
          <fieldset className="grid gap-2 text-sm">
            <legend className="mb-1 text-muted">{t("Opciones")}</legend>
            <ul className="grid gap-2">
              {choices.map((choice, index) => (
                <li key={choice.id} className="flex items-center gap-2">
                  <input
                    value={choice.name}
                    maxLength={120}
                    aria-label={t("Opción {0}", { 0: index + 1 })}
                    onChange={(event) => setChoice(index, { name: event.target.value })}
                    className={`${FIELD} ${choice.archived ? "opacity-60" : ""}`}
                  />
                  {known.has(choice.id) ? (
                    <button
                      type="button"
                      onClick={() => setChoice(index, { archived: !choice.archived })}
                      className={QUIET}
                    >
                      {choice.archived ? t("Recuperar") : t("Archivar")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        set(
                          "choices",
                          choices.filter((one) => one.id !== choice.id),
                        )
                      }
                      className={QUIET}
                    >
                      {t("Quitar")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => set("choices", [...choices, newChoice()])}
              className={`${PLAIN} justify-self-start`}
            >
              <Plus className="size-4" />
              {t("Añadir opción")}
            </button>
          </fieldset>
        ) : null}
        <Initial draft={next} onChange={(value) => set("initial", value)} />
        <Preview key={`${type} ${next.multiple}`} draft={next} />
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

const NOBODY = { people: [], teams: [], me: "" };

/** The field as a package will ask for it; what is written here goes nowhere. */
function Preview({ draft }: { draft: FieldDraft }) {
  const [value, setValue] = useState<FieldValue | null>(null);
  const label = draft.name.trim() || t("Nombre del campo");
  return (
    <fieldset
      data-ui="field-preview"
      className="grid gap-2 rounded-lg border border-dashed border-line p-3"
      // What is tried here is not a change of the field.
      onInput={(event) => event.stopPropagation()}
    >
      <legend className="px-1 text-xs text-muted">{t("Así se verá")}</legend>
      {isLink(draft.type) ? (
        <p className="text-sm text-muted">
          {label}: {t("se elige de una lista que se busca al escribir.")}
        </p>
      ) : (
        <FieldInput
          field={{
            id: "preview",
            name: label,
            type: draft.type,
            multiple: allowsMany(draft.type) && draft.multiple,
            options: optionsOf(draft),
            archived: false,
          }}
          label={label}
          value={value}
          onChange={setValue}
          lists={NOBODY}
        />
      )}
    </fieldset>
  );
}

/** The value a new package starts with, for the types where one is simple to give. */
function Initial({ draft, onChange }: { draft: FieldDraft; onChange: (value: string) => void }) {
  const { type, initial } = draft;
  const label = t("Valor inicial");
  if (type === "date" || type === "datetime" || type === "user") {
    const word = type === "date" ? "today" : type === "datetime" ? "now" : "me";
    const said =
      type === "date"
        ? t("Empieza con el día en que se crea")
        : type === "datetime"
          ? t("Empieza con el momento en que se crea")
          : t("Empieza con quien lo crea");
    return (
      <Check label={said} checked={initial === word} onChange={(on) => onChange(on ? word : "")} />
    );
  }
  if (type === "boolean")
    return (
      <Labeled label={label}>
        <Select value={initial} onChange={onChange}>
          <option value="">{t("Ninguno")}</option>
          <option value="true">{t("Sí")}</option>
          <option value="false">{t("No")}</option>
        </Select>
      </Labeled>
    );
  if (type === "select")
    return (
      <Labeled label={label}>
        <Select value={initial} onChange={onChange}>
          <option value="">{t("Ninguno")}</option>
          {draft.choices
            .filter((choice) => !choice.archived && choice.name.trim())
            .map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
        </Select>
      </Labeled>
    );
  if (isNumber(type) || isWritten(type))
    return (
      <Labeled label={label}>
        <input
          type={isNumber(type) ? "number" : "text"}
          value={initial}
          maxLength={500}
          onChange={(event) => onChange(event.target.value)}
          className={FIELD}
        />
      </Labeled>
    );
  return null;
}
