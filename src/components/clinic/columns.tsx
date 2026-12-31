import type { Column } from "@/components/modules/use-columns";
import { moment } from "@/components/modules/text";
import {
  DOCUMENT_NAMES,
  KIND_NAMES,
  SEX_NAMES,
  type Admission,
  type Patient,
  type PatientDocument,
} from "@/domain/clinic";
import { t } from "@/app/i18n";
import { Status } from "./parts";
import { ageText, dayOf, nameOf } from "./text";

const paper = (of: PatientDocument["type"]) => (patient: Patient) =>
  patient.documents
    .filter((one) => one.type === of)
    .map((one) => one.number)
    .join(", ");

const ABOUT = {
  number: { id: "number", name: "N.º", cell: (one) => String(one.number) },
  name: { id: "name", name: "Paciente", cell: nameOf },
  age: { id: "age", name: "Edad", cell: ageText },
  born: {
    id: "born",
    name: "Fecha de nacimiento",
    cell: (one) => (one.born ? dayOf(one.born) : ""),
  },
  sex: { id: "sex", name: "Sexo", cell: (one) => t(SEX_NAMES[one.sex]) },
  document: { id: "document", name: DOCUMENT_NAMES.national, cell: paper("national") },
  phone: { id: "phone", name: "Teléfono", cell: (one) => one.phone },
} satisfies Record<string, Column<Patient>>;

/** All that is known of a patient may be a column. */
export const PATIENT_COLUMNS: Column<Patient>[] = [
  { ...ABOUT.number, sorts: ["number", "-number"] },
  ABOUT.name,
  { id: "given", name: "Nombres", cell: (one) => one.given, extra: true },
  { id: "family", name: "Apellidos", cell: (one) => one.family, extra: true },
  ABOUT.document,
  { id: "passport", name: DOCUMENT_NAMES.passport, cell: paper("passport"), extra: true },
  { id: "other", name: DOCUMENT_NAMES.other, cell: paper("other"), extra: true },
  ABOUT.age,
  { ...ABOUT.born, extra: true },
  ABOUT.sex,
  ABOUT.phone,
  { id: "email", name: "Correo electrónico", cell: (one) => one.email, extra: true, long: true },
  { id: "address", name: "Dirección", cell: (one) => one.address, extra: true, long: true },
  {
    id: "contact",
    name: "A quién avisar",
    cell: (one) =>
      [one.contactName, one.contactRelation, one.contactPhone].filter(Boolean).join(" · "),
    extra: true,
    long: true,
  },
  { id: "created", name: "Registro", cell: (one) => moment(one.createdAt), extra: true },
  {
    id: "updated",
    name: "Última modificación",
    cell: (one) => moment(one.updatedAt),
    sorts: ["-updated", "updated"],
  },
];

const ofPatient = ({ cell, ...column }: Column<Patient>, extra = false): Column<Admission> => ({
  ...column,
  cell: (one) => cell(one.patient),
  extra,
});
const at = (time: number | null) => (time === null ? "" : moment(time));

export const ADMISSION_COLUMNS: Column<Admission>[] = [
  { id: "arrived", name: "Llegada", cell: (one) => at(one.arrivedAt) },
  ofPatient(ABOUT.number, true),
  ofPatient(ABOUT.name),
  { id: "status", name: "Estado", cell: (one) => <Status status={one.status} /> },
  ofPatient(ABOUT.document),
  ofPatient(ABOUT.age),
  ofPatient(ABOUT.born, true),
  ofPatient(ABOUT.sex, true),
  ofPatient(ABOUT.phone, true),
  {
    id: "kind",
    name: "Tipo de atención",
    cell: (one) => (
      <span className={one.kind === "emergency" ? "font-medium text-danger" : ""}>
        {t(KIND_NAMES[one.kind])}
      </span>
    ),
  },
  { id: "service", name: "Servicio", cell: (one) => one.service },
  { id: "reason", name: "Motivo", cell: (one) => one.reason, long: true },
  { id: "started", name: "Inicio", cell: (one) => at(one.startedAt), extra: true },
  { id: "ended", name: "Fin", cell: (one) => at(one.endedAt), extra: true },
  { id: "centre", name: "Organización", cell: (one) => one.centre, extra: true },
];
