import { Plus } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { ROW, TextInput } from "@/components/modules/fields";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { toFirstWrong, useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PLAIN, PRIMARY } from "@/components/modules/text";
import type { Patient } from "@/domain/clinic";
import { DAY_MS, type Appointment, type CatalogKind } from "@/domain/clinic-agenda";
import {
  canGive,
  DELIVERIES,
  MISSING_PARTS,
  missingParts,
  monthsOn,
  MOST_ADVICE,
  NEEDED_OF,
  PARTS_OF,
  readNumber,
  REASON_NAMES,
  type NursingPart,
  type NursingReason,
  type NursingRecord,
} from "@/domain/clinic-nursing";
import type { Background } from "@/domain/clinic-care";
import { uuid } from "@/lib/uuid";
import { saveNursingRecord } from "@/server/clinic-nursing.functions";
import { AdvicePart, Remove, useTimes, WherePart } from "./attention-parts";
import { knownInput, knownWrong } from "./care-draft";
import { AllergyStrip, BackgroundPart } from "./CareParts";
import type { InTab } from "./ClinicScreen";
import {
  blankTake,
  draftOf,
  newProcedure,
  takeOf,
  type NursingDraft,
  type ProcedureDraft,
} from "./nursing-draft";
import { Facts } from "./parts";
import { nursingPlace } from "./sections";
import { aboutOf, nameOf, numberText } from "./text";
import { useCatalog, type Catalog } from "./use-catalog";
import { Takes, VitalsTable } from "./Vitals";
import { shortDay, dayAt } from "./when";

const KINDS: readonly CatalogKind[] = ["advice", "contraceptive", "procedure", "place", "relation"];
const CHECK_IT = "Revisa lo que está marcado.";
const PANE_NAMES: Record<NursingPart, string> = {
  takes: "Signos vitales",
  background: "Antecedentes",
  advice: "Recomendaciones",
  delivery: "Anticonceptivos",
  procedures: "Procedimientos",
  where: "Lugar de atención",
};

/**
 * What nursing does with a patient, a part in each tab: of an appointment, of somebody who came
 * without one, or one that is there and is corrected. All of it is saved at once.
 */
export function NursingForm({
  orgId,
  seen,
  patient,
  background,
  history,
  reason,
  appointment,
  record,
  onBack,
  onSaved,
  onOpen,
  onTell,
}: Of<InTab, "orgId" | "seen" | "onOpen" | "onTell"> & {
  patient: Patient;
  background: Background;
  /** What was done with them before, the last one first. */
  history: readonly NursingRecord[];
  reason: NursingReason;
  appointment?: Appointment;
  record?: NursingRecord;
  onBack?: () => void;
  onSaved: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(() => record?.id ?? uuid());
  const before = history.filter((one) => one.id !== record?.id);
  const deliveries = before.flatMap(({ start, centre, data }) =>
    data.delivery ? [{ start, centre, ...data.delivery }] : [],
  );
  const last = deliveries.find((one) => !record || one.start < record.start) ?? null;
  // What they came for says whether they have to be measured.
  const needsTakes = NEEDED_OF[reason].includes("takes");
  const [had] = useState(() => draftOf(record, Date.now(), last, { takes: needsTakes }));
  const [draft, setDraft] = useState(had);
  const [tried, setTried] = useState(false);
  const { busy, error, setError, send } = useSending();
  const catalog = useCatalog(orgId, seen, KINDS);
  const dirty = JSON.stringify(draft) !== JSON.stringify(had);
  useUnsaved(dirty, onTell);
  const set = (change: Partial<NursingDraft>) => setDraft((now) => ({ ...now, ...change }));

  const months = monthsOn(patient.born, draft.day);
  const times = useTimes(draft, had);
  const { start, end } = times;
  // One more that was added and never written is not one.
  const written =
    draft.takes.length > 1 || !needsTakes
      ? draft.takes.filter((one) => !blankTake(one))
      : draft.takes;
  const takes = written.map((one) => takeOf(one, draft.day, months));
  const chosen = draft.procedures.filter(
    (one) => one.id || one.note || one.supplies.some((other) => other.name || other.quantity),
  );
  const number = (text: string) => readNumber(text) ?? 0;
  const amount = number(draft.delivery.quantity);
  const parts = PARTS_OF[reason].filter((part) => part !== "delivery" || canGive(months));
  const lacks = missingParts(reason, {
    takes: takes.filter((one) => !one.faults.empty || one.broken.length),
    advice: draft.advice,
    delivery: draft.delivery.id,
    procedures: chosen,
    where: { outside: draft.outside, place: draft.placeId },
  });
  const twice = (one: ProcedureDraft) =>
    one.id !== "" && chosen.filter((other) => other.id === one.id).length > 1;
  const wrong: Record<NursingPart, boolean> = {
    takes: lacks.includes("takes") || takes.some((one) => !one.right),
    background: knownWrong(draft),
    advice: lacks.includes("advice"),
    delivery:
      lacks.includes("delivery") ||
      (draft.delivery.id !== "" && (!Number.isInteger(amount) || amount < 1 || amount > 999)),
    procedures:
      lacks.includes("procedures") ||
      chosen.some(
        (one) =>
          !one.id ||
          twice(one) ||
          one.supplies.some((other) => !other.name.trim() || !number(other.quantity)),
      ),
    where: lacks.includes("where") || times.bad,
  };
  const marked = parts.some((part) => wrong[part]);
  const [pane, setPane] = useState<string>(parts[0]!);
  const lacking = (part: Exclude<NursingPart, "background">) =>
    tried && lacks.includes(part) ? <Problem>{t(MISSING_PARTS[part])}</Problem> : null;

  const save = async () => {
    const answer = await saveNursingRecord({
      data: {
        id,
        ...(record ? { version: record.version } : {}),
        orgId: record?.orgId ?? orgId,
        patientId: patient.id,
        ...((record?.appointmentId ?? appointment?.id)
          ? { appointmentId: record?.appointmentId ?? appointment!.id }
          : {}),
        reason,
        start: start!,
        ...(end === null ? {} : { end }),
        day: draft.day,
        background: knownInput(draft),
        data: {
          takes: takes.map((one) => one.take),
          advice: draft.advice,
          delivery: draft.delivery.id
            ? {
                id: draft.delivery.id,
                number: Number(draft.delivery.number),
                quantity: amount,
                note: draft.delivery.note,
              }
            : null,
          procedures: chosen.map(({ id, note, supplies }) => ({
            id,
            note,
            supplies: supplies.map((one) => ({
              name: one.name.trim(),
              quantity: number(one.quantity),
            })),
          })),
          where: {
            outside: draft.outside,
            ...(draft.outside && draft.placeId ? { placeId: draft.placeId } : {}),
          },
        },
      },
    });
    if (answer.ok) onSaved();
    return answer;
  };

  const shows: Record<NursingPart, () => ReactNode> = {
    takes: () => (
      <>
        <Takes
          takes={draft.takes}
          day={draft.day}
          months={months}
          tried={tried}
          onChange={(takes) => set({ takes })}
          mayBeNone={!needsTakes}
        />
        <Part title={t("Tomas anteriores")}>
          <VitalsTable
            records={before}
            born={patient.born}
            onOpen={(one) => onOpen(nursingPlace(one))}
          />
        </Part>
      </>
    ),
    background: () => (
      <BackgroundPart
        draft={draft}
        set={set}
        tried={tried}
        catalog={catalog}
        known={background}
        locked={false}
        error=""
      />
    ),
    advice: () => (
      <AdvicePart
        chosen={draft.advice}
        had={record?.data.advice}
        most={MOST_ADVICE}
        required
        error={tried && lacks.includes("advice") ? t(MISSING_PARTS.advice) : ""}
        catalog={catalog}
        onChange={(advice) => set({ advice })}
      />
    ),
    delivery: () => (
      <>
        <Part title={t("Entrega de anticonceptivos")}>
          {lacking("delivery")}
          <div className={ROW}>
            <Pick
              label={t("Método")}
              required={reason === "contraceptive"}
              choices={catalog.choices("contraceptive", had.delivery.id)}
              value={draft.delivery.id}
              onChange={(one) => set({ delivery: { ...draft.delivery, id: one } })}
              {...(reason === "contraceptive" ? {} : { none: t("Ninguno") })}
              onMake={catalog.make("contraceptive")}
            />
            <Pick
              label={t("N.º de entrega")}
              required
              choices={Array.from({ length: DELIVERIES }, (_, at) => ({
                id: String(at + 1),
                name: String(at + 1),
              }))}
              value={draft.delivery.number}
              onChange={(number) => number && set({ delivery: { ...draft.delivery, number } })}
            />
            <TextInput
              label={t("Cantidad")}
              required
              inputMode="numeric"
              most={3}
              value={draft.delivery.quantity}
              onChange={(quantity) => set({ delivery: { ...draft.delivery, quantity } })}
              error={
                draft.delivery.id && (!Number.isInteger(amount) || amount < 1)
                  ? t("Escribe un número.")
                  : ""
              }
            />
            <TextInput
              label={t("Observación")}
              most={500}
              value={draft.delivery.note}
              onChange={(note) => set({ delivery: { ...draft.delivery, note } })}
            />
          </div>
          {draft.delivery.id ? (
            <div role="status" className="space-y-1 text-sm text-accent">
              {last && start !== null && start - last.start < 30 * DAY_MS ? (
                <p>{t("No han pasado 30 días desde la última entrega.")}</p>
              ) : null}
              {draft.delivery.number === "6" || draft.delivery.number === "12" ? (
                <p>{t("En esta entrega le toca consulta de planificación familiar.")}</p>
              ) : null}
            </div>
          ) : null}
        </Part>
        <Part title={t("Entregas anteriores")}>
          {deliveries.length ? (
            <ul className="divide-y divide-line text-sm">
              {deliveries.map((one) => (
                <li key={one.start} className="flex min-h-11 flex-wrap items-center gap-x-4">
                  <span className="w-32 text-muted">{shortDay(dayAt(one.start))}</span>
                  <span className="min-w-40 flex-1">{t(one.name)}</span>
                  <span>{t("Entrega {0}", { 0: one.number })}</span>
                  <span className="text-muted">{t("Cantidad: {0}", { 0: one.quantity })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t("Todavía no tiene entregas.")}</p>
          )}
        </Part>
      </>
    ),
    procedures: () => (
      <Procedures
        list={draft.procedures}
        record={record}
        catalog={catalog}
        tried={tried}
        lacking={lacking("procedures")}
        twice={twice}
        onChange={(procedures) => set({ procedures })}
      />
    ),
    where: () => (
      <WherePart
        draft={draft}
        had={had}
        times={times}
        catalog={catalog}
        error={tried && lacks.includes("where") ? t(MISSING_PARTS.where) : ""}
        onChange={set}
      />
    ),
  };
  const panes: Pane[] = [
    ...parts.map((part) => ({
      id: part as string,
      name: t(PANE_NAMES[part]),
      wrong: tried && wrong[part],
      show: shows[part],
    })),
    ...(record || appointment
      ? [
          {
            id: "about",
            name: t("Atención"),
            show: () => (
              <Part title={t("Atención")}>
                <Facts
                  of={[
                    [t("Motivo de la atención"), t(REASON_NAMES[reason])],
                    ...(appointment
                      ? ([
                          [t("Servicio"), appointment.service],
                          [t("Profesional"), appointment.professional],
                          [t("Motivo"), appointment.reason],
                          [t("Notas"), appointment.notes],
                        ] as const)
                      : []),
                    ...(record
                      ? ([
                          [t("Organización"), record.centre],
                          [t("Registrado por"), record.actor],
                        ] as const)
                      : []),
                  ]}
                />
              </Part>
            ),
          },
        ]
      : []),
  ];
  return (
    <FormPage
      name="clinic-nursing"
      title={nameOf(patient)}
      about={`${numberText(patient)} · ${aboutOf(patient)}`}
      dirty={dirty}
      {...(onBack ? { onBack } : {})}
      error={(error === CHECK_IT && !marked ? "" : t(error)) || catalog.error}
      aside={
        <button type="button" onClick={() => onOpen(patient.id)} className={PLAIN}>
          {t("Ver ficha")}
        </button>
      }
      panes={
        <>
          <AllergyStrip of={background} />
          <PaneStrip label={t("Enfermería")} panes={panes} current={pane} onChange={setPane} />
        </>
      }
      foot={
        <button type="submit" disabled={busy || (Boolean(record) && !dirty)} className={PRIMARY}>
          {record ? t("Guardar cambios") : t("Finalizar atención")}
        </button>
      }
      onSubmit={(event) => {
        const first = parts.find((part) => wrong[part]);
        if (first) {
          setTried(true);
          setError(CHECK_IT);
          setPane(first);
          toFirstWrong(box.current);
          return;
        }
        void send(event, save);
      }}
    >
      <div ref={box} className="space-y-4">
        <PaneBody panes={panes} current={pane} />
      </div>
    </FormPage>
  );
}
type Of<T, K extends keyof T> = { [Key in K]: T[Key] };

/** What was done, each with what was used for it. */
function Procedures({
  list,
  record,
  catalog,
  tried,
  lacking,
  twice,
  onChange,
}: {
  list: readonly ProcedureDraft[];
  record: NursingRecord | undefined;
  catalog: Catalog;
  tried: boolean;
  lacking: ReactNode;
  twice: (one: ProcedureDraft) => boolean;
  onChange: (list: ProcedureDraft[]) => void;
}) {
  const set = (key: string, change: Partial<ProcedureDraft>) =>
    onChange(list.map((one) => (one.key === key ? { ...one, ...change } : one)));
  return (
    <>
      {lacking}
      {list.map((one, at) => (
        <Part key={one.key} title={t("Procedimiento {0}", { 0: at + 1 })}>
          <div className={ROW}>
            <Pick
              label={t("Procedimiento")}
              required
              choices={catalog.choices(
                "procedure",
                record?.data.procedures.find((other) => other.id === one.id)?.id,
              )}
              value={one.id}
              onChange={(id) => set(one.key, { id })}
              onMake={catalog.make("procedure")}
              error={
                twice(one)
                  ? t("Ese procedimiento ya está en esta atención.")
                  : tried && !one.id
                    ? t("Elige un procedimiento.")
                    : ""
              }
            />
            <TextInput
              label={t("Descripción")}
              most={300}
              value={one.note}
              onChange={(note) => set(one.key, { note })}
            />
          </div>
          {one.supplies.map((supply, index) => {
            const change = (more: Partial<typeof supply>) =>
              set(one.key, {
                supplies: one.supplies.map((other) =>
                  other.key === supply.key ? { ...other, ...more } : other,
                ),
              });
            return (
              <div key={supply.key} className="flex items-start gap-2">
                <div className={`${ROW} flex-1`}>
                  <TextInput
                    label={t("Insumo {0}", { 0: index + 1 })}
                    required
                    most={200}
                    value={supply.name}
                    onChange={(name) => change({ name })}
                    error={tried && !supply.name.trim() ? t("Escribe el nombre.") : ""}
                  />
                  <TextInput
                    label={t("Cantidad")}
                    required
                    most={6}
                    value={supply.quantity}
                    onChange={(quantity) => change({ quantity })}
                    error={tried && !readNumber(supply.quantity) ? t("Escribe un número.") : ""}
                  />
                </div>
                <div className="pt-6">
                  <Remove
                    label={t("Quitar el insumo {0}", { 0: index + 1 })}
                    onClick={() =>
                      set(one.key, {
                        supplies: one.supplies.filter((other) => other.key !== supply.key),
                      })
                    }
                  />
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                set(one.key, {
                  supplies: [...one.supplies, { key: uuid(), name: "", quantity: "1" }],
                })
              }
              className={PLAIN}
            >
              <Plus className="size-4" aria-hidden="true" />
              {t("Añadir insumo")}
            </button>
            <button
              type="button"
              onClick={() => onChange(list.filter((other) => other.key !== one.key))}
              className={PLAIN}
            >
              {t("Quitar procedimiento")}
            </button>
          </div>
        </Part>
      ))}
      <button type="button" onClick={() => onChange([...list, newProcedure()])} className={PLAIN}>
        <Plus className="size-4" aria-hidden="true" />
        {t("Añadir procedimiento")}
      </button>
    </>
  );
}
