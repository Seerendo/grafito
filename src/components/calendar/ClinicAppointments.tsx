import { CircleDot, DoorOpen, ExternalLink, Phone, Stethoscope, X } from "lucide-react";
import type { useClinicAppointments } from "@/app/calendar/clinic-appointments";
import { whenWords } from "@/app/calendar/words";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { appointmentPlace } from "@/components/clinic/sections";
import { nameOf } from "@/components/clinic/text";
import { APPOINTMENT_NAMES, type Appointment } from "@/domain/clinic-agenda";
import { appointmentEntry, centreColor } from "./clinic-entries";
import { Line, Popover, tool } from "./EventCard";

/** The appointments of Salud in the calendar: of which centres, and what one of them says. */

export function ClinicCalendars({
  calendars,
  more,
  show,
}: Pick<ReturnType<typeof useClinicAppointments>, "calendars" | "more" | "show">) {
  if (!calendars.length) return null;
  return (
    <section data-ui="clinic-calendars" className="flex flex-col gap-1">
      <h3 className="flex h-8 items-center pl-1.5 text-xs font-medium text-faint">{t("Salud")}</h3>
      {calendars.map(({ id, name, shown }) => (
        <label
          key={id}
          className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md py-1 pl-1.5 text-sm hover:bg-elevated"
        >
          <input
            type="checkbox"
            checked={shown}
            onChange={(event) =>
              void show(id, event.target.checked).then((error) => {
                if (error) toast(t(error), "danger");
              })
            }
            className="size-4 shrink-0"
            style={{ accentColor: centreColor(id) }}
          />
          <span className="min-w-0 flex-1 truncate" title={name}>
            {calendars.length > 1 ? `${t("Citas")} · ${name}` : t("Citas")}
          </span>
        </label>
      ))}
      {more ? (
        <p className="pl-1.5 text-xs text-muted">
          {t("Hay más fechas de las que caben: mira menos días.")}
        </p>
      ) : null}
    </section>
  );
}

/** Changed where it is: in Salud. */
export function AppointmentCard({
  appointment,
  anchor,
  onClose,
}: {
  appointment: Appointment;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const { patient, service, professional, room, orgId, id, status } = appointment;
  return (
    <Popover anchor={anchor} label={nameOf(patient)} onClose={onClose}>
      <div data-ui="clinic-appointment-card">
        <div className="flex justify-end px-2 pt-2">
          <button type="button" aria-label={t("Cerrar")} onClick={onClose} className={tool}>
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
          <div className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="mt-1.5 size-3.5 shrink-0 rounded"
              style={{ background: centreColor(orgId) }}
            />
            <div className="min-w-0 flex-1">
              <h3 className="text-lg leading-snug font-semibold break-words">{nameOf(patient)}</h3>
              <p className="text-muted first-letter:uppercase">
                {whenWords({ ...appointmentEntry(appointment), kind: "event" })}
              </p>
            </div>
          </div>
          <Line icon={CircleDot}>{t(APPOINTMENT_NAMES[status])}</Line>
          <Line icon={Stethoscope}>
            {service} · {professional}
          </Line>
          {room ? <Line icon={DoorOpen}>{room}</Line> : null}
          {patient.phone ? <Line icon={Phone}>{patient.phone}</Line> : null}
          <button
            type="button"
            onClick={() => {
              onClose();
              useDesktopWindows
                .getState()
                .open({ kind: "module", id: "clinic", place: appointmentPlace(id) });
            }}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated"
          >
            <ExternalLink className="size-4 shrink-0" />
            {t("Abrir la cita")}
          </button>
        </div>
      </div>
    </Popover>
  );
}
