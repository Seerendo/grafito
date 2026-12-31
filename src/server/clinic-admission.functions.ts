import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { SEXES, validBirth } from "@/domain/clinic";
import { MOST_CONTACTS, PATIENT_FIELDS, RETIRED } from "@/domain/clinic-fields";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { clinicDoor } from "@/server/clinic/door";
import { savePatient } from "@/server/clinic/patients";

/** The register, a part of Salud: who a person is, and that they are a patient. */

const id = z.string().min(1).max(80);
const text = (most: number) => z.string().trim().max(most).transform(storableText);
const line = (most: number) => text(most).default("");

const MORE = new Set([
  ...PATIENT_FIELDS.filter((one) => !one.core).map(({ key }) => key),
  ...RETIRED,
]);
const patientShape = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive().optional(),
    orgId: id,
    sure: z.boolean().default(false),
    person: z.boolean().default(false),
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
  .refine((one) => one.unidentified || (one.given && one.family));
export const saveClinicPatient = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patientShape.parse(input))
  .handler(clinicDoor("salud-admision", patientShape, savePatient));
