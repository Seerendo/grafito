import { intl, t } from "@/app/i18n";
import { nthOf, parseRule, type Rule } from "@/domain/calendar/rule";
import { dayNumber, weekday } from "@/domain/calendar/time";
import type { CalendarEvent } from "@/server/calendar-events";
import { addDays, dateKey, fromKey, time } from "./dates";

/** What the calendar says of an event in words: when it is, how it repeats, its alert. */

const NTH: Record<string, string> = {
  "1": "primer",
  "2": "segundo",
  "3": "tercer",
  "4": "cuarto",
  "-1": "último",
};

/** The name of a day of the week, 0 Monday. */
export function dayName(day: number, width: "long" | "short" = "long"): string {
  // 1 January 2024 was a Monday.
  return new Date(2024, 0, 1 + day).toLocaleDateString(intl(), { weekday: width });
}

/** «el segundo martes»: which one of its month a date is. */
export function nthWords(start: string, nth = nthOf(start)): string {
  return t("el {0} {1}", {
    0: t(NTH[String(nth)] ?? "primer"),
    1: dayName(weekday(dayNumber(start))),
  });
}

function every(rule: Rule, start: string): string {
  const many = rule.interval > 1;
  const count = { 0: rule.interval };
  switch (rule.freq) {
    case "daily":
      return many ? t("Cada {0} días", count) : t("Cada día");
    case "weekly": {
      const days = rule.days.length ? rule.days : [weekday(dayNumber(start))];
      if (!many && days.join() === "0,1,2,3,4") return t("De lunes a viernes");
      const names = days.map((day) => dayName(day, days.length > 2 ? "short" : "long")).join(", ");
      return many
        ? t("Cada {0} semanas: {1}", { 0: rule.interval, 1: names })
        : t("Cada semana: {0}", { 0: names });
    }
    case "monthly": {
      const when =
        rule.nth === null
          ? t("el día {0}", { 0: Number(start.slice(8)) })
          : nthWords(start, rule.nth);
      return many
        ? t("Cada {0} meses, {1}", { 0: rule.interval, 1: when })
        : t("Cada mes, {0}", { 0: when });
    }
    case "yearly":
      return many ? t("Cada {0} años", count) : t("Cada año");
  }
}

export function ruleWords(text: string, start: string): string {
  const rule = parseRule(text);
  if (!rule) return "";
  const base = every(rule, start);
  if (rule.count) return `${base} · ${t("{0} veces", { 0: rule.count })}`;
  if (rule.until)
    return `${base} · ${t("hasta el {0}", {
      0: fromKey(rule.until).toLocaleDateString(intl(), { dateStyle: "medium" }),
    })}`;
  return base;
}

export const ALERTS: { value: string; label: string }[] = [
  { value: "", label: "Sin aviso" },
  { value: "0", label: "A su hora" },
  { value: "5", label: "5 minutos antes" },
  { value: "10", label: "10 minutos antes" },
  { value: "15", label: "15 minutos antes" },
  { value: "30", label: "30 minutos antes" },
  { value: "60", label: "1 hora antes" },
  { value: "120", label: "2 horas antes" },
  { value: "1440", label: "1 día antes" },
  { value: "2880", label: "2 días antes" },
  { value: "10080", label: "1 semana antes" },
];

/** An all-day event is told by the day, at nine in the morning. */
export const DAY_ALERTS: { value: string; label: string }[] = [
  { value: "", label: "Sin aviso" },
  { value: "-540", label: "El mismo día a las 9:00" },
  { value: "900", label: "El día anterior a las 9:00" },
  { value: "2340", label: "2 días antes a las 9:00" },
  { value: "9540", label: "1 semana antes a las 9:00" },
];

export function alertWords(minutes: number, allDay: boolean): string {
  const known = (allDay ? DAY_ALERTS : ALERTS).find((item) => item.value === String(minutes));
  if (known) return t(known.label);
  if (minutes % 1440 === 0) return t("{0} días antes", { 0: minutes / 1440 });
  if (minutes % 60 === 0) return t("{0} horas antes", { 0: minutes / 60 });
  return t("{0} minutos antes", { 0: minutes });
}

type When = Pick<CalendarEvent, "allDay" | "start" | "end" | "startDate" | "endDate" | "kind">;

export function whenWords(event: When): string {
  if (event.allDay) {
    const last = addDays(fromKey(event.endDate), -1);
    const first = fromKey(event.startDate);
    if (dateKey(last) === event.startDate)
      return first.toLocaleDateString(intl(), { dateStyle: "full" });
    return new Intl.DateTimeFormat(intl(), { dateStyle: "long" }).formatRange(first, last);
  }
  const start = new Date(event.start);
  const day = start.toLocaleDateString(intl(), { dateStyle: "full" });
  if (event.kind === "reminder" || event.end === event.start)
    return `${day} · ${time(event.start)}`;
  if (dateKey(start) === dateKey(new Date(event.end)))
    return `${day} · ${time(event.start)} – ${time(event.end)}`;
  const both: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  return `${start.toLocaleString(intl(), both)} – ${new Date(event.end).toLocaleString(intl(), both)}`;
}

/** When a message goes out. */
export const sendWords = (ms: number) =>
  new Date(ms).toLocaleString(intl(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
