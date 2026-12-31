import { useState } from "react";
import { t } from "@/app/i18n";
import { Field, PageHead, Part, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PRIMARY } from "@/components/modules/text";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import {
  ENCOUNTER_KINDS,
  KIND_NAMES,
  type ClinicService,
  type EncounterKind,
} from "@/domain/clinic";
import { saveClinicService } from "@/server/clinic.functions";

export type VisitData = { serviceId: string; kind: EncounterKind; reason: string };

/** What an admission says, being made or already there. */
export function VisitFields({
  services,
  data,
  onChange,
}: {
  services: ClinicService[];
  data: VisitData;
  onChange: (change: Partial<VisitData>) => void;
}) {
  return (
    <div className="grid gap-3 @lg:grid-cols-2">
      <Field label={t("Servicio")}>
        <Select value={data.serviceId} onChange={(serviceId) => onChange({ serviceId })}>
          {services.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("Tipo de atención")}>
        <Select value={data.kind} onChange={(kind) => onChange({ kind: kind as EncounterKind })}>
          {ENCOUNTER_KINDS.map((one) => (
            <option key={one} value={one}>
              {t(KIND_NAMES[one])}
            </option>
          ))}
        </Select>
      </Field>
      <div className="@lg:col-span-2">
        <Field label={t("Motivo")}>
          <textarea
            value={data.reason}
            maxLength={500}
            rows={4}
            onChange={(event) => onChange({ reason: event.target.value })}
            className="w-full rounded-md border border-line bg-inset px-3 py-2 text-fg"
          />
        </Field>
      </div>
    </div>
  );
}

/** A service of a centre, new or to be changed, in the place of their list. */
export function ServiceForm({
  orgId,
  service,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  service?: ClinicService;
  onBack: () => void;
  onSaved: () => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const had = { name: service?.name ?? "", archived: service?.archived ?? false };
  const [name, setName] = useState(had.name);
  const [archived, setArchived] = useState(had.archived);
  const { busy, error, send } = useSending(onSaved);
  const dirty = name !== had.name || archived !== had.archived;
  useUnsaved(dirty, onTell);
  return (
    <form
      data-ui="clinic-service-form"
      className="flex h-full flex-col"
      onSubmit={(event) =>
        void send(event, () =>
          saveClinicService({
            data: { ...(service ? { id: service.id } : {}), orgId, name, archived },
          }),
        )
      }
    >
      <PageHead title={service ? service.name : t("Nuevo servicio")} dirty={dirty} onBack={onBack}>
        <button type="submit" disabled={busy || !dirty} className={PRIMARY}>
          {t("Guardar")}
        </button>
      </PageHead>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <Problem>{error}</Problem>
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          <Part title={t("Servicio")}>
            <TextField
              label={t("Nombre")}
              value={name}
              onChange={setName}
              autoComplete="off"
              autoFocus
            />
            {service ? (
              <label className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={archived}
                  onChange={(event) => setArchived(event.target.checked)}
                />
                {t("Archivado")}
              </label>
            ) : null}
          </Part>
        </div>
      </div>
    </form>
  );
}
