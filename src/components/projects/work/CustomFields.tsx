import { Lock, Plus, X } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { AREA, FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import {
  fieldName,
  fieldText,
  isLocked,
  localInstant,
  packageDraft,
  readMinutes,
  RISK_SAYS,
  safeUrl,
  showMinutes,
  useSecretCheck,
  utcInstant,
  type Failure,
} from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import { VaultPicker } from "@/components/vault/VaultPicker";
import {
  checkValue,
  isEmpty,
  MAX_LONG,
  MAX_LINE,
  nameOf,
  shownFields,
  type Field,
  type FieldValue,
  type FormField,
} from "@/domain/projects/fields";
import { riskOf } from "@/domain/projects/risk";
import { packageDocuments } from "@/server/packages.functions";
import type { ReadPackage } from "@/server/projects/package-parts";
import { projectsList } from "@/server/projects.functions";
import { Labeled } from "../parts";
import { FindPackage, Prose, Section } from "./PackageParts";

type Option = { id: string; name: string };
/** What the fields that name people and teams choose from, and who is choosing. */
export type FieldLists = { people: Option[]; teams: Option[]; me: string };
type Value = FieldValue | null;

const WRITTEN = new Set<Field["type"]>([
  "text",
  "long",
  "integer",
  "decimal",
  "percent",
  "money",
  "date",
  "datetime",
  "url",
  "email",
  "minutes",
]);
const INPUT: Partial<Record<Field["type"], string>> = {
  date: "date",
  datetime: "datetime-local",
  url: "url",
  email: "email",
};
const NUMBERS = new Set<Field["type"]>(["integer", "decimal", "percent", "money"]);

/** A written value as its field shows it while it is edited. */
function textOf(field: Field, value: Value): string {
  if (value === null || Array.isArray(value)) return "";
  if (field.type === "minutes" && typeof value === "number") return showMinutes(value);
  if (field.type === "datetime") return localInstant(String(value));
  return String(value);
}

/** And back; what cannot be read goes as written, for the check to say why. */
function parse(field: Field, text: string): Value {
  if (!text.trim()) return null;
  if (NUMBERS.has(field.type)) {
    const number = Number(text.trim().replace(",", "."));
    return Number.isFinite(number) ? number : text;
  }
  if (field.type === "minutes") {
    const minutes = readMinutes(text);
    return minutes === null || Number.isNaN(minutes) ? text : minutes;
  }
  if (field.type === "datetime") return utcInstant(text) ?? text;
  return text;
}

const listOf = (value: Value): string[] =>
  Array.isArray(value) ? value : isEmpty(value) ? [] : [String(value)];

/** One custom field, of any type. `lazy`: what is written is sent when it is left. */
export function FieldInput({
  field,
  label,
  value,
  onChange,
  lists,
  names = {},
  lazy = false,
  error = "",
}: {
  field: Field;
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  lists: FieldLists;
  /** What the ids it holds are called. */
  names?: Record<string, string>;
  lazy?: boolean;
  error?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [fault, setFault] = useState("");
  const [known, setKnown] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState(false);
  const [projects, setProjects] = useState<Option[]>([]);
  const id = useId();
  useEffect(() => {
    if (field.type !== "project") return;
    let live = true;
    void projectsList({ data: { query: "" } })
      .catch(() => null)
      .then((answer) => {
        if (live && answer?.ok)
          setProjects(answer.projects.map((one) => ({ id: one.id, name: one.name })));
      });
    return () => {
      live = false;
    };
  }, [field.type]);
  const all = { ...names, ...known };
  const said = fault || error;
  const aria = {
    "aria-invalid": said ? true : undefined,
    "aria-describedby": said ? `${id}-error` : undefined,
  };
  const help = said ? (
    <span id={`${id}-error`} role="alert" className="text-xs text-danger">
      {said}
    </span>
  ) : null;
  /** Checked here as the server will; what is wrong is not sent while editing a saved one. */
  const put = (next: Value): boolean => {
    const checked = checkValue(field, next, value);
    setFault("value" in checked ? "" : t(checked.message, checked.vars));
    if (lazy && !("value" in checked)) return false;
    onChange("value" in checked ? checked.value : next);
    return true;
  };

  if (WRITTEN.has(field.type)) {
    const shown = draft ?? textOf(field, value);
    const write = (text: string) => {
      setDraft(text);
      if (!lazy) put(parse(field, text));
    };
    const leave = () => {
      if (lazy && draft !== null && draft !== textOf(field, value) && !put(parse(field, draft)))
        return;
      setDraft(null);
    };
    const common = {
      value: shown,
      onChange: (event: { target: { value: string } }) => write(event.target.value),
      onBlur: leave,
      ...aria,
    };
    const input =
      field.type === "long" ? (
        <textarea {...common} maxLength={MAX_LONG} className={AREA} />
      ) : (
        <input
          {...common}
          type={INPUT[field.type] ?? "text"}
          inputMode={
            field.type === "integer" ? "numeric" : NUMBERS.has(field.type) ? "decimal" : undefined
          }
          maxLength={MAX_LINE * 4}
          placeholder={field.type === "minutes" ? t("Por ejemplo, 1h 30m") : undefined}
          onKeyDown={(event) => {
            if (event.key === "Enter" && lazy) event.currentTarget.blur();
          }}
          className={FIELD}
        />
      );
    const unit =
      field.type === "money" ? field.options.currency : field.type === "percent" ? "%" : null;
    const link = field.type === "url" && typeof value === "string" ? safeUrl(value) : null;
    return (
      <Labeled label={label}>
        {unit ? (
          <span className="flex items-center gap-2">
            {input}
            <span className="shrink-0 text-muted">{unit}</span>
          </span>
        ) : (
          input
        )}
        {link ? (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="flex min-h-11 items-center text-xs underline underline-offset-4"
          >
            {t("Abrir el enlace")}
          </a>
        ) : null}
        {help}
      </Labeled>
    );
  }

  if (field.type === "boolean")
    return (
      <Labeled label={label}>
        <Select
          value={value === true ? "yes" : value === false ? "no" : ""}
          onChange={(next) => put(next === "yes" ? true : next === "no" ? false : null)}
        >
          <option value="">{t("Sin decir")}</option>
          <option value="yes">{t("Sí")}</option>
          <option value="no">{t("No")}</option>
        </Select>
        {help}
      </Labeled>
    );

  const ids = listOf(value);
  const setList = (next: string[]) => put(field.multiple ? next : (next[0] ?? null));
  const add = (picked: Option[]) => {
    setKnown((before) => ({
      ...before,
      ...Object.fromEntries(picked.map((one) => [one.id, one.name])),
    }));
    setPicking(false);
    setList(
      field.multiple ? [...new Set([...ids, ...picked.map((one) => one.id)])] : [picked[0]!.id],
    );
  };
  const options: Option[] =
    field.type === "select"
      ? (field.options.choices ?? [])
          .filter((choice) => !choice.archived || ids.includes(choice.id))
          .map((choice) => ({ id: choice.id, name: t(choice.name) }))
      : field.type === "user"
        ? lists.people
        : field.type === "team"
          ? lists.teams
          : field.type === "project"
            ? projects
            : [];
  const named = new Map(options.map((one) => [one.id, one.name]));
  const nameIn = (one: string) => named.get(one) ?? all[one] ?? t("Sin acceso");
  const chips = ids.length ? (
    <ul className="flex flex-wrap gap-1.5">
      {ids.map((one) => (
        <li
          key={one}
          className="flex min-h-9 items-center gap-1 rounded-full bg-elevated py-0.5 pr-0.5 pl-3"
        >
          <span className="[overflow-wrap:anywhere]">{nameIn(one)}</span>
          <button
            type="button"
            onClick={() => setList(ids.filter((other) => other !== one))}
            aria-label={t("Quitar {0}", { 0: nameIn(one) })}
            title={t("Quitar {0}", { 0: nameIn(one) })}
            className="grid size-11 place-items-center rounded-full text-muted hover:text-danger"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  ) : null;
  const group = (body: ReactNode) => (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className="grid content-start gap-1.5 text-sm"
    >
      <span id={`${id}-label`} className="text-muted">
        {label}
      </span>
      {body}
      {help}
    </div>
  );

  if (field.type === "package" || field.type === "document") {
    const more = field.multiple || !ids.length;
    return group(
      <>
        {chips}
        {more && !picking ? (
          <button
            type="button"
            onClick={() => setPicking(true)}
            className={`${PLAIN} justify-self-start`}
          >
            <Plus className="size-4" />
            {field.type === "package" ? t("Elegir un paquete") : t("Elegir un documento")}
          </button>
        ) : null}
        {picking && field.type === "package" ? (
          <div className="grid gap-2">
            <FindPackage
              label={t("Buscar el paquete por título o referencia")}
              not=""
              onPick={(found) => add([{ id: found.id, name: `${found.ref} ${found.title}` }])}
            />
            <button
              type="button"
              onClick={() => setPicking(false)}
              className={`${PLAIN} justify-self-start`}
            >
              {t("Cancelar")}
            </button>
          </div>
        ) : null}
        {picking && field.type === "document" ? (
          <VaultPicker
            ui="work-field-picker"
            title={t("Elegir un documento")}
            // A field keeps whose it is, and only one's own say it.
            load={(query) =>
              packageDocuments({ data: { query } }).then((answer) =>
                answer.ok
                  ? {
                      ...answer,
                      places: answer.places.filter((one) => one.shareId === null),
                      folders: answer.folders.filter((one) => one.shareId === null),
                      docs: answer.docs.filter((one) => one.shareId === null),
                    }
                  : answer,
              )
            }
            chosen={[]}
            onClose={() => setPicking(false)}
            onPick={(items) => {
              if (!items.length) return setPicking(false);
              add(items.map((item) => ({ id: `${lists.me}:${item.docId}`, name: item.title })));
            }}
          />
        ) : null}
      </>,
    );
  }

  // One it holds that is no longer offered is still shown, by the name it has.
  const offered = [
    ...ids.filter((one) => !named.has(one)).map((one) => ({ id: one, name: nameIn(one) })),
    ...options,
  ];
  if (!field.multiple)
    return (
      <Labeled label={label}>
        <Select value={ids[0] ?? ""} onChange={(next) => put(next || null)}>
          <option value="">—</option>
          {offered.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
        {help}
      </Labeled>
    );
  const left = options.filter((one) => !ids.includes(one.id));
  return group(
    <>
      {chips}
      {left.length ? (
        <Select
          label={t("Añadir a «{0}»", { 0: label })}
          value=""
          onChange={(next) => next && setList([...ids, next])}
        >
          <option value="">{t("Añadir…")}</option>
          {left.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      ) : null}
    </>,
  );
}

/** A value read: a link to the web or an address are opened from it. */
export function FieldShown({
  field,
  value,
  names,
}: {
  field: Field;
  value: Value | undefined;
  names: Record<string, string>;
}) {
  const link = field.type === "url" && typeof value === "string" ? safeUrl(value) : null;
  const style = "underline underline-offset-4 [overflow-wrap:anywhere]";
  if (link)
    return (
      <a href={link} target="_blank" rel="noopener noreferrer nofollow" className={style}>
        {link}
      </a>
    );
  if (field.type === "email" && typeof value === "string" && value)
    return (
      <a href={`mailto:${value}`} className={style}>
        {value}
      </a>
    );
  return <span className="[overflow-wrap:anywhere]">{fieldText(field, value, names)}</span>;
}

export function Locked() {
  return (
    <span className="flex items-center gap-1.5 text-xs text-faint">
      <Lock aria-hidden="true" className="size-3.5 shrink-0" />
      {t("En este estado no se puede cambiar.")}
    </span>
  );
}

/** The custom fields of a package that apply: the long ones as texts, the rest with its data. */
export function PackageFields({
  pkg,
  part,
  lists,
  onSave,
  onTrouble,
}: {
  pkg: ReadPackage;
  part: "long" | "short";
  lists: FieldLists;
  /** Saves some fields; null when it went well. */
  onSave: (fields: Record<string, Value>) => Promise<Failure | null>;
  /** What is not of one field. */
  onTrouble: (failure: Failure) => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const secret = useSecretCheck();
  const shown = shownFields(pkg.form, packageDraft(pkg)).filter(
    (item) => (item.field.type === "long") === (part === "long"),
  );
  const risk = part === "short" ? riskOf(pkg.form, pkg.fields) : null;
  if (!shown.length && !risk) return null;
  const editable = (item: FormField) => pkg.may.change && !isLocked(pkg, nameOf(item.field.id));
  const save = async (id: string, value: Value) => {
    const failure = await onSave({ [id]: value });
    const mine = failure?.fields.filter((one) => one.field === nameOf(id)) ?? [];
    setErrors((before) => ({
      ...before,
      [id]: mine.map((one) => t(one.message, one.vars)).join(" "),
    }));
    if (failure && (!mine.length || failure.code === "conflict")) onTrouble(failure);
    return !failure;
  };
  const valueIn = (id: string): Value => (Object.hasOwn(pkg.fields, id) ? pkg.fields[id]! : null);

  if (part === "long") {
    const keep = async (event: FormEvent) => {
      event.preventDefault();
      if (!editing || busy) return;
      if (!(await secret.check([editing.text], "save"))) return;
      setBusy(true);
      if (await save(editing.id, editing.text.trim() ? editing.text : null)) setEditing(null);
      setBusy(false);
    };
    return (
      <>
        {shown.map((item) => {
          const { id, name } = item.field;
          const value = valueIn(id);
          return (
            <Section
              key={id}
              title={t(name)}
              action={
                editable(item) && editing?.id !== id ? (
                  <button
                    type="button"
                    onClick={() => setEditing({ id, text: typeof value === "string" ? value : "" })}
                    className={PLAIN}
                  >
                    {t("Editar")}
                  </button>
                ) : null
              }
            >
              {editing?.id === id ? (
                <form onSubmit={(event) => void keep(event)} className="grid gap-2">
                  <textarea
                    autoFocus
                    aria-label={fieldName(item)}
                    value={editing.text}
                    maxLength={MAX_LONG}
                    onChange={(event) => setEditing({ id, text: event.target.value })}
                    aria-invalid={errors[id] ? true : undefined}
                    className={AREA}
                  />
                  {errors[id] ? (
                    <p role="alert" className="text-xs text-danger">
                      {errors[id]}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy} className={PRIMARY}>
                      {t("Guardar")}
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className={PLAIN}>
                      {t("Cancelar")}
                    </button>
                  </div>
                </form>
              ) : typeof value === "string" && value ? (
                <Prose source={value} title={t(name)} />
              ) : (
                <p className="text-sm text-muted">{t("Nada todavía.")}</p>
              )}
              {pkg.may.change && !editable(item) ? <Locked /> : null}
            </Section>
          );
        })}
        {secret.element}
      </>
    );
  }

  const sections = new Map<string, FormField[]>();
  for (const item of shown)
    sections.set(item.section, [...(sections.get(item.section) ?? []), item]);
  return (
    <div className="grid gap-4">
      {risk ? (
        <p data-ui="work-risk" className="grid gap-0.5 text-sm">
          <span className="font-medium">
            {t(RISK_SAYS[risk.level], { score: risk.score, max: risk.max })}
          </span>
          <span className="text-xs text-muted">
            {t("Es una estimación: la probabilidad por el impacto.")}
          </span>
        </p>
      ) : null}
      {[...sections].map(([section, items]) => (
        <div key={section} className="grid gap-3">
          {section ? <h3 className="text-sm font-semibold">{section}</h3> : null}
          {items.map((item) =>
            editable(item) ? (
              <FieldInput
                key={item.field.id}
                field={item.field}
                label={fieldName(item)}
                value={valueIn(item.field.id)}
                lists={lists}
                names={pkg.links}
                lazy
                error={errors[item.field.id]}
                onChange={(value) => void save(item.field.id, value)}
              />
            ) : (
              <div key={item.field.id} className="grid gap-1 text-sm">
                <span className="text-muted">{t(item.field.name)}</span>
                <FieldShown field={item.field} value={valueIn(item.field.id)} names={pkg.links} />
                {pkg.may.change ? <Locked /> : null}
              </div>
            ),
          )}
        </div>
      ))}
    </div>
  );
}
