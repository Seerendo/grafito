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
  /** Custom fields: what each one takes is checked with its form. */
  fields: z.record(id, z.unknown()),
};
export const packagePatch = z.strictObject({ ...packageFields, typeId: id }).partial();
