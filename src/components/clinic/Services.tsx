import { Pencil, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { Problem } from "@/components/modules/parts";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import type { ClinicService } from "@/domain/clinic";
import { clinicServices } from "@/server/clinic.functions";
import { ServiceForm } from "./forms";
import { Empty } from "./parts";

/** What is set up of a centre. */
export function Services({
  orgId,
  seen,
  onChanged,
}: {
  orgId: string;
  seen: number;
  onChanged: () => void;
}) {
  const [services, setServices] = useState<ClinicService[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<ClinicService | "new" | null>(null);
  useEffect(() => {
    let on = true;
    void clinicServices({ data: { orgId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setServices(answer.services);
      });
    return () => {
      on = false;
    };
  }, [orgId, seen]);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{t("Servicios")}</h2>
        <button type="button" onClick={() => setOpen("new")} className={PRIMARY}>
          <Plus className="size-4" aria-hidden="true" />
          {t("Nuevo servicio")}
        </button>
      </div>
      <Problem>{error}</Problem>
      {!services ? null : services.length ? (
        <ul data-ui="clinic-services" className={LIST}>
          {services.map((one) => (
            <li key={one.id} className="flex items-center gap-4 px-4 py-2 text-sm">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {one.name}
                {one.archived ? (
                  <span className="ml-2 text-xs text-faint">{t("Archivado")}</span>
                ) : null}
              </span>
              <button
                type="button"
                aria-label={t("Editar {0}", { 0: one.name })}
                title={t("Editar")}
                onClick={() => setOpen(one)}
                className={`${PLAIN} w-11 border-0 px-0`}
              >
                <Pencil className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty text={t("Todavía no hay servicios.")} />
      )}
      {open ? (
        <ServiceForm
          orgId={orgId}
          {...(open === "new" ? {} : { service: open })}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
