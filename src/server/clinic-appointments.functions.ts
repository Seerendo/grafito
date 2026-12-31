import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { APPOINTMENT_ORDERS, APPOINTMENT_STATUSES } from "@/domain/clinic-agenda";
import { storableText } from "@/domain/storable";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  appointmentsInCalendar,
  findAppointments,
  moveAppointment,
  readAppointment,
  readPatientAppointments,
  readSlots,
  saveAppointment,
  showInCalendar,
} from "@/server/clinic/appointments";
import { clinicDoor } from "@/server/clinic/door";

/** Citas, a part of Salud (server/clinic/appointments.ts). */

const id = z.string().min(1).max(80);
const maybe = id.optional();
const moment = z.number().int().min(0).max(8_640_000_000_000);
const minutes = z.number().int().min(5).max(720);
const line = (most: number) => z.string().trim().max(most).transform(storableText).default("");

const listShape = z.object({
  orgId: id,
  query: z.string().max(200).default(""),
  from: moment.optional(),
  to: moment.optional(),
  professionalId: maybe,
  serviceId: maybe,
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  order: z.enum(APPOINTMENT_ORDERS).optional(),
  page: z.number().int().min(0).max(10_000).optional(),
});
export const clinicAppointments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input))
  .handler(clinicDoor("salud-citas", listShape, findAppointments));

const calendarShape = z
  .object({ from: moment, to: moment })
  .refine((one) => one.to > one.from && one.to - one.from <= 400 * 86_400_000);
export const clinicInCalendar = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => calendarShape.parse(input))
  .handler(clinicDoor("salud-citas", calendarShape, appointmentsInCalendar));

const showShape = z.object({ orgId: id, shown: z.boolean() });
export const clinicCalendarShow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => showShape.parse(input))
  .handler(clinicDoor("salud-citas", showShape, showInCalendar));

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
