import { ageOn, type PatientData } from "./clinic.ts";
import type { CatalogKind } from "./clinic-agenda.ts";

/**
 * What is asked of a patient, by the tabs of their form. It is kept sealed with the rest of who
 * they are, so a field is never a column: one more, or one that comes to be required, changes
 * nothing of what is in the database.
 */
export type PatientField = {
  key: string;
  label: string;
  /** `text` if it is not said. */
  kind?: "text" | "catalog" | "day" | "number" | "tel" | "email" | "yes" | "percent";
  catalog?: CatalogKind;
  /** The field its choices are of: the cantons of that province. */
  within?: string;
  most?: number;
  wide?: true;
  /** It is one of `PatientData`, and not of `more`. */
  core?: true;
  /** Whether it makes sense for them; what was written in it is kept. */
  when?: (data: PatientData) => boolean;
};
export type PatientPart = { name: string; fields: readonly PatientField[] };
export type PatientPane = { id: string; name: string; parts: readonly PatientPart[] };

export const ECUADORIAN = "nationality-01";
export const ECUADOR = "country-EC";
const INDIGENOUS = "ethnicity-01";
const KICHWA = "people-01";
const ALONE = ["civil-01", "civil-03", "civil-04"];
/** Up to this age somebody answers for them. */
const CHILD = 10;

/** What a field says, or "". */
export const saidOf = (data: PatientData, { key, core }: PatientField): string =>
  core ? String((data as unknown as Record<string, unknown>)[key] ?? "") : (data.more[key] ?? "");

const today = () => new Date().toISOString().slice(0, 10);
const child = ({ born }: PatientData): boolean => {
  if (!born) return false;
  const { count, unit } = ageOn(born, today());
  return unit !== "y" || count <= CHILD;
};
const local = (key: string) => (data: PatientData) =>
  !data.more[key] || data.more[key] === ECUADORIAN || data.more[key] === ECUADOR;
const foreign = (key: string) => (data: PatientData) => !local(key)(data);
const both =
  (...rules: ((data: PatientData) => boolean)[]) =>
  (data: PatientData) =>
    rules.every((rule) => rule(data));
const represented = (data: PatientData) => child(data) || data.more.represented === "yes";
const disabled = (data: PatientData) => data.more.disabled === "yes";
const covered = (data: PatientData) => Boolean(data.more.insurance);

const place = (start: string, when: (data: PatientData) => boolean): readonly PatientField[] => [
  { key: `${start}Province`, label: "Provincia", kind: "catalog", catalog: "province", when },
  {
    key: `${start}Canton`,
    label: "Cantón",
    kind: "catalog",
    catalog: "canton",
    within: `${start}Province`,
    when,
  },
  {
    key: `${start}Parish`,
    label: "Parroquia",
    kind: "catalog",
    catalog: "parish",
    within: `${start}Canton`,
    when,
  },
];
const paper = (
  start: string,
  [type, number]: readonly [type: string, number: string],
  when?: (data: PatientData) => boolean,
): readonly PatientField[] => [
  { key: `${start}PaperType`, label: type, kind: "catalog", catalog: "document", when },
  { key: `${start}Paper`, label: number, most: 40, when },
];

export const PATIENT_PANES: readonly PatientPane[] = [
  {
    id: "personal",
    name: "Datos personales",
    parts: [
      {
        name: "Datos personales",
        fields: [
          { key: "prefix", label: "Prefijo", kind: "catalog", catalog: "prefix" },
          { key: "suffix", label: "Sufijo", kind: "catalog", catalog: "suffix" },
          { key: "civil", label: "Estado civil", kind: "catalog", catalog: "civil" },
          { key: "paperExpires", label: "Vencimiento del documento", kind: "day" },
        ],
      },
      {
        name: "Teléfonos y correo",
        fields: [
          { key: "phone", label: "Celular", kind: "tel", most: 60, core: true },
          { key: "phoneHome", label: "Teléfono de casa", kind: "tel", most: 60 },
          { key: "phoneWork", label: "Teléfono del trabajo", kind: "tel", most: 60 },
          { key: "email", label: "Correo electrónico", kind: "email", most: 160, core: true },
        ],
      },
    ],
  },
  {
    id: "birth",
    name: "Datos de nacimiento",
    parts: [
      {
        name: "Nacimiento",
        fields: [
          { key: "born", label: "Fecha de nacimiento", kind: "day", core: true },
          { key: "nationality", label: "Nacionalidad", kind: "catalog", catalog: "nationality" },
          ...place("birth", local("nationality")),
          {
            key: "birthPlace",
            label: "Lugar de nacimiento",
            most: 120,
            when: foreign("nationality"),
          },
        ],
      },
    ],
  },
  {
    id: "home",
    name: "Datos de residencia",
    parts: [
      {
        name: "Residencia",
        fields: [
          { key: "country", label: "País de residencia", kind: "catalog", catalog: "country" },
          {
            key: "stay",
            label: "Motivo de residencia",
            kind: "catalog",
            catalog: "stay",
            when: both(foreign("nationality"), local("country")),
          },
          ...place("home", local("country")),
          { key: "district", label: "Barrio", most: 120 },
        ],
      },
      {
        name: "Dirección",
        fields: [
          { key: "address", label: "Calle principal", most: 300, wide: true, core: true },
          { key: "houseNumber", label: "Número de casa", most: 20 },
          { key: "sideStreet", label: "Calle secundaria", most: 200 },
          { key: "landmark", label: "Referencia", most: 200, wide: true },
          { key: "postcode", label: "Código postal", most: 10 },
        ],
      },
    ],
  },
  {
    id: "extra",
    name: "Datos adicionales",
    parts: [
      {
        name: "Autoidentificación",
        fields: [
          {
            key: "ethnicity",
            label: "Autoidentificación étnica",
            kind: "catalog",
            catalog: "ethnicity",
            when: local("nationality"),
          },
          {
            key: "people",
            label: "Nacionalidad étnica",
            kind: "catalog",
            catalog: "people",
            when: both(local("nationality"), ({ more }) => more.ethnicity === INDIGENOUS),
          },
          {
            key: "kichwa",
            label: "Pueblo kichwa",
            kind: "catalog",
            catalog: "kichwa",
            when: both(
              local("nationality"),
              ({ more }) => more.ethnicity === INDIGENOUS && more.people === KICHWA,
            ),
          },
          { key: "language", label: "Idioma nativo", kind: "catalog", catalog: "language" },
          { key: "language2", label: "Idioma secundario", kind: "catalog", catalog: "language" },
          { key: "religion", label: "Religión", kind: "catalog", catalog: "religion" },
        ],
      },
      {
        name: "Estudios y trabajo",
        fields: [
          { key: "schooling", label: "Nivel de educación", kind: "catalog", catalog: "schooling" },
          {
            key: "schooled",
            label: "Estado del nivel de educación",
            kind: "catalog",
            catalog: "schooled",
          },
          { key: "occupation", label: "Ocupación", kind: "catalog", catalog: "occupation" },
          {
            key: "profession",
            label: "Profesión principal",
            kind: "catalog",
            catalog: "profession",
          },
          {
            key: "employer",
            label: "Tipo de empresa donde trabaja",
            kind: "catalog",
            catalog: "employer",
          },
        ],
      },
      {
        name: "Cobertura de salud",
        fields: [
          {
            key: "insurance",
            label: "Seguro de salud principal",
            kind: "catalog",
            catalog: "insurance",
          },
          {
            key: "insurance2",
            label: "Seguro de salud secundario",
            kind: "catalog",
            catalog: "insurance",
          },
          {
            key: "coverageSeen",
            label: "Fecha de consulta de la cobertura",
            kind: "day",
            when: covered,
          },
          { key: "holder", label: "Nombre del titular", most: 160, when: covered },
          ...paper(
            "holder",
            ["Tipo de identificación del titular", "Número de identificación del titular"],
            covered,
          ),
        ],
      },
      {
        name: "Familia",
        fields: [
          {
            key: "spouse",
            label: "Nombre del cónyuge",
            most: 160,
            when: ({ more }) => Boolean(more.civil) && !ALONE.includes(more.civil!),
          },
          { key: "siblingOrder", label: "Lugar que ocupa entre los hermanos", kind: "number" },
          { key: "father", label: "Nombre del padre", most: 160 },
          { key: "mother", label: "Nombre de la madre", most: 160 },
          ...paper("mother", [
            "Tipo de identificación de la madre",
            "Número de identificación de la madre",
          ]),
        ],
      },
      {
        name: "Beneficios y archivo",
        fields: [
          {
            key: "benefit",
            label: "Tipo de bono que recibe",
            kind: "catalog",
            catalog: "benefit",
          },
          { key: "file", label: "Número de archivo", most: 20 },
          { key: "disabled", label: "Tiene una discapacidad", kind: "yes" },
          { key: "disability", label: "Tipo de discapacidad", most: 120, when: disabled },
          {
            key: "disabilityPart",
            label: "Porcentaje de discapacidad",
            kind: "percent",
            when: disabled,
          },
        ],
      },
    ],
  },
  {
    id: "representative",
    name: "Datos del representante",
    parts: [
      {
        name: "Representante",
        fields: [
          {
            key: "represented",
            label: "Requiere representante",
            kind: "yes",
            when: (data) => !child(data),
          },
          ...paper("rep", ["Tipo de identificación", "Número de identificación"], represented),
          { key: "repGiven", label: "Nombres", most: 120, when: represented },
          { key: "repFamily", label: "Apellidos", most: 120, when: represented },
          {
            key: "repRelation",
            label: "Parentesco",
            kind: "catalog",
            catalog: "relation",
            when: represented,
          },
          {
            key: "repCivil",
            label: "Estado civil",
            kind: "catalog",
            catalog: "civil",
            when: represented,
          },
          {
            key: "repNationality",
            label: "Nacionalidad",
            kind: "catalog",
            catalog: "nationality",
            when: represented,
          },
          { key: "repBorn", label: "Fecha de nacimiento", kind: "day", when: represented },
        ],
      },
      {
        name: "Teléfonos y correo",
        fields: [
          { key: "repPhone", label: "Celular", kind: "tel", most: 60, when: represented },
          {
            key: "repPhoneHome",
            label: "Teléfono de casa",
            kind: "tel",
            most: 60,
            when: represented,
          },
          {
            key: "repPhoneWork",
            label: "Teléfono del trabajo",
            kind: "tel",
            most: 60,
            when: represented,
          },
          {
            key: "repEmail",
            label: "Correo electrónico",
            kind: "email",
            most: 160,
            when: represented,
          },
        ],
      },
      {
        name: "Residencia",
        fields: [
          {
            key: "repCountry",
            label: "País de residencia",
            kind: "catalog",
            catalog: "country",
            when: represented,
          },
          ...place("rep", both(represented, local("repCountry"))),
          {
            key: "repAddress",
            label: "Calle principal",
            most: 300,
            wide: true,
            when: represented,
          },
          { key: "repSideStreet", label: "Calle secundaria", most: 200, when: represented },
          { key: "repLandmark", label: "Referencia", most: 200, when: represented },
        ],
      },
    ],
  },
  { id: "contacts", name: "Datos de contacto", parts: [] },
  {
    id: "ascription",
    name: "Adscripción",
    parts: [
      {
        name: "Adscripción",
        fields: [
          {
            key: "ascription",
            label: "Tipo de adscripción",
            kind: "catalog",
            catalog: "ascription",
            when: local("country"),
          },
          {
            key: "facility",
            label: "Establecimiento de salud",
            kind: "catalog",
            catalog: "facility",
            when: local("country"),
          },
          ...place("facility", local("country")),
          {
            key: "transport",
            label: "Medio de transporte",
            kind: "catalog",
            catalog: "transport",
            when: local("country"),
          },
          {
            key: "travel",
            label: "Tiempo de desplazamiento en minutos",
            kind: "number",
            when: local("country"),
          },
        ],
      },
    ],
  },
];

export const PATIENT_FIELDS: readonly PatientField[] = PATIENT_PANES.flatMap(({ parts }) =>
  parts.flatMap(({ fields }) => fields),
);
/** At least one of them, as a field that may be required. */
export const CONTACTS = "contacts";
export const MOST_CONTACTS = 5;
/** Those that an institution chooses whether to ask for. A yes or no is never missing. */
export const canRequire = ({ kind }: PatientField): boolean => kind !== "yes";
export const REQUIRABLE: readonly string[] = [
  ...PATIENT_FIELDS.filter(canRequire).map(({ key }) => key),
  CONTACTS,
];

/**
 * Of what an institution asks for, what is not there: nothing is asked of whoever is not
 * identified, nor what does not make sense for them.
 */
export function missingIn(data: PatientData, required: readonly string[]): string[] {
  if (data.unidentified) return [];
  const missing = PATIENT_FIELDS.filter(
    (field) =>
      canRequire(field) &&
      required.includes(field.key) &&
      (field.when?.(data) ?? true) &&
      !saidOf(data, field).trim(),
  ).map(({ key }) => key);
  if (required.includes(CONTACTS) && !data.contacts.length) missing.push(CONTACTS);
  return missing;
}

/** Whether what is written in a field is one of its kind. */
export function validSaid({ kind }: PatientField, said: string): boolean {
  if (!said) return true;
  if (kind === "number") return /^\d{1,4}$/.test(said);
  if (kind === "percent") return /^\d{1,3}$/.test(said) && Number(said) <= 100;
  if (kind === "yes") return said === "yes";
  if (kind === "email") return /^\S+@\S+$/.test(said);
  if (kind === "day")
    return /^\d{4}-\d{2}-\d{2}$/.test(said) && !Number.isNaN(Date.parse(`${said}T00:00:00Z`));
  return true;
}
