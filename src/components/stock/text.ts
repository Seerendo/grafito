import { intl } from "@/app/i18n";

export const amount = (quantity: number, unit = "") =>
  `${quantity.toLocaleString(intl(), { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ""}`;
