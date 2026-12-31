import { Pencil, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import type { Column } from "@/components/modules/use-columns";
import { ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { PRIMARY } from "@/components/modules/text";
import type { ClinicService } from "@/domain/clinic";
import { clinicServices } from "@/server/clinic.functions";
import type { InTab } from "./ClinicScreen";
import { ServiceForm } from "./forms";
import { Empty } from "./parts";

const COLUMNS: Column<ClinicService>[] = [
  { id: "name", name: "Nombre", cell: (one) => one.name, long: true },
  {
    id: "state",
    name: "Estado",
    cell: (one) => (one.archived ? t("Archivado") : t("En uso")),
  },
];

/** What is set up of a centre. */
export function Services({ orgId, seen, onChanged, onTell }: InTab) {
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
  if (open)
    return (
      <ServiceForm
        orgId={orgId}
        {...(open === "new" ? {} : { service: open })}
        onTell={onTell}
        onBack={() => setOpen(null)}
        onSaved={() => {
          setOpen(null);
          onChanged();
        }}
      />
    );
  return (
    <ListPage
      tools={
        <>
          <h2 className="flex-1 text-sm font-medium">{t("Servicios")}</h2>
          <button type="button" onClick={() => setOpen("new")} className={PRIMARY}>
            <Plus className="size-4" aria-hidden="true" />
            {t("Nuevo servicio")}
          </button>
        </>
      }
    >
      {error ? (
        <Said>
          <Problem>{error}</Problem>
        </Said>
      ) : !services ? null : services.length ? (
        <DataTable
          name="clinic-services"
          label={t("Servicios")}
          columns={COLUMNS}
          rows={services}
          keyOf={(one) => one.id}
          onOpen={setOpen}
          actions={(one) => (
            <button
              type="button"
              aria-label={t("Editar {0}", { 0: one.name })}
              title={t("Editar")}
              onClick={() => setOpen(one)}
              className="grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg @3xl:size-8"
            >
              <Pencil className="size-4" aria-hidden="true" />
            </button>
          )}
        />
      ) : (
        <Empty text={t("Todavía no hay servicios.")} />
      )}
    </ListPage>
  );
}
