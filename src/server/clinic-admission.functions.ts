import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { DOCUMENT_TYPES, ENCOUNTER_KINDS, SEXES, validBirth } from "@/domain/clinic";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { clinicDoor } from "@/server/clinic/door";
import {
  moveEncounter,
  readBoard,
  readEncounters,
  recordArrival,
} from "@/server/clinic/encounters";
import { savePatient } from "@/server/clinic/patients";

/** Admisión, a part of Salud: who a patient is, and that they came. */

const id = z.string().min(1).max(80);
const text = (most: number) => z.string().trim().max(most).transform(storableText);
const line = (most: number) => text(most).default("");

const patientShape = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive().optional(),
    orgId: id,
    sure: z.boolean().default(false),
    unidentified: z.boolean().default(false),
    given: line(120),
    family: line(120),
    sex: z.enum(SEXES),
    born: z
      .string()
      .refine((date) => validBirth(date))
      .nullable(),
    bornAbout: z.boolean().default(false),
    documents: z
      .array(z.object({ type: z.enum(DOCUMENT_TYPES), number: text(40) }))
      .max(5)
      .default([]),
    phone: line(60),
    email: line(160),
    address: line(300),
    contactName: line(160),
    contactRelation: line(60),
    contactPhone: line(60),
  })
  .refine((one) => one.unidentified || (one.given && one.family));
export const saveClinicPatient = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patientShape.parse(input))
  .handler(clinicDoor("salud-admision", patientShape, savePatient));

const orgShape = z.object({ orgId: id });
export const admissionBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => orgShape.parse(input))
  .handler(clinicDoor("salud-admision", orgShape, (context, ask) => readBoard(context, ask.orgId)));

const oneShape = z.object({ id });
export const patientEncounters = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    clinicDoor("salud-admision", oneShape, (context, ask) => readEncounters(context, ask.id)),
  );

const arrivalShape = z.object({
  id: z.uuid(),
  orgId: id,
  patientId: id,
  serviceId: id,
  kind: z.enum(ENCOUNTER_KINDS),
  reason: line(500),
});
export const recordClinicArrival = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => arrivalShape.parse(input))
  .handler(clinicDoor("salud-admision", arrivalShape, recordArrival));

const moveShape = z.object({ id, status: z.enum(["in-progress", "finished", "cancelled"]) });
export const moveClinicEncounter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(clinicDoor("salud-admision", moveShape, moveEncounter));
