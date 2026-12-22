import { intl, t } from "@/app/i18n";
import {
  cellRefs,
  chosenOptions,
  isRefType,
  isVaultRef,
  type CellValue,
  type TableField,
} from "@/domain/vault/table";
import type { Reader } from "./TableDashboard";

/** Formats are dear to make and cells are many. */
let made: { locale: string; number: Intl.NumberFormat; date: Intl.DateTimeFormat } | null = null;
function formats() {
  const locale = intl();
  if (made?.locale !== locale)
    made = {
      locale,
      number: new Intl.NumberFormat(locale),
      date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }),
    };
  return made;
}

/** What a cell says, as the table shows it. */
export function cellText(
  field: TableField,
  value: CellValue,
  read: Pick<Reader, "refTextOf" | "labelOf">,
): string {
  if (value === null || value === undefined) return "";
  if ((field.type === "number" || field.type === "formula") && typeof value === "number")
    return formats().number.format(value);
  if (
    typeof value === "string" &&
    (field.type === "date" || (field.type === "formula" && /^\d{4}-\d{2}-\d{2}$/.test(value)))
  ) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00`);
    return Number.isNaN(date.getTime()) ? value : formats().date.format(date);
  }
  if (field.type === "checkbox" || (field.type === "formula" && typeof value === "boolean"))
    return value ? t("Sí") : "";
  if ((field.type === "link" || field.type === "file") && Array.isArray(value))
    return (value as unknown[]).filter(isVaultRef).map(read.labelOf).join(", ");
  if (isRefType(field.type)) return cellRefs(value).map(read.refTextOf(field)).join(", ");
  if (field.type === "select") return chosenOptions(value).join(", ");
  return String(value);
}
