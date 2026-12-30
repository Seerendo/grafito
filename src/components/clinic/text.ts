import { intl, t } from "@/app/i18n";
import {
  ageOn,
  DOCUMENT_NAMES,
  fullName,
  SEX_NAMES,
  type Patient,
  type PatientData,
} from "@/domain/clinic";

export const nameOf = (patient: PatientData): string => fullName(patient) || t("Sin identificar");

const pad = (value: number) => String(value).padStart(2, "0");
/** The day here, as it is kept. */
export const today = (now = new Date()): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export const dayOf = (born: string): string =>
  new Date(`${born}T12:00:00`).toLocaleDateString(intl(), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

export function ageText({ born, bornAbout }: PatientData): string {
  if (!born) return t("Edad desconocida");
  const { count, unit } = ageOn(born, today());
  const age =
    unit === "y"
      ? count === 1
        ? t("1 año")
        : t("{0} años", { 0: count })
      : unit === "m"
        ? count === 1
          ? t("1 mes")
          : t("{0} meses", { 0: count })
        : count === 1
          ? t("1 día")
          : t("{0} días", { 0: count });
  return bornAbout ? t("{0} aprox.", { 0: age }) : age;
}

/** What tells one patient from another in a list. */
export const aboutOf = (patient: Patient): string =>
  [
    ageText(patient),
    t(SEX_NAMES[patient.sex]),
    ...patient.documents.slice(0, 1).map((one) => `${t(DOCUMENT_NAMES[one.type])} ${one.number}`),
  ].join(" · ");
