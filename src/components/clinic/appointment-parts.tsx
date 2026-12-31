import { useState } from "react";
import { t } from "@/app/i18n";
import { BAR, moment, PLAIN } from "@/components/modules/text";
import { Sure } from "@/components/ui/Sure";
import {
  APPOINTMENT_NAMES,
  movesOf,
  type Appointment,
  type AppointmentMove,
  type AppointmentStatus,
} from "@/domain/clinic-agenda";
import { moveClinicAppointment } from "@/server/clinic-appointments.functions";
import { APPOINTMENT_LOOKS, nameOf } from "./text";

export const AppointmentState = ({ status }: { status: AppointmentStatus }) => (
  <span
    className={`inline-block rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap ${APPOINTMENT_LOOKS[status]}`}
  >
    {t(APPOINTMENT_NAMES[status])}
  </span>
);

const MOVES: Record<AppointmentMove | "change", string> = {
  arrived: "Registrar llegada",
  fulfilled: "Marcar como atendida",
  noshow: "No vino",
  change: "Reprogramar",
  cancelled: "Cancelar cita",
};

/** What may be done with an appointment now: in a bar, or on top of its page. */
export function AppointmentMoves({
  appointment: { id, version, status, start, patient },
  small = false,
  onChange,
  onDone,
  onError,
}: {
  appointment: Appointment;
  small?: boolean;
  /** To give it another time, or change what it says. */
  onChange: () => void;
  onDone: () => Promise<void> | void;
  onError: (error: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const move = async (to: AppointmentMove) => {
    setBusy(true);
    const answer = await moveClinicAppointment({ data: { id, version, to } }).catch(() => null);
    onError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    await onDone();
    setBusy(false);
  };
  return (
    <>
      {movesOf({ status, start }, Date.now()).map((to) => (
        <button
          key={to}
          type="button"
          disabled={busy}
          onClick={() =>
            to === "change" ? onChange() : to === "cancelled" ? setCancelling(true) : void move(to)
          }
          className={small ? BAR : PLAIN}
        >
          {t(MOVES[to])}
        </button>
      ))}
      {cancelling ? (
        <Sure
          title={t("Cancelar cita")}
          text={`${nameOf(patient)} · ${moment(start)}`}
          action={t("Cancelar cita")}
          onClose={() => setCancelling(false)}
          onYes={async () => {
            await move("cancelled");
            setCancelling(false);
          }}
        />
      ) : null}
    </>
  );
}
