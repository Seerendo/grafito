import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { PATIENT_ORDERS } from "@/domain/clinic";
import { authMiddleware } from "@/lib/auth/middleware";
import { centresOf, clinicDoor } from "@/server/clinic/door";
import { findPatients, readAccesses, readPatient } from "@/server/clinic/patients";
import { readServices, saveService } from "@/server/clinic/services";

/** Salud (server/clinic): the patients, and the services that care for them. */

const id = z.string().min(1).max(80);

const nothing = z.object({});
export const clinicReach = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(
    clinicDoor("salud", nothing, async (context) => ({
      centres: await centresOf(context),
    })),
  );

// What is looked for is of a patient: in the body, and not in an address that is written down.
const findShape = z.object({
  orgId: id,
  query: z.string().max(120).default(""),
  order: z.enum(PATIENT_ORDERS).default("-updated"),
  page: z.number().int().min(0).max(10_000).default(0),
});
export const clinicPatients = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => findShape.parse(input))
  .handler(clinicDoor("salud", findShape, findPatients));

const oneShape = z.object({ id });
export const clinicPatient = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(clinicDoor("salud", oneShape, (context, ask) => readPatient(context, ask.id)));

export const clinicAccesses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(clinicDoor("salud", oneShape, (context, ask) => readAccesses(context, ask.id)));

const orgShape = z.object({ orgId: id });
export const clinicServices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => orgShape.parse(input))
  .handler(clinicDoor("salud", orgShape, (context, ask) => readServices(context, ask.orgId)));

const serviceShape = z.object({
  id: id.optional(),
  orgId: id,
  name: z.string().trim().min(1).max(80),
  archived: z.boolean().default(false),
});
export const saveClinicService = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => serviceShape.parse(input))
  .handler(clinicDoor("salud", serviceShape, saveService));
