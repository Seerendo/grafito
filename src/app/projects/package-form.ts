import { t } from "@/app/i18n";
import { fieldOf, FIELD_LABEL, labelsOf, readMinutes, showMinutes } from "@/app/projects/work";
import { LEVEL_LABEL, LEVELS } from "@/domain/classification";
import { isEmpty, nameOf } from "@/domain/projects/fields";
import type { packageChoices, ReadPackage } from "@/server/projects/package-parts";
import type { PackagePatch, Step } from "@/server/projects/packages";

/** The fields of a package as its forms hold them, and what a step still lacks. */

export type Form = Awaited<ReturnType<typeof packageChoices>>;
export type Option = { id: string; name: string };
export type Lists = { form: Form | null; people: Option[] };

export const DAYS = new Set([
  "startDate",
  "endDate",
  "deadline",
  "notBefore",
  "actualStart",
  "actualEnd",
]);
const MINUTES = new Set(["estimatedMinutes", "remainingMinutes"]);
const NUMBERS = new Set(["durationDays", "allocationPercent", "storyPoints", "progress"]);
/** Who says the dates of a package, and what its duration comes from. */
export const PLAN_CHOICES: Record<string, Record<string, string>> = {
  scheduleMode: { manual: "Manual", auto: "Automática" },
  durationFrom: { fixed: "Sus días", effort: "Su esfuerzo" },
};
export const LONG = new Set(["description", "acceptance"]);
export const KIND_OF: Record<string, string> = {
  priorityId: "priority",
  severityId: "severity",
  resolutionId: "resolution",
};
export const NONE: Record<string, string> = {
  priorityId: "Sin prioridad",
  severityId: "Sin gravedad",
  resolutionId: "Sin resolución",
  assigneeId: "Nadie",
  responsibleId: "Nadie",
  teamId: "Ningún equipo",
  classification: "La del proyecto",
  foundVersionId: "Ninguna",
  targetVersionId: "Ninguna",
  sprintId: "Ninguno",
};

/** What a field can be chosen from; null, when it is written. A closed version is not offered. */
export function optionsOf(field: string, { form, people }: Lists): Option[] | null {
  const named = (list: Option[]) => list.map((one) => ({ id: one.id, name: t(one.name) }));
  if (PLAN_CHOICES[field])
    return Object.entries(PLAN_CHOICES[field]).map(([id, name]) => ({ id, name: t(name) }));
  if (field === "typeId") return named(form?.types ?? []);
  if (KIND_OF[field])
    return named(form?.choices.filter((one) => one.kind === KIND_OF[field]) ?? []);
  if (field === "assigneeId" || field === "responsibleId") return people;
  if (field === "teamId") return form?.teams ?? [];
  if (field === "classification")
    return LEVELS.map((level) => ({ id: level, name: t(LEVEL_LABEL[level]) }));
  if (field === "foundVersionId" || field === "targetVersionId")
    return form?.versions.filter((one) => one.state !== "closed") ?? [];
  if (field === "sprintId") return form?.sprints ?? [];
  return null;
}

/** A field of the package as the form holds it: text. */
export function valueOf(pkg: ReadPackage, field: string): string {
  if (field === "foundVersionId") return pkg.foundVersion?.id ?? "";
  if (field === "targetVersionId") return pkg.targetVersion?.id ?? "";
  if (field === "sprintId") return pkg.sprint?.id ?? "";
  const value = (pkg as unknown as Record<string, unknown>)[field];
  return Array.isArray(value) ? value.join(", ") : textOf(field, value);
}
/** One value, as it is written: the effort as «1h 30m». */
export function textOf(field: string, value: unknown): string {
  if (typeof value === "number") return MINUTES.has(field) ? showMinutes(value) : String(value);
  return typeof value === "string" ? value : "";
}

/** The evidences a package has, files and documents. */
export const evidenceIn = (pkg: ReadPackage) =>
  pkg.files.filter((file) => file.evidence).length +
  pkg.documents.filter((document) => document.purpose === "evidence").length;

/** What a step asks that is not there yet: columns, and custom fields of the form. */
export function lacking(pkg: ReadPackage, step: Step) {
  const columns = [...new Set(step.fields.map(fieldOf))].filter(
    (field) => field in FIELD_LABEL && field !== "resolutionId" && !valueOf(pkg, field),
  );
  const custom = pkg.form.filter(
    (item) =>
      step.fields.includes(nameOf(item.field.id)) &&
      isEmpty(Object.hasOwn(pkg.fields, item.field.id) ? pkg.fields[item.field.id] : null),
  );
  return { columns, custom };
}

/** Whether a step needs its dialog, to ask or to warn of something, before it is taken. */
export function asks(pkg: ReadPackage, step: Step): boolean {
  const { columns, custom } = lacking(pkg, step);
  return (
    step.comment ||
    step.closes ||
    step.approval ||
    columns.length > 0 ||
    custom.length > 0 ||
    step.evidence > evidenceIn(pkg) ||
    (step.childrenClosed && pkg.children.some((child) => !child.closed))
  );
}

export const NOT_NUMBER =
  "Eso no es un número que se entienda. El esfuerzo se escribe como «1h 30m» o «90».";
export const hasNaN = (patch: PackagePatch) =>
  Object.values(patch).some((value) => Number.isNaN(value));
/** The whole numbers the server takes in each one (server/projects/shapes.ts). */
const RANGE: Record<string, readonly [number, number]> = {
  progress: [0, 100],
  durationDays: [1, 3660],
  storyPoints: [0, 1000],
};
/** What is wrong with a number as it is written, said before it is sent; null, when nothing is. */
export function troubleOf(field: string, value: string): string | null {
  const written = Object.values(patchOf(field, value))[0];
  const range = RANGE[field];
  if (range && typeof written === "number")
    return Number.isInteger(written) && written >= range[0] && written <= range[1]
      ? null
      : t("Escribe un número entero de {0} a {1}.", { 0: range[0], 1: range[1] });
  return Number.isNaN(written) ? t(NOT_NUMBER) : null;
}
/** And back, as the server takes it; NaN, when a number is not one. */
export function patchOf(field: string, value: string): PackagePatch {
  if (field === "labels") return { labels: labelsOf(value) };
  if (MINUTES.has(field)) return { [field]: readMinutes(value) };
  if (NUMBERS.has(field))
    return { [field]: value.trim() ? Number(value.replace(/%\s*$/, "")) : null };
  const written = field === "title" || LONG.has(field) || field === "typeId";
  return { [field]: written ? value : value || null };
}
