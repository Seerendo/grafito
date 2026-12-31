import { useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { BAR, moment, PLAIN } from "@/components/modules/text";
import { Sure } from "@/components/ui/Sure";
import {
  APPOINTMENT_NAMES,
  movesOf,
  type Appointment,
  type AppointmentMove,
  type AppointmentStatus,
} from "@/domain/clinic-agenda";
import type { Stage } from "@/domain/clinic-nursing";
import { PERMISSION } from "@/domain/permissions";
import { moveClinicAppointment } from "@/server/clinic-appointments.functions";
import { stageClinicAppointment } from "@/server/clinic-nursing.functions";
import { APPOINTMENT_LOOKS, nameOf } from "./text";

const STAGES: Record<Stage, string> = {
  nursing: "Espera enfermería",
  ready: "Lista para la atención",
};
export const AppointmentState = ({
  status,
  stage,
}: {
  status: AppointmentStatus;
  stage: Stage | null;
}) => (
  <span
    className={`inline-block rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap ${APPOINTMENT_LOOKS[status]}`}
  >
    {t(status === "arrived" && stage ? STAGES[stage] : APPOINTMENT_NAMES[status])}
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
  appointment: { id, version, status, stage, start, patient },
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
  const nurses = useCan(PERMISSION.clinicNurse);
  const [cancelling, setCancelling] = useState(false);
  const run = async (asked: Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    const answer = await asked.catch(() => null);
    onError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    await onDone();
    setBusy(false);
  };
  const move = (to: AppointmentMove) => run(moveClinicAppointment({ data: { id, version, to } }));
  // It waits for nursing only where that is on.
  const next =
    status !== "arrived" || stage === "ready"
      ? null
      : stage === "nursing"
        ? ("care" as const)
        : nurses
          ? ("nursing" as const)
          : null;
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
      {next ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(stageClinicAppointment({ data: { id, version, to: next } }))}
          className={small ? BAR : PLAIN}
        >
          {next === "care" ? t("Pasar sin enfermería") : t("Enviar a enfermería")}
        </button>
      ) : null}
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
