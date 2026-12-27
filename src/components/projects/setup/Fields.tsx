import { Pencil, Plus } from "lucide-react";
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
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { allowsMany, FIELD_TYPES, type FieldType } from "@/domain/projects/fields";
import { workFieldSave } from "@/server/work-setup.functions";
import { Labeled } from "../parts";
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
  return (
    <section data-ui="work-fields" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Campos propios")}</h2>
        <button type="button" onClick={() => setEditing(fieldDraft())} className={PLAIN}>
          <Plus className="size-4" />
          {t("Nuevo campo")}
        </button>
      </div>
      {setup.fields.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {setup.fields.map((field) => (
            <li
              key={field.id}
              data-field={field.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-0 flex-1 basis-40">
                <p className={`truncate ${field.archived ? "text-faint" : "text-fg"}`}>
                  {t(field.name)}
                  {field.archived ? <span className="ml-2 text-xs">{t("Archivado")}</span> : null}
                </p>
                <p className="text-xs text-faint">
                  {t(FIELD_TYPE[field.type])}
                  {field.multiple ? ` · ${t("Varios valores")}` : ""}
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setEditing(fieldDraft(field))}
                aria-label={t("Editar {0}", { 0: t(field.name) })}
                className={QUIET}
              >
                <Pencil className="size-4" />
                <span className="hidden @xl:inline">{t("Editar")}</span>
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void send(field.id, () =>
                    workFieldSave({ data: saving(fieldDraft(field), !field.archived) }),
                  )
                }
                className={QUIET}
              >
                {busy === field.id
                  ? t("Guardando…")
                  : field.archived
                    ? t("Recuperar")
                    : t("Archivar")}
              </button>
            </li>
          ))}
        </ul>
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
    <Modal title={draft.id ? t("Editar campo") : t("Nuevo campo")} onClose={onClose} keepOpen>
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
            <span className="text-xs text-faint">{t("El tipo de un campo no se cambia.")}</span>
          ) : null}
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
