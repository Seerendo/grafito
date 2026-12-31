import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { APPOINTMENT_STATUSES } from "@/domain/clinic-agenda";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  moveAppointment,
  readAgenda,
  readAppointment,
  readPatientAppointments,
  readSlots,
  saveAppointment,
} from "@/server/clinic/appointments";
import { clinicDoor } from "@/server/clinic/door";

/** Citas, a part of Salud (server/clinic/appointments.ts). */

const id = z.string().min(1).max(80);
const maybe = id.optional();
const moment = z.number().int().min(0).max(8_640_000_000_000);
const minutes = z.number().int().min(5).max(720);
const line = (most: number) => z.string().trim().max(most).transform(storableText).default("");

const agendaShape = z
  .object({
    orgId: id,
    from: moment,
    to: moment,
    professionals: z.array(id).min(1).max(200).optional(),
    serviceId: maybe,
    status: z.enum(APPOINTMENT_STATUSES).optional(),
  })
  .refine((one) => one.to > one.from && one.to - one.from <= 370 * 86_400_000);
export const clinicAgenda = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => agendaShape.parse(input))
  .handler(clinicDoor("salud-citas", agendaShape, readAgenda));

const oneShape = z.object({ id });
export const clinicAppointment = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(clinicDoor("salud-citas", oneShape, (context, ask) => readAppointment(context, ask.id)));

export const patientAppointments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => oneShape.parse(input))
  .handler(
    clinicDoor("salud-citas", oneShape, (context, ask) => readPatientAppointments(context, ask.id)),
  );

const slotsShape = z.object({
  orgId: id,
  serviceId: id,
  professionalId: maybe,
  roomId: maybe,
  patientId: maybe,
  minutes,
  day: z.iso.date(),
  days: z.number().int().min(1).max(31),
  except: maybe,
});
export const clinicSlots = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => slotsShape.parse(input))
  .handler(clinicDoor("salud-citas", slotsShape, readSlots));

const saveShape = z.object({
  id: z.uuid(),
  version: z.number().int().positive().optional(),
  orgId: id,
  patientId: id,
  serviceId: id,
  professionalId: id,
  roomId: maybe,
  visitId: maybe,
  start: moment,
  minutes,
  reason: line(500),
  notes: line(2000),
});
export const saveClinicAppointment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => saveShape.parse(input))
  .handler(clinicDoor("salud-citas", saveShape, saveAppointment));

const moveShape = z.object({
  id,
  version: z.number().int().positive(),
  to: z.enum(["arrived", "fulfilled", "noshow", "cancelled"]),
});
export const moveClinicAppointment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => moveShape.parse(input))
  .handler(clinicDoor("salud-citas", moveShape, moveAppointment));
