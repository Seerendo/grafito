import { intl, t } from "@/app/i18n";
import {
  ageOn,
  documentCode,
  documentName,
  fullName,
  SEX_NAMES,
  type Patient,
  type PatientData,
  type PatientDocument,
} from "@/domain/clinic";
import type { AppointmentStatus } from "@/domain/clinic-agenda";

export const nameOf = (patient: PatientData): string => fullName(patient) || t("Sin identificar");

const pad = (value: number) => String(value).padStart(2, "0");
/** The day here, as it is kept. */
export const today = (now = new Date()): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export const dayOf = (born: string): string =>
  new Date(`${born}T12:00:00`).toLocaleDateString(intl(), {
    day: "numeric",
    month: "short",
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

/** A document as it fits in a list. */
export const shortPaper = (one: PatientDocument): string =>
  [documentCode(one) || t(documentName(one)), one.number].join(" ");

/** What tells one patient from another in a list. */
export const aboutOf = (patient: Patient): string =>
  [
    ageText(patient),
    t(SEX_NAMES[patient.sex]),
    ...patient.documents.slice(0, 1).map(shortPaper),
  ].join(" · ");

/** What was looked for and is not there begins the new one. */
export const startOf = (query: string): Partial<PatientData> => {
  const text = query.trim();
  if (/\d/.test(text)) return { documents: [{ type: "national", number: text.slice(0, 40) }] };
  const [given = "", ...family] = text.split(/\s+/);
  return { given, family: family.join(" ") };
};

export const APPOINTMENT_LOOKS: Record<AppointmentStatus, string> = {
  booked: "border-accent/60 bg-accent/10 text-fg",
  arrived: "border-accent bg-accent text-accent-fg",
  fulfilled: "border-line bg-elevated text-muted",
  noshow: "border-danger/60 bg-surface text-danger",
  cancelled: "border-line bg-surface text-faint line-through",
};
