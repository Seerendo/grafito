import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  DELIVERIES,
  MOST_ADVICE,
  NURSING_REASONS,
  POSITIONS,
  TEMPERATURE_WAYS,
  VITAL_IDS,
} from "@/domain/clinic-nursing";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import { clinicDoor } from "@/server/clinic/door";
import {
  findNursing,
  readNursing,
  readNursingHistory,
  readWaiting,
  saveNursing,
  stageAppointment,
} from "@/server/clinic/nursing";

/** Enfermería, a part of Salud (server/clinic/nursing.ts). */

const PART = "salud-enfermeria";
const id = z.string().min(1).max(80);
const moment = z.number().int().min(0).max(8_640_000_000_000);
const text = (most: number) => z.string().trim().max(most).transform(storableText);

const waitingShape = z.object({ orgId: id });
export const nursingWaiting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => waitingShape.parse(input))
  .handler(clinicDoor(PART, waitingShape, readWaiting));

const listShape = z.object({
  orgId: id,
  query: z.string().max(200).default(""),
  page: z.number().int().min(0).max(10_000).optional(),
});
export const nursingRecords = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(clinicDoor(PART, listShape, findNursing));

const oneShape = z.object({ id });
/** Of a patient. */
export const nursingHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(clinicDoor(PART, oneShape, (context, ask) => readNursingHistory(context, ask.id)));

export const nursingRecord = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(clinicDoor(PART, oneShape, (context, ask) => readNursing(context, ask.id)));

const quantity = z.number().positive().max(999);
const takeShape = z.object({
  id: z.uuid(),
  at: moment,
  values: z.partialRecord(z.enum(VITAL_IDS), z.number().min(0).max(1_000)),
  way: z.enum(TEMPERATURE_WAYS).optional(),
  position: z.enum(POSITIONS).optional(),
  missing: text(300).optional(),
  note: text(500).optional(),
});
const saveShape = z.object({
  id: z.uuid(),
  version: z.number().int().positive().optional(),
  orgId: id,
  patientId: id,
  appointmentId: id.optional(),
  reason: z.enum(NURSING_REASONS),
  start: moment,
  end: moment.optional(),
  day: z.iso.date(),
  data: z.object({
    takes: z.array(takeShape).max(20),
    advice: z.array(id).max(MOST_ADVICE),
    delivery: z
      .object({
        id,
        number: z.number().int().min(1).max(DELIVERIES),
        quantity: quantity.int(),
        note: text(500),
      })
      .nullable(),
    procedures: z
      .array(
        z.object({
          id,
          note: text(300),
          supplies: z
            .array(z.object({ name: text(200).pipe(z.string().min(1)), quantity }))
            .max(30),
        }),
      )
      .max(30),
    where: z.object({ outside: z.boolean(), placeId: id.optional() }),
  }),
});
export const saveNursingRecord = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(clinicDoor(PART, saveShape, saveNursing));

const stageShape = z.object({
  id,
  version: z.number().int().positive(),
  to: z.enum(["nursing", "care"]),
});
export const stageClinicAppointment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => stageShape.parse(input))
  .handler(clinicDoor(PART, stageShape, stageAppointment));
