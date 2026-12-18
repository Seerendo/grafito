/** Pure file-size and quota-allocation helpers; see server/space.ts. */

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(1).replace(/\.0$/, "")} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Validate that individual member quotas and their sum do not exceed the portfolio quota. */
export function checkShares(portfolio: number | null, members: Map<string, number>): string | null {
  if (portfolio === null) return null;
  let sum = 0;
  for (const bytes of members.values()) {
    if (bytes > portfolio)
      return `Ningún usuario puede tener más que el portafolio (${formatBytes(portfolio)}).`;
    sum += bytes;
  }
  if (sum > portfolio) {
    return `Lo repartido (${formatBytes(sum)}) pasa del espacio del portafolio (${formatBytes(portfolio)}).`;
  }
  return null;
}

/** Units a storage limit is written in. */
export const SIZE_UNITS = { MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 } as const;
export type SizeUnit = keyof typeof SIZE_UNITS;

/**
 * A limit as an amount and the largest unit that writes it with at most one decimal. Integer
 * arithmetic only: a remainder against a tenth of a GB is a float and is never exactly zero.
 */
export function splitSize(bytes: number | null): { amount: string; unit: SizeUnit } {
  if (bytes === null) return { amount: "", unit: "GB" };
  for (const unit of ["TB", "GB"] as const) {
    const size = SIZE_UNITS[unit];
    if (bytes >= size && (bytes * 10) % size === 0)
      return { amount: String((bytes * 10) / size / 10), unit };
  }
  return { amount: String(Math.round(bytes / SIZE_UNITS.MB)), unit: "MB" };
}

/** The bytes of an amount typed in a unit; null for an empty amount, NaN for a wrong one. */
export function sizeBytes(amount: string, unit: SizeUnit): number | null {
  const clean = amount.trim().replace(",", ".");
  if (!clean) return null;
  const number = Number(clean);
  if (!Number.isFinite(number) || number < 0) return Number.NaN;
  return Math.round(number * SIZE_UNITS[unit]);
}

/** A saved limit written in another unit (up to three decimals); empty when there is none. */
export function convertSize(bytes: number | null, to: SizeUnit): string {
  if (bytes === null) return "";
  return String(Math.round((bytes / SIZE_UNITS[to]) * 1000) / 1000);
}
