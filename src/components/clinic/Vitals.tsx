import { Plus } from "lucide-react";
import { useState } from "react";
import { intl, t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import { INPUT, Labeled, ROW, TextInput } from "@/components/modules/fields";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { moment, PLAIN } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import {
  AIR_NAMES,
  AIRS,
  asksPosition,
  asksWay,
  AWARENESS,
  AWARENESS_NAMES,
  bodyMass,
  meanPressure,
  monthsOn,
  PART_NAMES,
  POSITION_NAMES,
  POSITIONS,
  TEMPERATURE_WAYS,
  trueHeight,
  vitalsFor,
  WAY_NAMES,
  type Air,
  type Awareness,
  type Position,
  type Take,
  type TemperatureWay,
  type VitalId,
  type VitalPart,
} from "@/domain/clinic-nursing";
import { newTake, takeOf, type TakeDraft } from "./nursing-draft";
import { dayAt } from "./when";

const said = (value: number | null | undefined, unit = ""): string =>
  value === null || value === undefined
    ? ""
    : [value.toLocaleString(intl(), { maximumFractionDigits: 2 }), unit].filter(Boolean).join(" ");

export function TimeInput({
  value,
  onChange,
  ...rest
}: {
  label: string;
  required?: boolean;
  error?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Labeled {...rest}>
      {(names) => (
        <input
          {...names}
          type="time"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={INPUT}
        />
      )}
    </Labeled>
  );
}

/** What is worked out from what was written, which nobody writes. */
const Worked = ({ label, value }: { label: string; value: string }) => (
  <div className="text-sm">
    <p className="text-muted">{label}</p>
    <output className="mt-1 flex h-11 items-center px-3 tabular-nums">{value || "—"}</output>
  </div>
);

const PARTS: readonly VitalPart[] = ["pressure", "signs", "body", "blood"];

/** The measures of an attention: one take, or several of them. */
export function Takes({
  takes,
  day,
  months,
  tried,
  mayBeNone = false,
  onChange,
}: {
  takes: readonly TakeDraft[];
  day: string;
  months: number | null;
  tried: boolean;
  /** Whether it goes on without any. */
  mayBeNone?: boolean;
  onChange: (takes: TakeDraft[]) => void;
}) {
  const set = (id: string, change: Partial<TakeDraft>) =>
    onChange(takes.map((one) => (one.id === id ? { ...one, ...change } : one)));
  return (
    <>
      {takes.map((one, at) => (
        <TakeFields
          key={one.id}
          name={takes.length > 1 ? t("Toma {0}", { 0: at + 1 }) : t("Signos vitales")}
          draft={one}
          day={day}
          months={months}
          tried={tried}
          onChange={(change) => set(one.id, change)}
          {...(takes.length > 1 || mayBeNone
            ? { onRemove: () => onChange(takes.filter((other) => other.id !== one.id)) }
            : {})}
        />
      ))}
      <button type="button" onClick={() => onChange([...takes, newTake()])} className={PLAIN}>
        <Plus className="size-4" aria-hidden="true" />
        {takes.length ? t("Añadir otra toma") : t("Registrar signos vitales")}
      </button>
    </>
  );
}

function TakeFields({
  name,
  draft,
  day,
  months,
  tried,
  onChange,
  onRemove,
}: {
  name: string;
  draft: TakeDraft;
  day: string;
  months: number | null;
  tried: boolean;
  onChange: (change: Partial<TakeDraft>) => void;
  onRemove?: () => void;
}) {
  const { take, broken, faults } = takeOf(draft, day, months);
  const fields = vitalsFor(months);
  const { values } = take;
  const lacks = faults.missing.length > 0;
  const wrong = (id: VitalId, least: number, most: number) =>
    broken.includes(id)
      ? t("Escribe un número.")
      : faults.wrong.includes(id)
        ? t("Entre {0} y {1}.", { 0: said(least), 1: said(most) })
        : tried && faults.missing.includes(id) && !take.missing
          ? t("Este dato es obligatorio.")
          : "";
  const means: [string, number | null][] =
    months !== null && months >= 65 * 12
      ? [
          [t("Media sentado"), meanPressure(values.sittingSystolic, values.sittingDiastolic)],
          [t("Media acostado"), meanPressure(values.lyingSystolic, values.lyingDiastolic)],
        ]
      : [[t("Presión media"), meanPressure(values.systolic, values.diastolic)]];
  return (
    <section data-ui="clinic-take" aria-label={name} className="space-y-4">
      <Part title={name}>
        <div className={ROW}>
          <TimeInput
            label={t("Hora de la toma")}
            required
            value={draft.time}
            onChange={(time) => onChange({ time })}
            error={tried && !take.at ? t("Escribe la hora.") : ""}
          />
        </div>
        {tried && faults.empty ? <Problem>{t("Registra los signos vitales.")}</Problem> : null}
        {onRemove ? (
          <button type="button" onClick={onRemove} className={PLAIN}>
            {t("Quitar esta toma")}
          </button>
        ) : null}
      </Part>
      {PARTS.map((part) => (
        <Part key={part} title={t(PART_NAMES[part])}>
          <div className={ROW}>
            {fields
              .filter((one) => one.part === part)
              .map(({ id, name, unit, least, most, needed }) => (
                <TextInput
                  key={id}
                  label={`${t(name)} (${unit})`}
                  required={needed?.(months)}
                  most={7}
                  value={draft.values[id] ?? ""}
                  onChange={(value) => onChange({ values: { ...draft.values, [id]: value } })}
                  error={wrong(id, least, most)}
                />
              ))}
            {part === "pressure"
              ? means.map(([label, value]) => (
                  <Worked key={label} label={label} value={said(value, "mmHg")} />
                ))
              : null}
            {part === "signs" && asksWay(months) ? (
              <Pick
                label={t("Cómo se tomó la temperatura")}
                required={values.temperature !== undefined}
                choices={TEMPERATURE_WAYS.map((id) => ({ id, name: t(WAY_NAMES[id]) }))}
                value={draft.way}
                onChange={(way) => onChange({ way: way as TemperatureWay | "" })}
                error={tried && faults.way ? t("Elige cómo se tomó.") : ""}
              />
            ) : null}
            {part === "signs" ? (
              <>
                <Pick
                  label={t("Respira")}
                  choices={AIRS.map((id) => ({ id, name: t(AIR_NAMES[id]) }))}
                  value={draft.air}
                  onChange={(air) => onChange({ air: air as Air | "" })}
                  none={t("Sin registrar")}
                />
                <Pick
                  label={t("Estado de conciencia")}
                  choices={AWARENESS.map((id) => ({ id, name: t(AWARENESS_NAMES[id]) }))}
                  value={draft.awareness}
                  onChange={(awareness) => onChange({ awareness: awareness as Awareness | "" })}
                  none={t("Sin registrar")}
                />
              </>
            ) : null}
            {part === "body" && asksPosition(months) ? (
              <>
                <Pick
                  label={t("Posición al medir la talla")}
                  required={values.height !== undefined}
                  choices={POSITIONS.map((id) => ({ id, name: t(POSITION_NAMES[id]) }))}
                  value={draft.position}
                  onChange={(position) => onChange({ position: position as Position | "" })}
                  error={tried && faults.position ? t("Elige la posición.") : ""}
                />
                <Worked label={t("Talla corregida")} value={said(trueHeight(take, months), "cm")} />
              </>
            ) : null}
            {part === "body" ? (
              <Worked label={t("Índice de masa corporal")} value={said(bodyMass(take, months))} />
            ) : null}
          </div>
          {part === "pressure" && faults.over ? (
            <Problem>{t("La diastólica tiene que ser menor que la sistólica.")}</Problem>
          ) : null}
        </Part>
      ))}
      <Part title={t("Observaciones")}>
        <div className={ROW}>
          {lacks || draft.missing ? (
            <TextInput
              label={t("Por qué falta lo que no se midió")}
              most={300}
              value={draft.missing}
              onChange={(missing) => onChange({ missing })}
            />
          ) : null}
          <TextInput
            label={t("Observación")}
            most={500}
            value={draft.note}
            onChange={(note) => onChange({ note })}
          />
        </div>
      </Part>
    </section>
  );
}

type Row = {
  id: string;
  record: string;
  take: Take;
  months: number | null;
  centre: string;
  actor: string;
};
const pair = (high?: number, low?: number) => (high || low ? `${high ?? "—"}/${low ?? "—"}` : "");
const value = (id: VitalId, name: string, extra = false): Column<Row> => ({
  id,
  name,
  cell: ({ take }) => said(take.values[id]),
  extra,
});
const COLUMNS: Column<Row>[] = [
  { id: "at", name: "Fecha y hora", cell: ({ take }) => moment(take.at) },
  {
    id: "pressure",
    name: "Presión",
    cell: ({ take: { values } }) =>
      pair(values.systolic, values.diastolic) ||
      [
        pair(values.sittingSystolic, values.sittingDiastolic),
        pair(values.lyingSystolic, values.lyingDiastolic),
      ]
        .filter(Boolean)
        .join(" · "),
  },
  value("temperature", "Temp."),
  value("pulse", "F. cardíaca"),
  value("breaths", "F. respiratoria"),
  value("oxygen", "Sat. O₂"),
  { id: "air", name: "Respira", cell: ({ take }) => (take.air ? t(AIR_NAMES[take.air]) : "") },
  value("pain", "Dolor"),
  {
    id: "awareness",
    name: "Conciencia",
    cell: ({ take }) => (take.awareness ? t(AWARENESS_NAMES[take.awareness]) : ""),
  },
  value("weight", "Peso"),
  { id: "height", name: "Talla", cell: ({ take, months }) => said(trueHeight(take, months)) },
  { id: "mass", name: "IMC", cell: ({ take, months }) => said(bodyMass(take, months)) },
  value("waist", "P. abdominal"),
  value("head", "P. cefálico"),
  value("glucose", "Glucosa"),
  value("hemoglobin", "Hemoglobina"),
  { id: "actor", name: "Registrado por", cell: ({ actor }) => actor, long: true },
];

/** Something in which measures were taken: by nursing, or by a physician. */
export type Measured = { id: string; centre: string; actor: string; data: { takes: Take[] } };
/** Every measure of a patient, the last one first; only the columns that say something. */
export function VitalsTable({
  records,
  born,
  onOpen,
}: {
  records: readonly Measured[];
  born: string | null;
  /** The attention it was measured in. */
  onOpen: (record: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const rows: Row[] = records
    .flatMap(({ id, data, centre, actor }) =>
      data.takes.map((take) => ({
        id: take.id,
        record: id,
        take,
        months: monthsOn(born, dayAt(take.at)),
        centre,
        actor,
      })),
    )
    .sort((one, other) => other.take.at - one.take.at);
  if (!rows.length)
    return <p className="text-sm text-muted">{t("Todavía no hay signos vitales.")}</p>;
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <DataTable
        name="clinic-vitals"
        label={t("Signos vitales")}
        columns={COLUMNS.filter(({ cell }) => rows.some((row) => cell(row)))}
        rows={rows}
        keyOf={({ id }) => id}
        chosen={picked}
        onChoose={setPicked}
        onOpen={({ record }) => onOpen(record)}
        closed={({ record }) => !record}
      />
    </div>
  );
}
