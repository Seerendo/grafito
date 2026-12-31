import { useState } from "react";
import { t } from "@/app/i18n";
import { BAR, PLAIN, PRIMARY } from "@/components/modules/text";
import { Sure } from "@/components/ui/Sure";
import { NEXT, type Admission, type EncounterStatus } from "@/domain/clinic";
import { moveClinicEncounter } from "@/server/clinic-admission.functions";
import { nameOf } from "./text";

type Move = Exclude<EncounterStatus, "arrived">;

/** Where an admission may go from where it is: in the bar of a list, or on top of its page. */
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
  const next = NEXT[status];
  const plain = small ? BAR : PLAIN;
  return (
    <>
      {next.includes("in-progress") ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void move("in-progress")}
          className={small ? BAR : PRIMARY}
        >
          {t("Atender")}
        </button>
      ) : null}
      {next.includes("finished") ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void move("finished")}
          className={plain}
        >
          {t("Terminar")}
        </button>
      ) : null}
      {next.includes("cancelled") ? (
        <button type="button" disabled={busy} onClick={() => setCancelling(true)} className={plain}>
          {t("Cancelar la llegada")}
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
    </>
  );
}
