import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { addDays, type Slot } from "@/domain/clinic-agenda";
import { clinicSlots } from "@/server/clinic-appointments.functions";
import { dayAt, hourOf, longDay, shortDay, slotKey } from "./when";

export type SlotsFor = {
  orgId: string;
  serviceId: string;
  professionalId?: string;
  roomId?: string;
  patientId?: string;
  minutes: number;
  except?: string;
};

/**
 * The free times of a day, with the week around it to go to another. They are asked for again when
 * what they are for changes; one that was chosen and is not free any more is let go.
 */
export function Slots({
  of,
  first,
  day,
  onDay,
  slot,
  onSlot,
  own,
  nameOf,
  error,
}: {
  /** Null while something is missing to know them. */
  of: SlotsFor | null;
  /** The first day that may be. */
  first: string;
  day: string;
  onDay: (day: string) => void;
  slot: Slot | null;
  onSlot: (slot: Slot | null) => void;
  /** The one it has, which is free for it although it does not begin where the others do. */
  own?: Slot;
  nameOf: (professionalId: string) => string;
  error?: string;
}) {
  const [week, setWeek] = useState(day);
  if (day < week || day > addDays(week, 6)) setWeek(day < first ? first : day);
  const [found, setFound] = useState<{ key: string; slots: Slot[] } | null>(null);
  const [failed, setFailed] = useState("");
  const latest = useRef({ day, slot, own, onDay, onSlot });
  latest.current = { day, slot, own, onDay, onSlot };
  const key = of ? JSON.stringify([of, week]) : "";
  useEffect(() => {
    if (!key) return;
    let on = true;
    const [ask, from] = JSON.parse(key) as [SlotsFor, string];
    const wait = setTimeout(
      () =>
        void clinicSlots({ data: { ...ask, day: from, days: 7 } })
          .catch(() => null)
          .then((answer) => {
            if (!on) return;
            setFailed(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
            if (!answer?.ok) return;
            const now = latest.current;
            const slots = [...answer.slots];
            if (now.own && !slots.some((one) => slotKey(one) === slotKey(now.own!)))
              slots.push(now.own);
            slots.sort((one, other) => one.start - other.start);
            setFound({ key, slots });
            const chosen = now.slot;
            if (chosen) {
              // Asked for by a press on the agenda: the free time that is there.
              const near = slots.find(
                (one) =>
                  (!chosen.professionalId || one.professionalId === chosen.professionalId) &&
                  one.start <= chosen.start &&
                  chosen.start < one.start + ask.minutes * 60_000,
              );
              if (dayAt(chosen.start) >= from && dayAt(chosen.start) <= addDays(from, 6))
                now.onSlot(near ?? null);
            }
          }),
      200,
    );
    return () => {
      on = false;
      clearTimeout(wait);
    };
  }, [key]);
  const days = Array.from({ length: 7 }, (_, count) => addDays(week, count));
  const ready = found?.key === key ? found.slots : null;
  const on = (one: string) => (ready ?? []).filter((free) => dayAt(free.start) === one);
  const mine = on(day);
  const next =
    days.find((one) => one > day && on(one).length) ?? days.find((one) => on(one).length);
  const arrow =
    "grid h-14 w-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-30";
  if (!of)
    return <p className="text-sm text-muted">{t("Elige antes el servicio y la duración.")}</p>;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={t("Semana anterior")}
          title={t("Semana anterior")}
          disabled={week <= first}
          onClick={() => {
            const to = addDays(week, -7);
            const start = to < first ? first : to;
            setWeek(start);
            onDay(start);
          }}
          className={arrow}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <div
          role="group"
          aria-label={t("Día")}
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
        >
          {days.map((one) => {
            const free = on(one).length;
            return (
              <button
                key={one}
                type="button"
                aria-pressed={one === day}
                aria-label={`${longDay(one)}: ${t("{0} horas libres", { 0: free })}`}
                onClick={() => onDay(one)}
                className="h-14 min-w-20 flex-1 rounded-md border border-line px-1 text-xs hover:bg-elevated aria-pressed:border-accent aria-pressed:bg-accent/15"
              >
                <span className="block whitespace-nowrap">{shortDay(one)}</span>
                <span className={free ? "text-muted" : "text-faint"}>{ready ? free : "…"}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-label={t("Semana siguiente")}
          title={t("Semana siguiente")}
          onClick={() => {
            const to = addDays(week, 7);
            setWeek(to);
            onDay(to);
          }}
          className={arrow}
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
      <fieldset
        data-ui="clinic-slots"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "clinic-slots-error" : undefined}
        tabIndex={error ? -1 : undefined}
        className="min-w-0 outline-none"
      >
        <legend className="mb-2 text-sm text-muted">
          {t("Hora")}
          <span aria-hidden="true" className="ml-0.5 text-danger">
            *
          </span>
        </legend>
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {failed}
          </p>
        ) : !ready ? (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        ) : mine.length ? (
          <div className="flex flex-wrap gap-2">
            {mine.map((one) => (
              <label
                key={slotKey(one)}
                className="flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated has-checked:border-accent has-checked:bg-accent has-checked:text-accent-fg has-focus-visible:outline-2 has-focus-visible:outline-accent"
              >
                <input
                  type="radio"
                  name="clinic-slot"
                  className="sr-only"
                  checked={Boolean(slot && slotKey(slot) === slotKey(one))}
                  onChange={() => onSlot(one)}
                />
                <span className="tabular-nums">{hourOf(one.start)}</span>
                {of.professionalId ? null : (
                  <span className="truncate text-xs">{nameOf(one.professionalId)}</span>
                )}
              </label>
            ))}
          </div>
        ) : (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
            {next
              ? t("Ese día no hay horas libres.")
              : t("No hay horas libres en estos siete días.")}
            {next ? (
              <button
                type="button"
                onClick={() => onDay(next)}
                className="min-h-11 text-accent underline underline-offset-4"
              >
                {t("Ir al {0}", { 0: longDay(next) })}
              </button>
            ) : null}
          </p>
        )}
        {error ? (
          <p id="clinic-slots-error" className="mt-2 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </fieldset>
    </div>
  );
}
