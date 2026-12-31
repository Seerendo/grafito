import { t } from "@/app/i18n";
import { moment } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import type { Appointment } from "@/domain/clinic-agenda";
import { AppointmentState } from "./appointment-parts";
import { nameOf, shortPaper } from "./text";

/** All that an appointment says may be a column. */
export const APPOINTMENT_COLUMNS: Column<Appointment>[] = [
  {
    id: "start",
    name: "Fecha y hora",
    cell: (one) => moment(one.start),
    sorts: ["start", "-start"],
  },
  { id: "patient", name: "Paciente", cell: (one) => nameOf(one.patient), long: true },
  { id: "professional", name: "Profesional", cell: (one) => one.professional, long: true },
  { id: "service", name: "Servicio", cell: (one) => one.service, long: true },
  {
    id: "status",
    name: "Estado",
    cell: (one) => <AppointmentState status={one.status} stage={one.stage} />,
  },
  { id: "minutes", name: "Duración", cell: (one) => t("{0} min", { 0: one.minutes }), extra: true },
  { id: "room", name: "Consultorio", cell: (one) => one.room, extra: true, long: true },
  { id: "visit", name: "Tipo de cita", cell: (one) => t(one.visit), extra: true },
  { id: "reason", name: "Motivo", cell: (one) => one.reason, extra: true, long: true },
  {
    id: "number",
    name: "N.º historia",
    cell: (one) => String(one.patient.number ?? ""),
    extra: true,
  },
  {
    id: "document",
    name: "Documento",
    cell: (one) => one.patient.documents.slice(0, 1).map(shortPaper).join(""),
    extra: true,
  },
  { id: "phone", name: "Teléfono", cell: (one) => one.patient.phone, extra: true },
  { id: "centre", name: "Organización", cell: (one) => one.centre, extra: true },
];
