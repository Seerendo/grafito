import { z } from "zod";

/** What a report asks for, as it is sent and as a template keeps it; its rules, in report.ts. */

export const MOST_ROWS = 3;
export const MOST_COLUMNS = 2;

const name = z.string().min(1).max(90);
const day = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);
export const reportSchema = z.strictObject({
  /** A table that crosses them, or the packages themselves under their groups. */
  form: z.enum(["cross", "list"]).default("cross"),
  rows: z.array(name).max(MOST_ROWS).default([]),
  columns: z.array(name).max(MOST_COLUMNS).default([]),
  measures: z.array(name).min(1).max(6).default(["count"]),
  /** Of a list, what is said of each package. */
  fields: z.array(name).max(20).default([]),
  /** The hours that count: those of these days. */
  from: day.default(""),
  to: day.default(""),
});
export type Report = z.infer<typeof reportSchema>;
