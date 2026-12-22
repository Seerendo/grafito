import { intl, t } from "@/app/i18n";
import { dateBucket, type DateUnit, type Group } from "@/domain/vault/pivot";
import {
  cellRefs,
  chosenOptions,
  isRefType,
  isVaultRef,
  refKey,
  type CellValue,
  type TableField,
  type TableRow,
} from "@/domain/vault/table";
import type { Reader } from "./TableDashboard";
import { numbers } from "./widget-format";

/** What the rows of a table are grouped and filtered by. */

export const isDay = (value: CellValue): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

export function bucketLabel(bucket: string, unit: DateUnit): string {
  if (unit === "year") return bucket;
  if (unit === "quarter") return `${t(`T${bucket.slice(6)}`)} ${bucket.slice(0, 4)}`;
  const date = new Date(`${unit === "month" ? `${bucket}-01` : bucket}T00:00:00`);
  return new Intl.DateTimeFormat(intl(), {
    ...(unit === "day" ? { day: "numeric" } : {}),
    month: "short",
    year: "numeric",
  }).format(date);
}

/** The groups a row falls in by a column; each group is made once, however many rows it has. */
export function grouper(
  field: TableField,
  unit: DateUnit,
  read: Reader,
): (row: TableRow) => Group[] {
  const known = new Map<string, Group>();
  const group = (key: string, make: () => Omit<Group, "key">) => {
    let made = known.get(key);
    if (!made) known.set(key, (made = { key, ...make() }));
    return made;
  };
  const none = [{ key: "", label: t("(vacío)"), order: "" }];
  const choices = new Map((field.choices ?? []).map((choice, index) => [choice, index]));
  const text = read.refTextOf(field);
  const format = numbers();
  return (row) => {
    const value = read.cellOf(row, field);
    if (field.type === "checkbox" || typeof value === "boolean")
      return [
        value
          ? group("1", () => ({ label: t("Sí"), order: 0 }))
          : group("0", () => ({ label: t("No"), order: 1 })),
      ];
    if (value === null || value === undefined || value === "") return none;
    if (field.type === "select") {
      const chosen = chosenOptions(value);
      if (!chosen.length) return none;
      return chosen.map((choice) =>
        group(choice, () => ({ label: choice, order: choices.get(choice) ?? choices.size })),
      );
    }
    if (isRefType(field.type)) {
      const refs = cellRefs(value);
      if (!refs.length) return none;
      return refs.map((ref) =>
        group(refKey("", ref), () => ({ label: text(ref), order: text(ref) })),
      );
    }
    if (Array.isArray(value)) {
      const refs = (value as unknown[]).filter(isVaultRef);
      if (!refs.length) return none;
      return refs.map((ref) =>
        group(ref.id, () => ({ label: read.labelOf(ref), order: read.labelOf(ref) })),
      );
    }
    if (isDay(value) && (field.type === "date" || field.type === "formula")) {
      const bucket = dateBucket(value, unit);
      return [group(bucket, () => ({ label: bucketLabel(bucket, unit), order: bucket }))];
    }
    if (typeof value === "number")
      return [group(String(value), () => ({ label: format(value), order: value }))];
    const label = String(value).trim();
    return label ? [group(label.toLowerCase(), () => ({ label, order: label }))] : none;
  };
}
