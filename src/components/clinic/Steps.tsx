import { useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/components/modules/text";
import { Sure } from "@/components/ui/Sure";
import { NEXT, type Admission, type EncounterStatus } from "@/domain/clinic";
import { moveClinicEncounter } from "@/server/clinic-admission.functions";
import { nameOf } from "./text";

type Move = Exclude<EncounterStatus, "arrived">;

/** Where an admission may go from where it is. */
export function Steps({
  admission: { id, status, patient },
  small = false,
  onDone,
  onError,
}: {
  admission: Admission;
  small?: boolean;
  onDone: () => Promise<void> | void;
  onError: (error: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const move = async (to: Move) => {
    setBusy(true);
    const answer = await moveClinicEncounter({ data: { id, status: to } }).catch(() => null);
    onError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    await onDone();
    setBusy(false);
  };
  const size = small ? "h-11 @3xl:h-8 @3xl:px-3" : "";
  const next = NEXT[status];
  return (
    <span className="inline-flex gap-2">
      {next.includes("cancelled") ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setCancelling(true)}
          className={`${PLAIN} ${size}`}
        >
          {t("Cancelar")}
        </button>
      ) : null}
      {next.includes("in-progress") ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void move("in-progress")}
          className={`${PRIMARY} ${size}`}
        >
          {t("Atender")}
        </button>
      ) : null}
      {next.includes("finished") ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void move("finished")}
          className={`${PLAIN} ${size}`}
        >
          {t("Terminar")}
        </button>
      ) : null}
      {cancelling ? (
        <Sure
          title={t("Cancelar la llegada")}
          text={nameOf(patient)}
          action={t("Cancelar la llegada")}
          onClose={() => setCancelling(false)}
          onYes={async () => {
            await move("cancelled");
            setCancelling(false);
          }}
        />
      ) : null}
    </span>
  );
}
