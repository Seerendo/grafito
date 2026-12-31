import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { DayInput, ROW, TextArea, TextInput } from "@/components/modules/fields";
import { Part, Problem } from "@/components/modules/parts";
import { Pick, type Choice } from "@/components/modules/Pick";
import { PLAIN } from "@/components/modules/text";
import {
  AIM_NAMES,
  AIMS,
  ALLERGY_ANSWERS,
  ALLERGY_NAMES,
  allergiesOf,
  BACKGROUND_NAMES,
  BACKGROUNDS,
  BLOODS,
  CERTAINTIES,
  CERTAINTY_NAMES,
  COURSE_NAMES,
  COURSES,
  EVERY,
  EVERY_NAMES,
  FINDING_NAMES,
  FINDINGS,
  ORGAN_NAMES,
  ORGANS,
  PRIORITIES,
  PRIORITY_NAMES,
  RANK_NAMES,
  RANKS,
  REFERRAL_NAMES,
  REFERRALS,
  REGION_NAMES,
  REGIONS,
  ROUTE_NAMES,
  ROUTES,
  sameDiagnosis,
  STUDIES,
  STUDY_NAMES,
  tooMany,
  TURN_NAMES,
  TURNS,
  type Background,
  type BackgroundItem,
  type Blood,
  type Diagnosis,
} from "@/domain/clinic-care";
import { shownCode } from "@/domain/clinic-codes";
import { clinicCodes } from "@/server/clinic-catalog.functions";
import { Remove } from "./attention-parts";
import {
  amountOf,
  daysOf,
  lineRight,
  newBackground,
  newDiagnosis,
  newOrder,
  newPrescribed,
  newReferred,
  newResult,
  written,
  type CareDraft,
  type KnownDraft,
} from "./care-draft";
import { today } from "./text";
import type { Catalog } from "./use-catalog";
import { dayAt, shortDay } from "./when";

/** The parts of the form of a physician (CareForm.tsx). */

export type Writing = {
  draft: CareDraft;
  set: (change: Partial<CareDraft>) => void;
  /** Whether what is wrong is marked by now. */
  tried: boolean;
  catalog: Catalog;
};

const choicesOf = <Id extends string>(
  ids: readonly Id[],
  names: Record<Id, string>,
): { id: Id; name: string }[] => ids.map((id) => ({ id, name: t(names[id]) }));

/** One of a few, which is always one of them. */
function OneOf<Id extends string>({
  label,
  ids,
  names,
  value,
  onChange,
  required,
  error,
}: {
  label: string;
  ids: readonly Id[];
  names: Record<Id, string>;
  value: Id | "";
  onChange: (id: Id) => void;
  required?: boolean;
  error?: string;
}) {
  return (
    <Pick
      label={label}
      required={required}
      error={error}
      choices={choicesOf(ids, names)}
      value={value}
      onChange={(id) => id && onChange(id as Id)}
    />
  );
}

const NEEDED = "Este dato es obligatorio.";

/** Several of the same, each with its fields, and one more of them. */
function Lines<Line extends { id: string }>({
  name,
  add,
  remove,
  lines,
  blank,
  onChange,
  children,
}: {
  name: (line: Line, at: number) => string;
  add: string;
  remove: string;
  lines: readonly Line[];
  blank: () => Line;
  onChange: (lines: Line[]) => void;
  children: (line: Line, set: (change: Partial<Line>) => void) => ReactNode;
}) {
  return (
    <>
      {lines.map((line, at) => (
        <Part key={line.id} title={name(line, at)}>
          <div className={ROW}>
            {children(line, (change) =>
              onChange(lines.map((one) => (one.id === line.id ? { ...one, ...change } : one))),
            )}
          </div>
          <button
            type="button"
            onClick={() => onChange(lines.filter((one) => one.id !== line.id))}
            className={PLAIN}
          >
            {remove}
          </button>
        </Part>
      ))}
      <button type="button" onClick={() => onChange([...lines, blank()])} className={PLAIN}>
        <Plus className="size-4" aria-hidden="true" />
        {add}
      </button>
    </>
  );
}
/** Whether a line has something wrong that is to be marked: one that was never written has not. */
const marks = <Line extends { id: string }>(tried: boolean, there: readonly Line[], line: Line) =>
  tried && there.some((one) => one.id === line.id);

export function ReasonPart({
  draft: { reason },
  set,
  catalog,
  error,
  had,
}: Writing & { error: string; had: CareDraft }) {
  const change = (more: Partial<CareDraft["reason"]>) => set({ reason: { ...reason, ...more } });
  return (
    <>
      <Part title={t("Motivo de consulta")}>
        <div className={ROW}>
          <Pick
            label={t("Motivo de la atención")}
            choices={catalog.choices("care", had.reason.kind)}
            value={reason.kind}
            onChange={(kind) => change({ kind })}
            none={t("Ninguno")}
            onMake={catalog.make("care")}
          />
          <OneOf
            label={t("Consulta")}
            required
            ids={TURNS}
            names={TURN_NAMES}
            value={reason.turn}
            onChange={(turn) => change({ turn })}
          />
        </div>
        <TextArea
          label={t("Motivo de consulta")}
          required
          most={2_000}
          value={reason.text}
          onChange={(text) => change({ text })}
          error={error}
        />
        <TextArea
          label={t("Enfermedad o problema actual")}
          most={5_000}
          rows={6}
          value={reason.illness}
          onChange={(illness) => change({ illness })}
        />
      </Part>
      <Part title={t("Acompañante")}>
        <div className={ROW}>
          <TextInput
            label={t("Quién lo acompaña")}
            most={200}
            value={reason.companion}
            onChange={(companion) => change({ companion })}
          />
          <Pick
            label={t("Parentesco")}
            choices={catalog.choices("relation", had.reason.relation)}
            value={reason.relation}
            onChange={(relation) => change({ relation })}
            none={t("Ninguno")}
            onMake={catalog.make("relation")}
          />
        </div>
      </Part>
    </>
  );
}

/** What is known of a patient, each with its kind; what is no longer so, with its why. */
export function BackgroundList({
  items,
  children,
}: {
  items: readonly BackgroundItem[];
  /** What may be done with one. */
  children?: (item: BackgroundItem) => ReactNode;
}) {
  return (
    <ul data-ui="clinic-background" className="divide-y divide-line text-sm">
      {BACKGROUNDS.flatMap((kind) => items.filter((one) => one.kind === kind)).map((one) => (
        <li key={one.id} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 py-2">
          <span
            className={`w-44 shrink-0 ${one.kind === "allergy" && !one.ended ? "text-danger" : "text-muted"}`}
          >
            {t(BACKGROUND_NAMES[one.kind])}
          </span>
          <span className="min-w-52 flex-1 [overflow-wrap:anywhere]">
            <span className={one.ended ? "text-muted line-through" : ""}>
              {[one.relative && t(one.relative.name), one.text].filter(Boolean).join(": ")}
            </span>
            {one.note ? <span className="block text-xs text-muted">{one.note}</span> : null}
            {one.ended ? (
              <span className="block text-xs text-muted">
                {[one.ended.why, one.ended.actor, shortDay(dayAt(one.ended.at))].join(" · ")}
              </span>
            ) : null}
          </span>
          <span className="text-xs text-muted">
            {one.actor} · {shortDay(dayAt(one.at))}
          </span>
          {one.ended ? null : children?.(one)}
        </li>
      ))}
    </ul>
  );
}

const BLOOD_NAMES = Object.fromEntries(BLOODS.map((one) => [one, one])) as Record<Blood, string>;

/** What nobody who sees the patient may miss, over the parts of a form. */
export function AllergyStrip({ of }: { of: Background }) {
  const some = allergiesOf(of).map((one) => one.text);
  return (
    <p
      data-ui="clinic-allergies"
      className="flex shrink-0 flex-wrap gap-x-4 border-b border-line bg-surface px-4 py-2 text-sm [overflow-wrap:anywhere]"
    >
      <span className={some.length ? "font-medium text-danger" : "text-muted"}>
        {some.length
          ? t("Alergias: {0}", { 0: some.join(", ") })
          : of.allergies === "none"
            ? t("Sin alergias conocidas")
            : t("Alergias sin confirmar")}
      </span>
      {of.blood ? <span>{t("Tipo de sangre: {0}", { 0: of.blood.type })}</span> : null}
    </p>
  );
}

export function BackgroundPart({
  draft,
  set,
  tried,
  catalog,
  known,
  locked,
  error,
}: {
  draft: KnownDraft;
  set: (change: Partial<KnownDraft>) => void;
  tried: boolean;
  catalog: Catalog;
  known: Background;
  locked: boolean;
  error: string;
}) {
  const some =
    allergiesOf(known).some((one) => draft.end[one.id] === undefined) ||
    written.add(draft.add).some((one) => one.kind === "allergy");
  const answer = draft.allergies || known.allergies || "";
  const { add, end } = draft;
  return (
    <>
      <Part title={t("Alergias")}>
        <Problem>{error}</Problem>
        {some ? (
          <ul className="text-sm text-danger">
            {allergiesOf(known)
              .filter((one) => draft.end[one.id] === undefined)
              .map((one) => (
                <li key={one.id}>{[one.text, one.note].filter(Boolean).join(" · ")}</li>
              ))}
            {written
              .add(add)
              .filter((one) => one.kind === "allergy")
              .map((one) => (
                <li key={one.id}>{one.text}</li>
              ))}
          </ul>
        ) : (
          <div className={ROW}>
            <OneOf
              label={t("¿Tiene alergias?")}
              required
              ids={ALLERGY_ANSWERS}
              names={ALLERGY_NAMES}
              value={answer}
              onChange={(allergies) => set({ allergies })}
            />
          </div>
        )}
        {locked ? null : (
          <button
            type="button"
            onClick={() => set({ add: [...add, newBackground("allergy")] })}
            className={PLAIN}
          >
            <Plus className="size-4" aria-hidden="true" />
            {t("Añadir alergia")}
          </button>
        )}
      </Part>
      <Part title={t("Tipo de sangre")}>
        <div className={ROW}>
          <OneOf
            label={t("Grupo y factor")}
            ids={BLOODS}
            names={BLOOD_NAMES}
            value={draft.blood || known.blood?.type || ""}
            onChange={(blood) => set({ blood })}
          />
        </div>
        {known.blood ? (
          <p className="text-xs text-muted">
            {known.blood.type} · {known.blood.actor} · {shortDay(dayAt(known.blood.at))}
          </p>
        ) : null}
      </Part>
      <Part title={t("Antecedentes")}>
        {known.items.length ? (
          <BackgroundList items={known.items}>
            {(one) =>
              locked ? null : end[one.id] === undefined ? (
                <button
                  type="button"
                  onClick={() => set({ end: { ...end, [one.id]: "" } })}
                  className={PLAIN}
                >
                  {t("Ya no")}
                </button>
              ) : (
                <div className="flex w-full items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <TextInput
                      label={t("Por qué ya no: {0}", { 0: one.text })}
                      required
                      most={500}
                      value={end[one.id]!}
                      onChange={(why) => set({ end: { ...end, [one.id]: why } })}
                      error={tried && !end[one.id]!.trim() ? t(NEEDED) : ""}
                    />
                  </div>
                  <div className="pt-6">
                    <Remove
                      label={t("Dejarlo como estaba")}
                      onClick={() => {
                        const { [one.id]: _, ...rest } = end;
                        set({ end: rest });
                      }}
                    />
                  </div>
                </div>
              )
            }
          </BackgroundList>
        ) : (
          <p className="text-sm text-muted">{t("Todavía no tiene antecedentes.")}</p>
        )}
      </Part>
      {locked ? null : (
        <Lines
          name={(one) => t(BACKGROUND_NAMES[one.kind])}
          add={t("Añadir antecedente")}
          remove={t("Quitar antecedente")}
          lines={add}
          blank={() => newBackground("problem")}
          onChange={(add) => set({ add })}
        >
          {(one, change) => (
            <>
              <OneOf
                label={t("Tipo de antecedente")}
                required
                ids={BACKGROUNDS}
                names={BACKGROUND_NAMES}
                value={one.kind}
                onChange={(kind) => change({ kind })}
              />
              {one.kind === "family" ? (
                <Pick
                  label={t("Parentesco")}
                  choices={catalog.choices("relation")}
                  value={one.relativeId}
                  onChange={(relativeId) => change({ relativeId })}
                  none={t("Ninguno")}
                  onMake={catalog.make("relation")}
                />
              ) : null}
              <TextInput
                label={t("Antecedente")}
                required
                most={300}
                value={one.text}
                onChange={(text) => change({ text })}
                error={marks(tried, written.add(add), one) && !lineRight.add(one) ? t(NEEDED) : ""}
              />
              <TextInput
                label={t("Descripción")}
                most={1_000}
                value={one.note}
                onChange={(note) => change({ note })}
              />
            </>
          )}
        </Lines>
      )}
    </>
  );
}

export function ExamPart({ draft: { organs, exam }, set, tried }: Writing) {
  return (
    <>
      <Part title={t("Revisión de órganos y sistemas")}>
        <Pick
          key={Object.keys(organs).length}
          label={t("Añadir un sistema con molestias")}
          choices={choicesOf(
            ORGANS.filter((one) => organs[one] === undefined),
            ORGAN_NAMES,
          )}
          value=""
          onChange={(one) => one && set({ organs: { ...organs, [one]: "" } })}
        />
        {ORGANS.filter((one) => organs[one] !== undefined).map((one) => (
          <div key={one} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <TextInput
                label={t(ORGAN_NAMES[one])}
                required
                most={1_000}
                value={organs[one]!}
                onChange={(note) => set({ organs: { ...organs, [one]: note } })}
                error={tried && !organs[one]!.trim() ? t(NEEDED) : ""}
              />
            </div>
            <div className="pt-6">
              <Remove
                label={t("Quitar {0}", { 0: t(ORGAN_NAMES[one]) })}
                onClick={() => {
                  const { [one]: _, ...rest } = organs;
                  set({ organs: rest });
                }}
              />
            </div>
          </div>
        ))}
      </Part>
      <Part title={t("Examen físico")}>
        <Pick
          key={Object.keys(exam).length}
          label={t("Añadir lo que se examinó")}
          choices={choicesOf(
            REGIONS.filter((one) => !exam[one]),
            REGION_NAMES,
          )}
          value=""
          onChange={(one) =>
            one && set({ exam: { ...exam, [one]: { finding: "normal", note: "" } } })
          }
        />
        {REGIONS.filter((one) => exam[one]).map((one) => {
          const { finding, note } = exam[one]!;
          const change = (more: Partial<{ finding: typeof finding; note: string }>) =>
            set({ exam: { ...exam, [one]: { finding, note, ...more } } });
          return (
            <section
              key={one}
              aria-label={t(REGION_NAMES[one])}
              className="flex items-start gap-2 border-t border-line pt-3"
            >
              <div className={`${ROW} flex-1`}>
                <OneOf
                  label={t(REGION_NAMES[one])}
                  ids={FINDINGS}
                  names={FINDING_NAMES}
                  value={finding}
                  onChange={(finding) => change({ finding })}
                />
                <TextInput
                  label={t("Descripción")}
                  required={finding === "abnormal"}
                  most={1_000}
                  value={note}
                  onChange={(note) => change({ note })}
                  error={tried && finding === "abnormal" && !note.trim() ? t(NEEDED) : ""}
                />
              </div>
              <div className="pt-6">
                <Remove
                  label={t("Quitar {0}", { 0: t(REGION_NAMES[one]) })}
                  onClick={() => {
                    const { [one]: _, ...rest } = exam;
                    set({ exam: rest });
                  }}
                />
              </div>
            </section>
          );
        })}
      </Part>
    </>
  );
}

export function ResultsPart({ draft: { results }, set, tried }: Writing) {
  const there = written.results(results);
  return (
    <Lines
      name={(_, at) => t("Resultado {0}", { 0: at + 1 })}
      add={t("Añadir resultado")}
      remove={t("Quitar resultado")}
      lines={results}
      blank={newResult}
      onChange={(results) => set({ results })}
    >
      {(one, change) => {
        const marked = marks(tried, there, one);
        return (
          <>
            <OneOf
              label={t("Tipo de examen")}
              required
              ids={STUDIES}
              names={STUDY_NAMES}
              value={one.study}
              onChange={(study) => change({ study })}
            />
            <TextInput
              label={t("Examen")}
              required
              most={300}
              value={one.name}
              onChange={(name) => change({ name })}
              error={marked && !one.name.trim() ? t(NEEDED) : ""}
            />
            <DayInput
              label={t("Fecha del examen")}
              required
              value={one.day}
              onChange={(day) => change({ day })}
              error={
                one.day === null
                  ? t("Escribe la fecha como día/mes/año.")
                  : one.day > today()
                    ? t("Ese día todavía no llega.")
                    : marked && !one.day
                      ? t(NEEDED)
                      : ""
              }
            />
            <TextInput
              label={t("Resultado")}
              required
              most={2_000}
              value={one.text}
              onChange={(text) => change({ text })}
              error={marked && !one.text.trim() ? t(NEEDED) : ""}
            />
          </>
        );
      }}
    </Lines>
  );
}

const FEWEST = 2;
/** Finds a diagnosis in the list that is loaded; without one, it is written by hand. */
function FindDiagnosis({ onChoose }: { onChoose: (code: string, name: string) => void }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<Choice[] | null>([]);
  const [free, setFree] = useState(false);
  const names = useRef(new Map<string, string>());
  const wanted = text.trim();
  useEffect(() => {
    if (wanted.length < FEWEST) return;
    let on = true;
    const wait = setTimeout(async () => {
      const answer = await clinicCodes({
        data: { system: "icd10", query: wanted, page: 0 },
      }).catch(() => null);
      if (!on) return;
      const codes = answer?.ok ? answer.codes : [];
      names.current = new Map(codes.map(({ code, name }) => [code, name]));
      setFree(answer?.ok ? !answer.source : false);
      setFound(codes.map(({ code, name }) => ({ id: code, name, hint: shownCode("icd10", code) })));
    }, 250);
    return () => {
      on = false;
      clearTimeout(wait);
    };
  }, [wanted]);
  return (
    <Pick
      label={t("Añadir un diagnóstico")}
      required
      choices={found}
      value=""
      onSearch={(next) => {
        setText(next);
        // Of what was written before, until those of now come.
        if (next.trim() !== wanted) setFound(next.trim().length < FEWEST ? [] : null);
      }}
      empty={wanted.length < FEWEST ? t("Escribe un código o parte del nombre.") : undefined}
      onChange={(code) => {
        if (names.current.has(code)) onChoose(code, names.current.get(code)!);
      }}
      {...(free
        ? {
            onMake: async (name: string) => {
              onChoose("", name);
              return { id: "" };
            },
          }
        : {})}
    />
  );
}

export function DiagnosesPart({ draft: { diagnoses }, set, error }: Writing & { error: string }) {
  const [refused, setRefused] = useState("");
  const change = (which: Diagnosis, more: Partial<Diagnosis>) =>
    set({ diagnoses: diagnoses.map((one) => (one === which ? { ...one, ...more } : one)) });
  const over = tooMany(diagnoses);
  return (
    <>
      <Part title={t("Diagnóstico")}>
        <Problem>{refused || error}</Problem>
        <FindDiagnosis
          key={diagnoses.length}
          onChoose={(code, name) => {
            const next = newDiagnosis(code, name, !diagnoses.some((one) => one.rank === "main"));
            if (diagnoses.some((one) => sameDiagnosis(one, next)))
              return setRefused(t("Ese diagnóstico ya está en esta atención."));
            setRefused("");
            set({ diagnoses: [...diagnoses, next] });
          }}
        />
        {over ? <Problem>{t("Hay demasiados diagnósticos de esa clase.")}</Problem> : null}
      </Part>
      {diagnoses.map((one) => (
        <Part
          key={one.code || one.name}
          title={[shownCode("icd10", one.code), one.name].filter(Boolean).join(" · ")}
        >
          <div className={ROW}>
            <OneOf
              label={t("Clase")}
              required
              ids={RANKS}
              names={RANK_NAMES}
              value={one.rank}
              onChange={(rank) => change(one, { rank })}
            />
            <OneOf
              label={t("Condición")}
              required
              ids={CERTAINTIES}
              names={CERTAINTY_NAMES}
              value={one.certainty}
              onChange={(certainty) => change(one, { certainty })}
            />
            <OneOf
              label={t("Tipo")}
              required
              ids={AIMS}
              names={AIM_NAMES}
              value={one.aim}
              onChange={(aim) => change(one, { aim })}
            />
            <OneOf
              label={t("Cronología")}
              required
              ids={TURNS}
              names={TURN_NAMES}
              value={one.turn}
              onChange={(turn) => change(one, { turn })}
            />
            <OneOf
              label={t("Evolución de la enfermedad")}
              required
              ids={COURSES}
              names={COURSE_NAMES}
              value={one.course}
              onChange={(course) => change(one, { course })}
            />
            <TextInput
              label={t("Observación")}
              most={500}
              value={one.note}
              onChange={(note) => change(one, { note })}
            />
          </div>
          <button
            type="button"
            onClick={() => set({ diagnoses: diagnoses.filter((other) => other !== one) })}
            className={PLAIN}
          >
            {t("Quitar diagnóstico")}
          </button>
        </Part>
      ))}
    </>
  );
}

export function PrescriptionPart({ draft: { prescription }, set, tried }: Writing) {
  const there = written.prescription(prescription);
  return (
    <Lines
      name={(one, at) => one.medicine || t("Medicamento {0}", { 0: at + 1 })}
      add={t("Añadir medicamento")}
      remove={t("Quitar medicamento")}
      lines={prescription}
      blank={newPrescribed}
      onChange={(prescription) => set({ prescription })}
    >
      {(one, change) => {
        const marked = marks(tried, there, one);
        const need = (right: boolean) => (marked && !right ? t(NEEDED) : "");
        const number = (text: string) =>
          text && amountOf(text) === null ? t("Escribe un número.") : need(text !== "");
        return (
          <>
            <TextInput
              label={t("Medicamento, concentración y forma")}
              required
              most={300}
              value={one.medicine}
              onChange={(medicine) => change({ medicine })}
              error={need(Boolean(one.medicine.trim()))}
            />
            <TextInput
              label={t("Dosis")}
              required
              most={8}
              value={one.dose}
              onChange={(dose) => change({ dose })}
              error={number(one.dose)}
            />
            <TextInput
              label={t("Unidad")}
              required
              most={40}
              value={one.unit}
              onChange={(unit) => change({ unit })}
              error={need(Boolean(one.unit.trim()))}
            />
            <OneOf
              label={t("Vía")}
              required
              ids={ROUTES}
              names={ROUTE_NAMES}
              value={one.route}
              onChange={(route) => change({ route })}
              error={need(Boolean(one.route))}
            />
            <OneOf
              label={t("Frecuencia")}
              required
              ids={EVERY}
              names={EVERY_NAMES}
              value={one.every}
              onChange={(every) => change({ every })}
              error={need(Boolean(one.every))}
            />
            <TextInput
              label={t("Duración en días")}
              inputMode="numeric"
              most={3}
              value={one.days}
              onChange={(days) => change({ days })}
              error={daysOf(one.days) === null ? t("Escribe un número.") : ""}
            />
            <TextInput
              label={t("Cantidad que se entrega")}
              required
              most={6}
              value={one.quantity}
              onChange={(quantity) => change({ quantity })}
              error={number(one.quantity)}
            />
            <TextInput
              label={t("Indicaciones para tomarlo")}
              most={500}
              value={one.note}
              onChange={(note) => change({ note })}
            />
          </>
        );
      }}
    </Lines>
  );
}

export function OrdersPart({ draft: { orders, referrals }, set, tried }: Writing) {
  const asked = written.orders(orders);
  const sent = written.referrals(referrals);
  return (
    <>
      <Lines
        name={(one, at) => one.name || t("Pedido {0}", { 0: at + 1 })}
        add={t("Pedir un examen")}
        remove={t("Quitar pedido")}
        lines={orders}
        blank={newOrder}
        onChange={(orders) => set({ orders })}
      >
        {(one, change) => (
          <>
            <OneOf
              label={t("Tipo de examen")}
              required
              ids={STUDIES}
              names={STUDY_NAMES}
              value={one.study}
              onChange={(study) => change({ study })}
            />
            <TextInput
              label={t("Examen")}
              required
              most={300}
              value={one.name}
              onChange={(name) => change({ name })}
              error={marks(tried, asked, one) && !lineRight.orders(one) ? t(NEEDED) : ""}
            />
            <OneOf
              label={t("Prioridad")}
              required
              ids={PRIORITIES}
              names={PRIORITY_NAMES}
              value={one.priority}
              onChange={(priority) => change({ priority })}
            />
            <TextInput
              label={t("Observación")}
              most={500}
              value={one.note}
              onChange={(note) => change({ note })}
            />
          </>
        )}
      </Lines>
      <Lines
        name={(one) => t(REFERRAL_NAMES[one.kind])}
        add={t("Pedir una interconsulta o referencia")}
        remove={t("Quitar solicitud")}
        lines={referrals}
        blank={newReferred}
        onChange={(referrals) => set({ referrals })}
      >
        {(one, change) => {
          const marked = marks(tried, sent, one);
          return (
            <>
              <OneOf
                label={t("Tipo de solicitud")}
                required
                ids={REFERRALS}
                names={REFERRAL_NAMES}
                value={one.kind}
                onChange={(kind) => change({ kind })}
              />
              <TextInput
                label={one.kind === "inside" ? t("Especialidad") : t("Centro y especialidad")}
                required
                most={300}
                value={one.to}
                onChange={(to) => change({ to })}
                error={marked && !one.to.trim() ? t(NEEDED) : ""}
              />
              <TextInput
                label={t("Motivo de la solicitud")}
                required
                most={2_000}
                value={one.reason}
                onChange={(reason) => change({ reason })}
                error={marked && !one.reason.trim() ? t(NEEDED) : ""}
              />
            </>
          );
        }}
      </Lines>
    </>
  );
}
