import { t } from "@/app/i18n";
import { TextArea } from "@/components/modules/fields";
import { Field } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { Select } from "@/components/ui/Select";
import { ENCOUNTER_KINDS, KIND_NAMES, type EncounterKind } from "@/domain/clinic";
import type { Catalog } from "./use-catalog";

export type VisitData = { serviceId: string; kind: EncounterKind; reason: string };

/** What an admission says, being made or already there. */
export function VisitFields({
  catalog,
  data,
  had,
  error,
  disabled,
  onChange,
}: {
  catalog: Catalog;
  data: VisitData;
  /** The service it had, although it is not in use. */
  had?: string;
  /** What is wrong with the service. */
  error?: string;
  disabled?: boolean;
  onChange: (change: Partial<VisitData>) => void;
}) {
  return (
    <div className="grid items-start gap-x-4 gap-y-3 @2xl:grid-cols-2">
      <Pick
        label={t("Servicio")}
        required
        error={error}
        choices={catalog.choices("service", had)}
        value={data.serviceId}
        onChange={(serviceId) => onChange({ serviceId })}
        onMake={catalog.make("service")}
        disabled={disabled}
      />
      <Field label={t("Tipo de atención")}>
        <Select value={data.kind} onChange={(kind) => onChange({ kind: kind as EncounterKind })}>
          {ENCOUNTER_KINDS.map((one) => (
            <option key={one} value={one}>
              {t(KIND_NAMES[one])}
            </option>
          ))}
        </Select>
      </Field>
      <div className="@2xl:col-span-2">
        <TextArea
          label={t("Motivo")}
          value={data.reason}
          onChange={(reason) => onChange({ reason })}
          most={500}
        />
      </div>
    </div>
  );
}
