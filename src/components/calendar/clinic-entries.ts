import { ownColor } from "@/app/calendar/entry";
import { nameOf } from "@/components/clinic/text";
import type { Appointment } from "@/domain/clinic-agenda";

/** What an appointment of Salud is in the calendar, with the color of its centre. */
export const centreColor = (orgId: string) => ownColor(`clinic:${orgId}`);
export const appointmentEntry = (one: Appointment) => ({
  title: nameOf(one.patient),
  color: centreColor(one.orgId),
  allDay: false,
  start: one.start,
  end: one.start + one.minutes * 60_000,
  startDate: "",
  endDate: "",
  detail: [one.service, one.professional, one.room].filter(Boolean).join(" · "),
});
