import type { Column } from "@/components/modules/use-columns";
import { moment } from "@/components/modules/text";
import { SEX_NAMES, type Patient } from "@/domain/clinic";
import { t } from "@/app/i18n";
import { State } from "./parts";
import { ageText, dayOf, nameOf, shortPaper } from "./text";

const ABOUT = {
  number: { id: "number", name: "N.º historia", cell: (one) => String(one.number ?? "") },
  name: { id: "name", name: "Nombre", cell: nameOf, long: true },
  age: { id: "age", name: "Edad", cell: ageText },
  born: {
    id: "born",
    name: "Nacimiento",
    cell: (one) => (one.born ? `${dayOf(one.born)} · ${ageText(one)}` : ageText(one)),
  },
  sex: { id: "sex", name: "Sexo", cell: (one) => t(SEX_NAMES[one.sex]) },
  document: {
    id: "document",
    name: "Documento",
    cell: (one) => one.documents.slice(0, 1).map(shortPaper).join(""),
  },
  phone: { id: "phone", name: "Teléfono", cell: (one) => one.phone },
} satisfies Record<string, Column<Patient>>;

/** All that is known of a patient may be a column. */
export const PATIENT_COLUMNS: Column<Patient>[] = [
  { ...ABOUT.number, sorts: ["number", "-number"] },
  ABOUT.name,
  { id: "given", name: "Nombres", cell: (one) => one.given, extra: true },
  { id: "family", name: "Apellidos", cell: (one) => one.family, extra: true },
  ABOUT.document,
  {
    id: "documents",
    name: "Todos los documentos",
    cell: (one) => one.documents.map(shortPaper).join(", "),
    extra: true,
    long: true,
  },
  ABOUT.born,
  { ...ABOUT.age, extra: true },
  { ...ABOUT.sex, extra: true },
  { ...ABOUT.phone, name: "Contacto", cell: (one) => one.phone || one.email },
  { id: "state", name: "Estado", cell: (one) => <State patient={one} /> },
  { id: "email", name: "Correo electrónico", cell: (one) => one.email, extra: true, long: true },
  { id: "address", name: "Dirección", cell: (one) => one.address, extra: true, long: true },
  {
    id: "contact",
    name: "A quién avisar",
    cell: (one) =>
      one.contacts
        .slice(0, 1)
        .flatMap(({ name, relation, phone }) => [name, t(relation), phone])
        .filter(Boolean)
        .join(" · "),
    extra: true,
    long: true,
  },
  { id: "created", name: "Registro", cell: (one) => moment(one.createdAt), extra: true },
  {
    id: "updated",
    name: "Última modificación",
    cell: (one) => moment(one.updatedAt),
    sorts: ["-updated", "updated"],
    extra: true,
  },
];

/** Not everybody has a record: whether they do is said first. */
export const PERSON_COLUMNS: Column<Patient>[] = [
  ABOUT.name,
  ...PATIENT_COLUMNS.filter(({ id }) => id !== "name" && id !== "number"),
  { ...ABOUT.number, extra: true },
];
