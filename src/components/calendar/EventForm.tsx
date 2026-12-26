import { useState } from "react";
import { addDays, at, clock, dateKey, fromKey, zone } from "@/app/calendar/dates";
import type { OutsideEvent } from "@/app/calendar/elsewhere";
import { ALERTS, alertWords, DAY_ALERTS, dayName, nthWords, ruleWords } from "@/app/calendar/words";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { formatRule, isLastOfMonth, nthOf, parseRule, type Rule } from "@/domain/calendar/rule";
import { dayNumber, isDate, weekday } from "@/domain/calendar/time";
import { calendarSaveEvent, type ShownCalendar } from "@/server/calendar.functions";
import type { CalendarEvent, EventInput, Scope } from "@/server/calendar-events";
import type { Slot } from "./views";

/** Write an event or a reminder, or change one. Only its title is needed. */

const box = "h-10 min-w-0 rounded-md border border-line bg-inset px-3 text-sm";
const field = `${box} w-full`;
const button = "h-10 rounded-md border border-line px-3 text-sm hover:bg-elevated";
const primary =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";

const plain: Rule = { freq: "daily", interval: 1, days: [], nth: null, until: null, count: null };

/** The usual ways to repeat, for a day; the rest is written by hand. */
function presets(start: string): { value: string; label: string }[] {
  const day = weekday(dayNumber(start));
  const month = Number(start.slice(8));
  const rules: Rule[] = [
    plain,
    { ...plain, freq: "weekly", days: [0, 1, 2, 3, 4] },
    { ...plain, freq: "weekly", days: [day] },
    { ...plain, freq: "weekly", interval: 2, days: [day] },
    { ...plain, freq: "monthly" },
    ...(month <= 28 ? [{ ...plain, freq: "monthly" as const, nth: nthOf(start) }] : []),
    ...(isLastOfMonth(start) ? [{ ...plain, freq: "monthly" as const, nth: -1 }] : []),
    { ...plain, freq: "yearly" },
  ];
  return rules
    .filter((rule) => day < 5 || rule.days.length !== 5)
    .map((rule) => formatRule(rule, start))
    .map((value) => ({ value, label: ruleWords(value, start) }));
}

export function EventForm({
  event,
  slot,
  kind = "event",
  copy,
  calendars,
  onClose,
  onSaved,
}: {
  event?: CalendarEvent;
  slot?: Slot;
  kind?: "event" | "reminder";
  /** One of another instance, to write a copy of that day here. */
  copy?: Omit<OutsideEvent, "calendar">;
  /** Those where the person may schedule. */
  calendars: ShownCalendar[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState(() => {
    const from = event ?? copy?.event;
    const start = from?.start ?? slot?.start ?? Date.now();
    const end = from?.end ?? slot?.end ?? start + 3_600_000;
    const allDay = from?.allDay ?? slot?.allDay ?? false;
    const startDay = from?.allDay ? from.startDate : (slot?.day ?? dateKey(new Date(start)));
    const endDay = from?.allDay
      ? dateKey(addDays(fromKey(from.endDate), -1))
      : allDay
        ? startDay
        : dateKey(new Date(end));
    return {
      kind: from?.kind ?? kind,
      calendarId: event?.calendarId ?? calendars[0]?.id ?? "",
      title: from?.title ?? "",
      description: event?.description ?? "",
      location: from?.location ?? "",
      allDay,
      startDay,
      endDay,
      startTime: allDay ? "09:00" : clock(start),
      endTime: allDay ? "10:00" : clock(end),
      rule: event?.rule ?? "",
      alert: event ? (event.alertMinutes === null ? "" : String(event.alertMinutes)) : "",
      alertMail: event?.alertMail ?? false,
    };
  });
  const [custom, setCustom] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (next: Partial<typeof form>) => setForm((current) => ({ ...current, ...next }));
  const reminder = form.kind === "reminder";
  const valid = isDate(form.startDay) && isDate(form.endDay);

  const usual = isDate(form.startDay) ? presets(form.startDay) : [];
  const alerts = form.allDay ? DAY_ALERTS : ALERTS;

  /** Moving the start takes the end along, so it lasts the same. */
  const moveStart = (day: string, hour: string) => {
    if (!isDate(day) || !hour) return change({ startDay: day, startTime: hour });
    const last = at(form.endDay, form.endTime) - at(form.startDay, form.startTime);
    const end = at(day, hour) + (Number.isFinite(last) && last > 0 ? last : 3_600_000);
    const days = Math.max(0, dayNumber(form.endDay) - dayNumber(form.startDay));
    const rule = form.rule ? parseRule(form.rule) : null;
    // «Every Tuesday», on a Wednesday now: every Wednesday.
    if (rule && day !== form.startDay) {
      if (rule.freq === "weekly" && rule.days.length < 2) rule.days = [weekday(dayNumber(day))];
      if (rule.nth !== null) rule.nth = Number(day.slice(8)) > 28 ? -1 : nthOf(day);
    }
    change({
      startDay: day,
      startTime: hour,
      endDay: form.allDay ? dateKey(addDays(fromKey(day), days)) : dateKey(new Date(end)),
      endTime: form.allDay ? form.endTime : clock(end),
      rule: rule ? formatRule(rule, day) : form.rule,
    });
  };

  const save = async (scope: Scope) => {
    setAsking(false);
    setBusy(true);
    setError("");
    const start = at(form.startDay, form.startTime);
    const data: EventInput = {
      calendarId: form.calendarId,
      kind: form.kind,
      title: form.title,
      description: form.description,
      location: reminder ? "" : form.location,
      allDay: form.allDay,
      start,
      end: reminder ? start : at(form.endDay, form.endTime),
      startDate: form.startDay,
      endDate: dateKey(addDays(fromKey(reminder ? form.startDay : form.endDay), 1)),
      timeZone: zone(),
      rule: form.rule || null,
      alertMinutes: form.alert === "" ? null : Number(form.alert),
      alertMail: form.alertMail,
    };
    const answer = await calendarSaveEvent({
      data: {
        target: event
          ? { id: event.id, occurrence: event.occurrence, version: event.version, scope }
          : null,
        event: data,
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(answer?.error ?? "No se pudo guardar.");
    // To be told also when Grafito is behind other windows.
    if (
      data.alertMinutes !== null &&
      typeof Notification !== "undefined" &&
      Notification.permission === "default"
    )
      void Notification.requestPermission().catch(() => undefined);
    onSaved();
  };

  if (asking)
    return (
      <ScopeDialog
        title={t("Cambiar un evento que se repite")}
        // Another repetition cannot be only of one day.
        scopes={
          form.rule === (event?.rule ?? "") ? ["one", "following", "all"] : ["following", "all"]
        }
        action={t("Guardar")}
        onClose={() => setAsking(false)}
        onPick={(scope) => void save(scope)}
      />
    );

  return (
    <Modal
      keepOpen
      title={
        event
          ? reminder
            ? t("Editar recordatorio")
            : t("Editar evento")
          : reminder
            ? t("Nuevo recordatorio")
            : t("Nuevo evento")
      }
      onClose={onClose}
    >
      <form
        data-ui="calendar-form"
        className="flex flex-col gap-3 text-sm"
        onKeyDown={(key) => {
          if (key.key === "Escape") onClose();
        }}
        onSubmit={(submit) => {
          submit.preventDefault();
          if (event?.occurrence && event.rule) setAsking(true);
          else void save("all");
        }}
      >
        {copy ? (
          <p className="text-muted">
            {t("Es una copia de este día: no seguirá los cambios de {0}.", { 0: copy.place.name })}
          </p>
        ) : null}
        <input
          required
          autoFocus
          maxLength={500}
          aria-label={t("Asunto")}
          placeholder={t("Asunto")}
          value={form.title}
          onChange={(input) => change({ title: input.target.value })}
          className="h-12 w-full border-b-2 border-line bg-transparent px-1 text-lg font-medium outline-none focus:border-accent"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex h-9 items-center gap-0.5 rounded-lg bg-inset p-0.5">
            {(
              [
                ["event", "Evento"],
                ["reminder", "Recordatorio"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={form.kind === value}
                onClick={() =>
                  change({
                    kind: value,
                    ...(value === "reminder" && form.alert === "" && !form.allDay
                      ? { alert: "0" }
                      : {}),
                  })
                }
                className={`h-8 rounded-md px-3 ${form.kind === value ? "bg-surface font-medium shadow-sm" : "text-muted hover:text-fg"}`}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <label className="flex h-9 items-center gap-2">
            <input
              type="checkbox"
              checked={form.allDay}
              onChange={(input) => change({ allDay: input.target.checked, alert: "" })}
              className="size-4 accent-accent"
            />
            {t("Todo el día")}
          </label>
        </div>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <label className="flex min-w-0 flex-col gap-1">
            {reminder ? t("Fecha") : t("Empieza")}
            <input
              type="date"
              required
              aria-label={reminder ? t("Fecha") : t("Empieza")}
              value={form.startDay}
              onChange={(input) => moveStart(input.target.value, form.startTime)}
              className={field}
            />
          </label>
          {form.allDay ? null : (
            <input
              type="time"
              required
              aria-label={t("Hora de inicio")}
              value={form.startTime}
              onChange={(input) => moveStart(form.startDay, input.target.value)}
              className={`${box} w-28`}
            />
          )}
          {reminder ? null : (
            <>
              <label className="col-start-1 flex min-w-0 flex-col gap-1">
                {t("Termina")}
                <input
                  type="date"
                  required
                  aria-label={t("Termina")}
                  min={form.startDay}
                  value={form.endDay}
                  onChange={(input) => change({ endDay: input.target.value })}
                  className={field}
                />
              </label>
              {form.allDay ? null : (
                <input
                  type="time"
                  required
                  aria-label={t("Hora de fin")}
                  value={form.endTime}
                  onChange={(input) => change({ endTime: input.target.value })}
                  className={`${box} w-28`}
                />
              )}
            </>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {event?.changed ? null : (
            <label className="flex min-w-0 flex-col gap-1">
              {t("Repetir")}
              <Select
                label={t("Repetir")}
                height="h-10"
                value={custom ? "custom" : form.rule}
                onChange={(value) => {
                  setCustom(value === "custom");
                  if (value !== "custom") change({ rule: value });
                  else if (!form.rule)
                    change({
                      rule: formatRule(
                        { ...plain, freq: "weekly", days: [weekday(dayNumber(form.startDay))] },
                        form.startDay,
                      ),
                    });
                }}
                className="text-sm"
              >
                <option value="">{t("No se repite")}</option>
                {usual.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
                {!custom && form.rule && !usual.some((item) => item.value === form.rule) ? (
                  <option value={form.rule}>{ruleWords(form.rule, form.startDay)}</option>
                ) : null}
                <option value="custom">{t("Personalizar…")}</option>
              </Select>
            </label>
          )}
          <label className="flex min-w-0 flex-col gap-1">
            {t("Aviso")}
            <Select
              label={t("Aviso")}
              height="h-10"
              value={form.alert}
              onChange={(value) => change({ alert: value })}
              className="text-sm"
            >
              {alerts.map((item) => (
                <option key={item.value} value={item.value}>
                  {t(item.label)}
                </option>
              ))}
              {alerts.some((item) => item.value === form.alert) ? null : (
                <option value={form.alert}>{alertWords(Number(form.alert), form.allDay)}</option>
              )}
            </Select>
          </label>
        </div>
        {custom && valid ? (
          <CustomRule
            rule={form.rule}
            start={form.startDay}
            onChange={(rule) => change({ rule })}
          />
        ) : null}
        {form.alert === "" ? null : (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.alertMail}
              onChange={(input) => change({ alertMail: input.target.checked })}
              className="size-4 accent-accent"
            />
            {t("Avisarme también por correo")}
          </label>
        )}
        <label className="flex flex-col gap-1">
          {t("Calendario")}
          <Select
            label={t("Calendario")}
            height="h-10"
            value={form.calendarId}
            onChange={(value) => change({ calendarId: value })}
            className="text-sm"
          >
            {calendars.map((item) => (
              <option key={item.id} value={item.id}>
                {item.ownerName ? `${item.name} · ${item.ownerName}` : item.name}
              </option>
            ))}
          </Select>
        </label>
        {reminder ? null : (
          <label className="flex flex-col gap-1">
            {t("Lugar")}
            <input
              aria-label={t("Lugar")}
              maxLength={500}
              value={form.location}
              onChange={(input) => change({ location: input.target.value })}
              className={field}
            />
          </label>
        )}
        <label className="flex flex-col gap-1">
          {t("Descripción")}
          <textarea
            aria-label={t("Descripción")}
            rows={3}
            maxLength={20_000}
            value={form.description}
            onChange={(input) => change({ description: input.target.value })}
            className="w-full rounded-md border border-line bg-inset p-3"
          />
        </label>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 border-t border-line bg-surface p-4">
          <button type="button" onClick={onClose} className={button}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !form.calendarId || !valid} className={primary}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const UNITS = [
  ["daily", "días"],
  ["weekly", "semanas"],
  ["monthly", "meses"],
  ["yearly", "años"],
] as const;

function CustomRule({
  rule: text,
  start,
  onChange,
}: {
  rule: string;
  start: string;
  onChange: (rule: string) => void;
}) {
  const rule = parseRule(text) ?? plain;
  const set = (next: Partial<Rule>) => onChange(formatRule({ ...rule, ...next }, start));
  const own = weekday(dayNumber(start));
  const ends = rule.count ? "count" : rule.until ? "until" : "never";
  return (
    <fieldset
      data-ui="calendar-custom-rule"
      className="flex flex-col gap-3 rounded-md border border-line p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        {t("Cada")}
        <input
          type="number"
          min={1}
          max={999}
          aria-label={t("Cada cuánto")}
          value={rule.interval}
          onChange={(input) =>
            set({
              interval: Math.max(1, Math.min(999, Math.round(Number(input.target.value) || 1))),
            })
          }
          className={`${box} w-20`}
        />
        <Select
          label={t("Unidad")}
          height="h-10"
          value={rule.freq}
          onChange={(value) =>
            set({
              freq: value as Rule["freq"],
              days: value === "weekly" ? [own] : [],
              nth: null,
            })
          }
          className="w-32"
        >
          {UNITS.map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </Select>
      </div>
      {rule.freq === "weekly" ? (
        <div role="group" aria-label={t("Días de la semana")} className="flex flex-wrap gap-1">
          {Array.from({ length: 7 }, (_, day) => {
            const on = rule.days.includes(day);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                aria-label={dayName(day)}
                // The day it starts on is always one of them.
                disabled={day === own}
                onClick={() =>
                  set({
                    days: on ? rule.days.filter((item) => item !== day) : [...rule.days, day],
                  })
                }
                className={`grid size-9 place-items-center rounded-full text-xs uppercase ${on ? "bg-accent font-medium text-accent-fg" : "bg-inset text-muted hover:text-fg"}`}
              >
                {dayName(day, "short").slice(0, 2)}
              </button>
            );
          })}
        </div>
      ) : null}
      {rule.freq === "monthly" ? (
        <Select
          label={t("Qué día del mes")}
          height="h-10"
          value={String(rule.nth ?? "")}
          onChange={(value) => set({ nth: value ? Number(value) : null })}
          className="text-sm"
        >
          <option value="">{t("el día {0}", { 0: Number(start.slice(8)) })}</option>
          {Number(start.slice(8)) <= 28 ? (
            <option value={nthOf(start)}>{nthWords(start)}</option>
          ) : null}
          {isLastOfMonth(start) ? <option value="-1">{nthWords(start, -1)}</option> : null}
        </Select>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          label={t("Hasta cuándo")}
          height="h-10"
          value={ends}
          onChange={(value) => {
            set({
              count: value === "count" ? 10 : null,
              until: value === "until" ? dateKey(addDays(fromKey(start), 90)) : null,
            });
          }}
          className="w-48"
        >
          <option value="never">{t("Sin final")}</option>
          <option value="until">{t("Hasta una fecha")}</option>
          <option value="count">{t("Un número de veces")}</option>
        </Select>
        {ends === "until" ? (
          <input
            type="date"
            aria-label={t("Último día")}
            min={start}
            value={rule.until ?? ""}
            onChange={(input) => isDate(input.target.value) && set({ until: input.target.value })}
            className={`${box} w-40`}
          />
        ) : null}
        {ends === "count" ? (
          <input
            type="number"
            min={1}
            max={1000}
            aria-label={t("Veces")}
            value={rule.count ?? 1}
            onChange={(input) =>
              set({
                count: Math.max(1, Math.min(1000, Math.round(Number(input.target.value) || 1))),
              })
            }
            className={`${box} w-24`}
          />
        ) : null}
      </div>
    </fieldset>
  );
}

const SCOPES: Record<Scope, string> = {
  one: "Solo este día",
  following: "Este y los siguientes",
  all: "Todos",
};

/** Of an event that repeats: which of its days. */
export function ScopeDialog({
  title,
  scopes,
  action,
  danger = false,
  onClose,
  onPick,
}: {
  title: string;
  scopes: Scope[];
  action: string;
  danger?: boolean;
  onClose: () => void;
  onPick: (scope: Scope) => void;
}) {
  const [scope, setScope] = useState<Scope>(scopes[0]!);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        data-ui="calendar-scope"
        className="flex flex-col gap-1 text-sm"
        onSubmit={(submit) => {
          submit.preventDefault();
          onPick(scope);
        }}
      >
        {scopes.map((item) => (
          <label
            key={item}
            className="flex h-11 items-center gap-3 rounded-md px-2 hover:bg-elevated"
          >
            <input
              type="radio"
              name="scope"
              autoFocus={item === scopes[0]}
              checked={scope === item}
              onChange={() => setScope(item)}
              className="size-4 accent-accent"
            />
            {t(SCOPES[item])}
          </label>
        ))}
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={button}>
            {t("Cancelar")}
          </button>
          <button type="submit" className={danger ? `${primary} bg-danger text-bg` : primary}>
            {action}
          </button>
        </div>
      </form>
    </Modal>
  );
}
