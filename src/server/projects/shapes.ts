import { z } from "zod";
import { LEVELS } from "@/domain/classification";

/** The shapes of what comes in about a package, for the interface and for REST. */

export const id = z.string().min(1).max(80);
export const day = z.iso.date();
export const text = z.string().max(50_000);

export const packageFields = {
  title: z.string().max(1000),
  description: text,
  acceptance: text,
  parentId: id.nullable(),
  priorityId: id.nullable(),
  severityId: id.nullable(),
  resolutionId: id.nullable(),
  assigneeId: id.nullable(),
  responsibleId: id.nullable(),
  teamId: id.nullable(),
  classification: z.enum(LEVELS).nullable(),
  startDate: day.nullable(),
  endDate: day.nullable(),
  deadline: day.nullable(),
  labels: z.array(z.string().max(80)).max(50),
  foundVersionId: id.nullable(),
  targetVersionId: id.nullable(),
  reserved: z.boolean(),
  scheduleMode: z.enum(["manual", "auto"]),
  durationDays: z.number().int().min(1).max(3660).nullable(),
  durationFrom: z.enum(["fixed", "effort"]),
  notBefore: day.nullable(),
  actualStart: day.nullable(),
  actualEnd: day.nullable(),
  /** Up to 100,000 hours. */
  estimatedMinutes: z.number().int().min(0).max(6_000_000).nullable(),
  remainingMinutes: z.number().int().min(0).max(6_000_000).nullable(),
  allocationPercent: z.number().int().min(1).max(100),
  sprintId: id.nullable(),
  /** Of the team and never of a person; they are not hours. */
  storyPoints: z.number().int().min(0).max(1000).nullable(),
  /** Custom fields: what each one takes is checked with its form. */
  fields: z.record(id, z.unknown()),
};
export const packagePatch = z.strictObject({ ...packageFields, typeId: id }).partial();
