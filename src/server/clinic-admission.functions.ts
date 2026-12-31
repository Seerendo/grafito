import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { documentKey, ENCOUNTER_KINDS, SEXES, validBirth } from "@/domain/clinic";
import { MOST_CONTACTS, PATIENT_FIELDS } from "@/domain/clinic-fields";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { clinicDoor } from "@/server/clinic/door";
import {
  changeEncounter,
  moveEncounter,
  readBoard,
  readEncounter,
  readEncounters,
  recordArrival,
} from "@/server/clinic/encounters";
import { savePatient } from "@/server/clinic/patients";

/** Admisión, a part of Salud: who a patient is, and that they came. */

const id = z.string().min(1).max(80);
const text = (most: number) => z.string().trim().max(most).transform(storableText);
const line = (most: number) => text(most).default("");

const MORE = new Set(PATIENT_FIELDS.filter((one) => !one.core).map(({ key }) => key));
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
      .array(z.object({ type: id, number: text(40) }))
      .max(5)
      .default([]),
    phone: line(60),
    email: line(160),
    address: line(300),
    contacts: z
      .array(
        z.object({ name: line(160), relation: line(120), phone: line(60), address: line(300) }),
      )
      .max(MOST_CONTACTS)
      .default([]),
    more: z
      .record(z.string(), text(300))
      .refine((more) => Object.keys(more).every((key) => MORE.has(key)))
      .default({}),
  })
  .refine(
    (one) =>
      one.unidentified ||
      (one.given && one.family && one.documents.some(({ number }) => documentKey(number))),
  );
export const saveClinicPatient = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patientShape.parse(input))
  .handler(clinicDoor("salud-admision", patientShape, savePatient));

// What is looked for is of a patient: in the body, and not in an address that is written down.
const boardShape = z.object({
  orgId: id,
  /** Those that ended too. */
  all: z.boolean().default(false),
  query: z.string().max(120).default(""),
  page: z.number().int().min(0).max(10_000).default(0),
});
export const admissionBoard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => boardShape.parse(input))
  .handler(clinicDoor("salud-admision", boardShape, readBoard));

const oneShape = z.object({ id });
export const patientEncounters = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    clinicDoor("salud-admision", oneShape, (context, ask) => readEncounters(context, ask.id)),
  );

export const clinicEncounter = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    clinicDoor("salud-admision", oneShape, (context, ask) => readEncounter(context, ask.id)),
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

const changeShape = z.object({
  id,
  seq: z.number().int().positive(),
  serviceId: id,
  kind: z.enum(ENCOUNTER_KINDS),
  reason: line(500),
});
export const changeClinicEncounter = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => changeShape.parse(input))
  .handler(clinicDoor("salud-admision", changeShape, changeEncounter));
