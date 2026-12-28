import { Copy, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { dateKey, zone as browserZone } from "@/app/calendar/dates";
import { t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY, showDay, showTime } from "@/app/projects/look";
import { ICON_BUTTON, QUIET } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import {
  check,
  copyToWorkdays,
  draftOf,
  lengthOf,
  minutesOfDay,
  MOST_SPANS,
  newKey,
  PROPOSED_WEEK,
  sameDraft,
  spansOf,
  zonesWith,
  type CalendarDraft,
  type Checked,
  type ExceptionDraft,
  type Span,
} from "@/app/projects/work-calendar";
import { toast } from "@/app/toast";
import { Select } from "@/components/ui/Select";
import { workCalendar, workCalendarSave } from "@/server/planning.functions";
import { Labeled } from "../parts";
import { Actions, Alert } from "./Bits";

type Scope = "instance" | "org" | "project" | "person";
type Read = Extract<Awaited<ReturnType<typeof workCalendar>>, { ok: true }>["calendar"];
type Above = Read["above"];
type Fault = Extract<Checked, { ok: false }>;

const DAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const dayName = (day: number) => t(DAYS[day] ?? "");

const lengthText = (minutes: number) => {
  const { hours, minutes: rest } = lengthOf(minutes);
  return rest ? t("{0} h {1} min", { 0: hours, 1: rest }) : t("{0} h", { 0: hours });
};
const spansText = (hours: readonly (readonly [number, number])[] | null) =>
  hours
    ? spansOf(hours)
        .map((span) => `${span.from}–${span.to}`)
        .join(", ")
    : t("No se trabaja");
const periodText = (from: string, to: string) =>
  from === to ? showDay(from) : t("Del {0} al {1}", { 0: showDay(from), 1: showDay(to) });

let zones: string[] | null = null;
const knownZones = () =>
  (zones ??=
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);

/** Monday to Friday, 08:00-12:00 and 13:00-17:00, in the zone of this browser: only a proposal. */
const proposal = (): CalendarDraft => ({
  week: PROPOSED_WEEK.map(spansOf),
  timeZone: browserZone(),
  exceptions: [],
  reserved: "0",
});

/**
 * One working calendar (docs/PROJECTS-SCHEDULING.md, section 2), read and saved whole: the week,
 * the time zone and the periods that differ, and what comes from the ones above it.
 */
export function WorkCalendarEditor({
  scope,
  ownerId,
  readOnly = false,
}: {
  scope: Scope;
  ownerId: string | null;
  readOnly?: boolean;
}) {
  const [read, setRead] = useState<Read | null>(null);
  const [base, setBase] = useState<CalendarDraft | null>(null);
  const [draft, setDraft] = useState<CalendarDraft | null>(null);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<{ text: string; conflict: boolean } | null>(null);
  const [fault, setFault] = useState<Fault | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState("");
  const load = useCallback(async () => {
    const answer = await workCalendar({ data: { scope, ownerId } }).catch(() => null);
    setError(answer?.ok ? "" : failed(answer).error);
    if (!answer?.ok) return;
    const { calendar } = answer;
    const first =
      scope === "instance" && calendar.own.version === 0 ? proposal() : draftOf(calendar.own);
    setRead(calendar);
    setBase(first);
    setDraft(first);
    setRefused(null);
    setFault(null);
  }, [scope, ownerId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!read || !draft || !base)
    return error ? <Alert text={error} /> : <p className="text-sm text-muted">{t("Cargando…")}</p>;
  const proposing = scope === "instance" && read.own.version === 0;
  const dirty = proposing || !sameDraft(draft, base);
  const person = scope === "person";
  const change = (next: CalendarDraft) => {
    setDraft(next);
    setFault(null);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || readOnly || !dirty) return;
    const checked = check(draft, scope);
    if (!checked.ok) return setFault(checked);
    setBusy(true);
    const answer = await workCalendarSave({
      data: { scope, ownerId, version: read.own.version, ...checked.input },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) {
      const failure = failed(answer);
      return setRefused({ text: failure.error, conflict: failure.code === "conflict" });
    }
    toast(t("Calendario guardado."));
    await load();
  };
  const faultAt = (where: "day" | "exception", id: number | string) =>
    fault && where in fault.at && (fault.at as Record<string, unknown>)[where] === id
      ? t(fault.fault.text, fault.fault.vars)
      : "";

  return (
    <form
      data-ui="work-calendar"
      data-scope={scope}
      onSubmit={(event) => void save(event)}
      className="grid gap-4"
    >
      {proposing ? (
        <p role="status" className="rounded-md border border-accent/50 bg-inset p-3 text-sm">
          {t(
            "Esta instalación aún no tiene calendario laboral. Esto es una propuesta: no vale hasta que la guardes.",
          )}
        </p>
      ) : null}
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        <legend className="sr-only">{t("Calendario laboral")}</legend>
        <WeekPart
          scope={scope}
          week={draft.week}
          above={read.above}
          faultAt={(day) => faultAt("day", day)}
          onChange={(week) => change({ ...draft, week })}
        />
        {person ? (
          <Labeled
            label={t("Reservado cada día para otras cosas, como soporte o reuniones (en %)")}
          >
            <input
              type="number"
              min={0}
              max={90}
              step={5}
              value={draft.reserved}
              aria-invalid={fault !== null && "reserved" in fault.at ? true : undefined}
              onChange={(event) => change({ ...draft, reserved: event.target.value })}
              className={`${FIELD} max-w-32`}
            />
          </Labeled>
        ) : (
          <ZonePart
            scope={scope}
            value={draft.timeZone}
            above={read.above.timeZone}
            invalid={fault !== null && "zone" in fault.at}
            onChange={(timeZone) => change({ ...draft, timeZone })}
          />
        )}
        <ExceptionsPart
          person={person}
          exceptions={draft.exceptions}
          above={read.above}
          fresh={fresh}
          faultAt={(key) => faultAt("exception", key)}
          onAdd={() => {
            const today = dateKey(new Date());
            const added = { key: newKey(), from: today, to: today, hours: null, label: "" };
            setFresh(added.key);
            change({ ...draft, exceptions: [...draft.exceptions, added] });
          }}
          onChange={(exceptions) => change({ ...draft, exceptions })}
        />
      </fieldset>
      <p className="text-sm text-muted">
        {t(
          "Cambiarlo no mueve ninguna fecha: los proyectos ya planificados dirán que hay que revisarlas.",
        )}
      </p>
      {error ? <Alert text={error} /> : null}
      {fault ? (
        <p role="alert" className="text-sm text-danger">
          {t(fault.fault.text, fault.fault.vars)}
        </p>
      ) : null}
      {refused ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
          <span className="min-w-48 flex-1">
            {t(refused.text)}
            {refused.conflict ? (
              <span className="block text-xs text-muted">
                {t("Lo que has escrito sigue aquí hasta que vuelvas a leerlo.")}
              </span>
            ) : null}
          </span>
          {refused.conflict ? (
            <button type="button" onClick={() => void load()} className={PLAIN}>
              <RotateCcw className="size-4" />
              {t("Volver a leer")}
            </button>
          ) : null}
        </div>
      ) : null}
      {readOnly ? null : (
        <Actions>
          {read.own.version > 0 ? (
            <span className="mr-auto self-center text-xs text-muted">
              {t("Guardado el {0}", { 0: showTime(read.own.updatedAt) })}
            </span>
          ) : null}
          {dirty && !proposing ? (
            <button type="button" onClick={() => change(base)} className={QUIET}>
              {t("Deshacer los cambios")}
            </button>
          ) : null}
          <button type="submit" disabled={busy || !dirty} className={PRIMARY}>
            {busy ? t("Guardando…") : proposing ? t("Guardar esta propuesta") : t("Guardar")}
          </button>
        </Actions>
      )}
    </form>
  );
}

// ── Week ─────────────────────────────────────────────────────────────────────

function WeekPart({
  scope,
  week,
  above,
  faultAt,
  onChange,
}: {
  scope: Scope;
  week: Span[][] | null;
  above: Above;
  faultAt: (day: number) => string;
  onChange: (week: Span[][] | null) => void;
}) {
  const name = `week-${scope}`;
  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">{t("Semana")}</h3>
      {scope === "instance" ? null : (
        <div role="radiogroup" aria-label={t("De dónde sale la semana")} className="grid gap-0.5">
          <Choice
            name={name}
            checked={week === null}
            label={t("La de arriba")}
            onChoose={() => onChange(null)}
          />
          <Choice
            name={name}
            checked={week !== null}
            label={t("Una propia")}
            onChoose={() => onChange((above.week ?? PROPOSED_WEEK).map(spansOf))}
          />
        </div>
      )}
      {week ? (
        <>
          <ul className="grid gap-2">
            {week.map((spans, day) => (
              <li key={day}>
                <DayEditor
                  day={day}
                  spans={spans}
                  fault={faultAt(day)}
                  onChange={(next) =>
                    onChange(week.map((one, index) => (index === day ? next : one)))
                  }
                  onCopy={() => onChange(copyToWorkdays(week, day))}
                />
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">
            {t(
              "Un final a las 00:00 es la medianoche al acabar el día. Un día sin tramos no se trabaja.",
            )}
          </p>
        </>
      ) : above.week ? (
        <WeekSummary week={above.week} />
      ) : (
        <p className="text-sm text-muted">
          {t("Arriba nadie ha dicho todavía qué días se trabajan: sin ellos no se planifica.")}
        </p>
      )}
    </section>
  );
}

function Choice({
  name,
  checked,
  label,
  onChoose,
}: {
  name: string;
  checked: boolean;
  label: string;
  onChoose: () => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 text-sm">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={() => !checked && onChoose()}
        className="size-4 shrink-0"
      />
      {label}
    </label>
  );
}

function WeekSummary({ week }: { week: readonly (readonly (readonly [number, number])[])[] }) {
  return (
    <dl className="grid gap-1 rounded-md bg-inset p-3 text-sm">
      {week.map((hours, day) => (
        <div key={day} className="flex flex-wrap gap-x-3">
          <dt className="w-24 text-muted">{dayName(day)}</dt>
          <dd className="min-w-0 flex-1">{hours.length ? spansText(hours) : t("No se trabaja")}</dd>
        </div>
      ))}
    </dl>
  );
}

function DayEditor({
  day,
  spans,
  fault,
  onChange,
  onCopy,
}: {
  day: number;
  spans: Span[];
  fault: string;
  onChange: (spans: Span[]) => void;
  onCopy: () => void;
}) {
  const minutes = minutesOfDay(spans);
  return (
    <fieldset
      aria-invalid={fault ? true : undefined}
      className={`grid gap-2 rounded-md border p-3 ${fault ? "border-danger" : "border-line"}`}
    >
      <legend className="sr-only">{dayName(day)}</legend>
      <div className="flex flex-wrap items-center gap-x-3">
        <span aria-hidden="true" className="flex-1 text-sm font-medium">
          {dayName(day)}
        </span>
        <span className="text-xs text-muted">
          {spans.length ? lengthText(minutes) : t("No se trabaja")}
        </span>
        <button
          type="button"
          onClick={onCopy}
          aria-label={t("Copiar las horas del {0} de lunes a viernes", { 0: dayName(day) })}
          title={t("Copiar de lunes a viernes")}
          className={QUIET}
        >
          <Copy className="size-4" />
          <span className="hidden @xl:inline">{t("Copiar de lunes a viernes")}</span>
        </button>
      </div>
      <SpansEditor what={dayName(day)} spans={spans} onChange={onChange} />
      {fault ? <p className="text-xs text-danger">{fault}</p> : null}
    </fieldset>
  );
}

/** Intervals of one day: from, to, and a button to take each away. */
function SpansEditor({
  what,
  spans,
  onChange,
}: {
  what: string;
  spans: Span[];
  onChange: (spans: Span[]) => void;
}) {
  const [added, setAdded] = useState(false);
  const adder = useRef<HTMLButtonElement>(null);
  const set = (index: number, part: keyof Span, value: string) =>
    onChange(spans.map((span, at) => (at === index ? { ...span, [part]: value } : span)));
  return (
    <div className="grid gap-2">
      {spans.map((span, index) => {
        const words = { 0: index + 1, 1: what };
        return (
          <div key={index} className="flex items-center gap-2">
            <input
              type="time"
              value={span.from}
              step={300}
              autoFocus={added && index === spans.length - 1}
              aria-label={t("Desde, tramo {0} de {1}", words)}
              onChange={(event) => set(index, "from", event.target.value)}
              className={`${FIELD} max-w-36 flex-1`}
            />
            <span aria-hidden="true" className="text-muted">
              –
            </span>
            <input
              type="time"
              value={span.to}
              step={300}
              aria-label={t("Hasta, tramo {0} de {1}", words)}
              onChange={(event) => set(index, "to", event.target.value)}
              className={`${FIELD} max-w-36 flex-1`}
            />
            <button
              type="button"
              onClick={() => {
                onChange(spans.filter((_, at) => at !== index));
                adder.current?.focus();
              }}
              aria-label={t("Quitar el tramo {0} de {1}", words)}
              title={t("Quitar")}
              className={ICON_BUTTON}
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        );
      })}
      <button
        ref={adder}
        type="button"
        disabled={spans.length >= MOST_SPANS}
        onClick={() => {
          const last = spans.at(-1);
          // After the last one, an hour long; a first one, a morning.
          const next = last ? { from: last.to, to: "" } : { from: "09:00", to: "13:00" };
          setAdded(true);
          onChange([...spans, next]);
        }}
        aria-label={t("Añadir un tramo a {0}", { 0: what })}
        className={`${QUIET} justify-self-start`}
      >
        <Plus className="size-4" />
        {t("Añadir tramo")}
      </button>
    </div>
  );
}

// ── Time zone ────────────────────────────────────────────────────────────────

function ZonePart({
  scope,
  value,
  above,
  invalid,
  onChange,
}: {
  scope: Scope;
  value: string | null;
  above: string | null;
  invalid: boolean;
  onChange: (zone: string | null) => void;
}) {
  const options = useMemo(() => zonesWith(knownZones(), value, above), [value, above]);
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-semibold">{t("Zona horaria")}</h3>
      <Labeled
        label={t("Decide qué día es hoy para los proyectos: las fechas del plan no tienen hora.")}
      >
        <Select
          value={value ?? ""}
          onChange={(zone) => onChange(zone || null)}
          className={invalid ? "rounded-md ring-2 ring-danger" : ""}
        >
          {scope === "instance" ? (
            value ? null : (
              <option value="">{t("Elige una")}</option>
            )
          ) : (
            <option value="">
              {above ? t("La de arriba ({0})", { 0: above }) : t("La de arriba (todavía ninguna)")}
            </option>
          )}
          {options.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </Select>
      </Labeled>
    </section>
  );
}

// ── Periods ──────────────────────────────────────────────────────────────────

function ExceptionsPart({
  person,
  exceptions,
  above,
  fresh,
  faultAt,
  onAdd,
  onChange,
}: {
  person: boolean;
  exceptions: ExceptionDraft[];
  above: Above;
  fresh: string;
  faultAt: (key: string) => string;
  onAdd: () => void;
  onChange: (exceptions: ExceptionDraft[]) => void;
}) {
  const adder = useRef<HTMLButtonElement>(null);
  const fromAbove = [...above.exceptions].sort((a, b) => a.from.localeCompare(b.from));
  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">
        {person ? t("Días sin trabajar o con otras horas") : t("Festivos y días distintos")}
      </h3>
      <p className="text-xs text-muted">
        {person
          ? t(
              "De una persona no se guarda el porqué: solo las fechas y si trabaja o con qué horas.",
            )
          : t(
              "Cada periodo va de un día a otro, los dos incluidos. Un festivo es un periodo de un día.",
            )}
      </p>
      {exceptions.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
      ) : (
        <ul className="grid gap-2">
          {exceptions.map((item, index) => (
            <li key={item.key}>
              <ExceptionEditor
                item={item}
                person={person}
                focus={item.key === fresh}
                fault={faultAt(item.key)}
                onChange={(next) =>
                  onChange(exceptions.map((one, at) => (at === index ? next : one)))
                }
                onRemove={() => {
                  onChange(exceptions.filter((_, at) => at !== index));
                  adder.current?.focus();
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <button
        ref={adder}
        type="button"
        disabled={exceptions.length >= 1000}
        onClick={onAdd}
        className={`${PLAIN} justify-self-start`}
      >
        <Plus className="size-4" />
        {t("Añadir periodo")}
      </button>
      {fromAbove.length ? (
        <div className="grid gap-1">
          <h4 className="text-xs font-medium text-muted">{t("De arriba, solo para leer")}</h4>
          <ul className="grid max-h-60 gap-1 overflow-y-auto rounded-md bg-inset p-3 text-sm">
            {fromAbove.map((item, index) => (
              <li key={`${item.from} ${item.to} ${index}`} className="flex flex-wrap gap-x-3">
                <span className="min-w-0 flex-1">
                  {periodText(item.from, item.to)}
                  {item.label ? <span className="text-muted"> · {item.label}</span> : null}
                </span>
                <span className="text-xs text-muted">{spansText(item.hours)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function ExceptionEditor({
  item,
  person,
  focus,
  fault,
  onChange,
  onRemove,
}: {
  item: ExceptionDraft;
  person: boolean;
  focus: boolean;
  fault: string;
  onChange: (item: ExceptionDraft) => void;
  onRemove: () => void;
}) {
  const what = item.label.trim() || periodText(item.from, item.to);
  return (
    <fieldset
      aria-invalid={fault ? true : undefined}
      className={`grid gap-3 rounded-md border p-3 ${fault ? "border-danger" : "border-line"}`}
    >
      <legend className="sr-only">{what}</legend>
      <div className="grid gap-3 @md:grid-cols-2">
        <Labeled label={t("Desde")}>
          <input
            type="date"
            value={item.from}
            autoFocus={focus}
            required
            onChange={(event) => {
              const from = event.target.value;
              // A later start takes the end with it: one day is the usual.
              onChange({ ...item, from, to: item.to && item.to >= from ? item.to : from });
            }}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Hasta")}>
          <input
            type="date"
            value={item.to}
            min={item.from || undefined}
            required
            onChange={(event) => onChange({ ...item, to: event.target.value })}
            className={FIELD}
          />
        </Labeled>
      </div>
      {person ? null : (
        <Labeled label={t("Nombre")}>
          <input
            value={item.label}
            maxLength={80}
            placeholder={t("Por ejemplo, Año Nuevo")}
            onChange={(event) => onChange({ ...item, label: event.target.value })}
            className={FIELD}
          />
        </Labeled>
      )}
      <Labeled label={t("Esos días")}>
        <Select
          value={item.hours ? "hours" : "off"}
          onChange={(value) =>
            onChange({
              ...item,
              hours: value === "hours" ? [{ from: "08:00", to: "14:00" }] : null,
            })
          }
        >
          <option value="off">{t("No se trabaja")}</option>
          <option value="hours">{t("Se trabaja con otras horas")}</option>
        </Select>
      </Labeled>
      {item.hours ? (
        <SpansEditor
          what={what}
          spans={item.hours}
          onChange={(hours) => onChange({ ...item, hours })}
        />
      ) : null}
      {fault ? <p className="text-xs text-danger">{fault}</p> : null}
      <button
        type="button"
        onClick={onRemove}
        aria-label={t("Quitar {0}", { 0: what })}
        className={`${QUIET} justify-self-end`}
      >
        <Trash2 className="size-4" />
        {t("Quitar")}
      </button>
    </fieldset>
  );
}
