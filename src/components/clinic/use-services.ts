import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import type { ClinicService } from "@/domain/clinic";
import { clinicServices } from "@/server/clinic.functions";

/** The services of a centre that are in use, and the one that was chosen although it is not. */
export function useServices(orgId: string, had?: string) {
  const [services, setServices] = useState<ClinicService[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void clinicServices({ data: { orgId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (answer?.ok)
          setServices(answer.services.filter((one) => !one.archived || one.id === had));
      });
    return () => {
      on = false;
    };
  }, [orgId, had]);
  return { services, error };
}
