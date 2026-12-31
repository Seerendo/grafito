import { Plus, UserSearch, X } from "lucide-react";
import { t } from "@/app/i18n";
import { DayInput, INPUT, Labeled, ROW, TextInput } from "@/components/modules/fields";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { PLAIN } from "@/components/modules/text";
import { validBirth, type PatientContact, type PatientData, type Relative } from "@/domain/clinic";
import {
  CONTACTS,
  MOST_CONTACTS,
  PATIENT_FIELDS,
  saidOf,
  type PatientField,
  type PatientPart,
} from "@/domain/clinic-fields";
import { ageText, today } from "./text";
import type { Catalog } from "./use-catalog";

export const CHECK = "flex min-h-11 items-center gap-3 text-sm";

/** What the panes of a patient are written with. */
export type Writing = {
  data: PatientData;
  set: (change: Partial<PatientData>) => void;
  /** The dates that are being written and are not one yet, by their field. */
  badDays: readonly string[];
  setBadDay: (key: string, bad: boolean) => void;
  /** What is wrong, by its field. */
  wrong: Record<string, string>;
  catalog: Catalog;
  /** What has to be said of them, by its field. */
  required: readonly string[];
  /** Who of their family is somebody here. */
  relatives: readonly Relative[];
  /** To say who that is of theirs. */
  onRelative: (field: PatientField) => void;
  locked: boolean;
};

/** The parts of a pane, with only the fields that make sense for this patient. */
export function PatientParts({ parts, ...writing }: Writing & { parts: readonly PatientPart[] }) {
  return parts.map(({ name, fields }) => {
    const shown = fields.filter((field) => field.when?.(writing.data) ?? true);
    return shown.length ? (
      <Part key={name} title={t(name)}>
        <div className={ROW}>
          {shown.map((field) => (
            <div key={field.key} className={field.wide ? "basis-full!" : undefined}>
              <One field={field} {...writing} />
            </div>
          ))}
        </div>
      </Part>
    ) : null;
  });
}

function One({
  field,
  data,
  set,
  badDays,
  setBadDay,
  wrong,
  catalog,
  required,
  relatives,
  onRelative,
  locked,
}: Writing & { field: PatientField }) {
  const { key, kind = "text", core } = field;
  const value = saidOf(data, field);
  const say = (said: string) => {
    if (core) return set({ [key]: said || (kind === "day" ? null : "") });
    const more = { ...data.more, [key]: said };
    // Those of another province are not of this one.
    let parent = key;
    for (;;) {
      const inside = PATIENT_FIELDS.find((one) => one.within === parent);
      if (!inside) break;
      more[inside.key] = "";
      parent = inside.key;
    }
    set({ more });
  };
  const common = {
    label: t(field.label),
    required: !data.unidentified && required.includes(key),
    error: wrong[key],
  };
  if (kind === "yes")
    return (
      <label className={`${CHECK} self-end`}>
        <input
          type="checkbox"
          checked={value === "yes"}
          onChange={(event) => say(event.target.checked ? "yes" : "")}
        />
        {common.label}
      </label>
    );
  if (kind === "day")
    return (
      <>
        <DayInput
          {...common}
          value={badDays.includes(key) ? null : value}
          onChange={(day) => {
            setBadDay(key, day === null);
            say(day ?? "");
          }}
          about={key === "born" && value && validBirth(value, today()) ? ageText(data) : undefined}
        />
        {key === "born" ? (
          <label className={CHECK}>
            <input
              type="checkbox"
              checked={data.bornAbout}
              onChange={(event) => set({ bornAbout: event.target.checked })}
            />
            {t("La fecha es aproximada")}
          </label>
        ) : null}
      </>
    );
  if (kind === "person") {
    // Before it was somebody, it was only what they were called.
    const name = relatives.find(({ id }) => id === value)?.name ?? value;
    return (
      <Labeled {...common}>
        {(names) => (
          <div className="flex gap-2">
            <button
              {...names}
              type="button"
              aria-label={name ? `${common.label}: ${name}` : common.label}
              onClick={() => onRelative(field)}
              className={`${INPUT} flex min-w-0 flex-1 items-center gap-2 text-left`}
            >
              <span className={`min-w-0 flex-1 truncate ${name ? "" : "text-faint"}`}>
                {name || t("Elegir")}
              </span>
              <UserSearch className="size-4 shrink-0 text-faint" aria-hidden="true" />
            </button>
            {value && !locked ? (
              <button
                type="button"
                aria-label={t("Quitar {0}", { 0: common.label })}
                title={t("Quitar")}
                onClick={() => say("")}
                className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}
      </Labeled>
    );
  }
  if (field.catalog) {
    const parent = field.within ? (data.more[field.within] ?? "") : undefined;
    return (
      <Pick
        {...common}
        choices={catalog.choices(field.catalog, value, parent)}
        value={value}
        onChange={say}
        none={t("Sin indicar")}
        onMake={parent === "" ? undefined : catalog.make(field.catalog, parent)}
        disabled={locked || parent === ""}
      />
    );
  }
  return (
    <TextInput
      {...common}
      value={value}
      onChange={say}
      most={kind === "number" ? 4 : kind === "percent" ? 3 : field.most}
      inputMode={
        kind === "tel" || kind === "email" ? kind : kind === "text" ? undefined : "numeric"
      }
    />
  );
}

const NOBODY: PatientContact = { name: "", relation: "", phone: "", address: "" };

/** Who to call: up to five. */
export function PatientContacts({ data, set, wrong, catalog, locked }: Writing) {
  const { contacts } = data;
  const relations = catalog.choices("relation");
  const change = (at: number, one: Partial<PatientContact>) =>
    set({ contacts: contacts.map((had, index) => (index === at ? { ...had, ...one } : had)) });
  return (
    <>
      {contacts.map((one, at) => (
        <Part key={at} title={t("Contacto {0}", { 0: at + 1 })}>
          <div className={ROW}>
            <TextInput
              label={t("Nombre del contacto {0}", { 0: at + 1 })}
              value={one.name}
              onChange={(name) => change(at, { name })}
              most={160}
              autoFocus={!one.name && !locked}
            />
            <Pick
              label={t("Parentesco del contacto {0}", { 0: at + 1 })}
              // It is kept by its name: what was written before is one more.
              choices={
                relations && [
                  ...relations.map(({ name }) => ({ id: name, name })),
                  ...(one.relation && !relations.some(({ name }) => name === one.relation)
                    ? [{ id: one.relation, name: one.relation }]
                    : []),
                ]
              }
              value={one.relation}
              onChange={(relation) => change(at, { relation })}
              none={t("Sin indicar")}
              onMake={named(catalog.make("relation"))}
              disabled={locked}
            />
            <TextInput
              label={t("Teléfono del contacto {0}", { 0: at + 1 })}
              value={one.phone}
              onChange={(phone) => change(at, { phone })}
              inputMode="tel"
              most={60}
            />
            <TextInput
              label={t("Dirección del contacto {0}", { 0: at + 1 })}
              value={one.address}
              onChange={(address) => change(at, { address })}
              most={300}
            />
          </div>
          {locked ? null : (
            <button
              type="button"
              onClick={() => set({ contacts: contacts.filter((_, index) => index !== at) })}
              className={PLAIN}
            >
              <X className="size-4" aria-hidden="true" />
              {t("Quitar contacto {0}", { 0: at + 1 })}
            </button>
          )}
        </Part>
      ))}
      <Problem>{wrong[CONTACTS] ?? ""}</Problem>
      {contacts.length ? null : (
        <p className="text-sm text-muted">{t("Todavía no tiene contactos.")}</p>
      )}
      {locked || contacts.length >= MOST_CONTACTS ? null : (
        <button
          type="button"
          onClick={() => set({ contacts: [...contacts, NOBODY] })}
          className={PLAIN}
        >
          <Plus className="size-4" aria-hidden="true" />
          {t("Añadir contacto")}
        </button>
      )}
    </>
  );
}

type Make = ReturnType<Catalog["make"]>;
/** Chosen by its name, and not by its id. */
const named = (make: Make) =>
  make &&
  (async (name: string) => {
    const made = await make(name);
    return "error" in made ? made : { id: made.name };
  });
