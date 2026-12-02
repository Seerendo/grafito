/**
 * The file retention policy: after how long untouched documents are deleted for good, from
 * everything (no trash). Relative imports allow direct Node tests.
 */

export const RETENTION_UNITS = ["never", "minutes", "hours", "days", "months", "years"] as const;
export type RetentionUnit = (typeof RETENTION_UNITS)[number];

/** files: uploaded files (and tables, drawings); all: notes too. */
export type RetentionScope = "files" | "all";

export type RetentionPolicy = { amount: number; unit: RetentionUnit; scope: RetentionScope };

export const NO_RETENTION: RetentionPolicy = { amount: 0, unit: "never", scope: "files" };

/** A stored or sent policy, or null when it makes no sense. */
export function parseRetention(raw: unknown): RetentionPolicy | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const unit = RETENTION_UNITS.find((item) => item === value.unit);
  const scope = value.scope === "all" ? "all" : value.scope === "files" ? "files" : null;
  if (!unit || !scope) return null;
  if (unit === "never") return { amount: 0, unit, scope };
  const amount = Number(value.amount);
  if (!Number.isInteger(amount) || amount < 1 || amount > 100_000) return null;
  return { amount, unit, scope };
}

/**
 * The moment before which a document's last change makes it expire, or null when nothing ever
 * expires. Months and years follow the calendar (a month ago is the same day last month).
 */
export function retentionCutoff(policy: RetentionPolicy, now: number): number | null {
  if (policy.unit === "never" || policy.amount < 1) return null;
  const date = new Date(now);
  switch (policy.unit) {
    case "minutes":
      return now - policy.amount * 60_000;
    case "hours":
      return now - policy.amount * 3_600_000;
    case "days":
      return now - policy.amount * 86_400_000;
    case "months":
      date.setUTCMonth(date.getUTCMonth() - policy.amount);
      return date.getTime();
    case "years":
      date.setUTCFullYear(date.getUTCFullYear() - policy.amount);
      return date.getTime();
  }
}

/** How often the sweep runs: short periods are checked every minute, long ones every hour. */
export function sweepEvery(policy: RetentionPolicy): number {
  if (policy.unit === "minutes" || policy.unit === "hours") return 60_000;
  return 10 * 60_000;
}
