import { useState } from "react";
import { t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import { moment } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import type { CareRecord } from "@/domain/clinic-care";
import { shownCode } from "@/domain/clinic-codes";
import type { NursingRecord } from "@/domain/clinic-nursing";
import { carePlace, nursingPlace } from "./sections";
import type { Measured } from "./Vitals";

const COLUMNS: Column<CareRecord>[] = [
  { id: "start", name: "Fecha y hora", cell: (one) => moment(one.start) },
  { id: "reason", name: "Motivo de consulta", cell: (one) => one.data.reason.text, long: true },
  {
    id: "diagnosis",
    name: "Diagnóstico",
    cell: (one) =>
      one.data.diagnoses
        .map(({ code, name }) => [shownCode("icd10", code), name].filter(Boolean).join(" "))
        .join(" · "),
    long: true,
  },
  { id: "actor", name: "Registrado por", cell: (one) => one.actor, long: true },
  { id: "centre", name: "Organización", cell: (one) => one.centre, long: true },
];

/** The attentions of a patient, the last one first. */
export function CareTable({
  records,
  onOpen,
}: {
  records: readonly CareRecord[];
  onOpen: (place: string) => void;
}) {
  const [picked, setPicked] = useState("");
  if (!records.length)
    return <p className="text-sm text-muted">{t("Todavía no tiene atenciones médicas.")}</p>;
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <DataTable
        name="clinic-patient-care"
        label={t("Atenciones médicas")}
        columns={COLUMNS}
        rows={[...records]}
        keyOf={({ id }) => id}
        chosen={picked}
        onChoose={setPicked}
        onOpen={({ id }) => onOpen(carePlace(id))}
      />
    </div>
  );
}

/**
 * Everything that was measured of a patient, by nursing and by physicians, each with the place it
 * opens; none for what whoever looks may not open.
 */
export const measuredIn = ({
  nursing,
  records,
  nurses,
}: {
  nursing: readonly NursingRecord[];
  records: readonly CareRecord[];
  nurses: boolean;
}): Measured[] => [
  ...nursing.map((one) => ({ ...one, id: nurses ? nursingPlace(one.id) : "" })),
  ...records.map((one) => ({ ...one, id: carePlace(one.id) })),
];
