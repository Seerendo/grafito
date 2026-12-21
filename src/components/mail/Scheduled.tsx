import { ArrowLeft, CalendarClock, CircleAlert, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { addDays, at, clock, dateKey, startOfDay } from "@/app/calendar/dates";
import { sendWords } from "@/app/calendar/words";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Popover } from "@/components/calendar/EventCard";
import { Modal } from "@/components/ui/Modal";
import { mailScheduled, mailScheduledAct } from "@/server/mailbox.functions";
import type { ScheduledView } from "@/server/mail/scheduled";

/**
 * Mail waiting to go out: choosing when, and what can be done with it before then. The same
 * card shows in the mail window and in the calendar.
 */

const field = "h-10 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm";
const button =
  "h-9 rounded-md border border-line px-3 text-sm hover:bg-elevated disabled:opacity-50";
const primary =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";

/** The times people ask for most, those still to come. */
function usual(now: Date): { label: string; at: number }[] {
  const today = startOfDay(now);
  const hour = (day: Date, value: number) => at(dateKey(day), `${value}:00`);
  const monday = addDays(today, ((8 - today.getDay()) % 7 || 7) as number);
  const tomorrow = addDays(today, 1);
  return [
    ...(now.getHours() < 17 ? [{ label: "Hoy por la tarde", at: hour(today, 18) }] : []),
    { label: "Mañana por la mañana", at: hour(tomorrow, 8) },
    { label: "Mañana por la tarde", at: hour(tomorrow, 14) },
    ...(dateKey(monday) === dateKey(tomorrow)
      ? []
      : [{ label: "El lunes por la mañana", at: hour(monday, 8) }]),
  ];
}

/** When a message goes out. */
export function PickTime({
  initial,
  busy,
  error,
  onClose,
  onPick,
}: {
  initial?: number;
  busy: boolean;
  error: string;
  onClose: () => void;
  onPick: (sendAt: number) => void;
}) {
  const [now] = useState(() => new Date());
  const first = initial && initial > now.getTime() ? initial : usual(now)[0]!.at;
  const [day, setDay] = useState(dateKey(new Date(first)));
  const [hour, setHour] = useState(clock(first));
  const chosen = day && hour ? at(day, hour) : Number.NaN;
  const good = Number.isFinite(chosen) && chosen > now.getTime();
  return (
    <Modal title={t("Programar envío")} onClose={onClose}>
      <form
        data-ui="mail-schedule"
        className="flex flex-col gap-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (good) onPick(chosen);
        }}
      >
        <ul className="flex flex-col">
          {usual(now).map((item) => (
            <li key={item.label}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(item.at)}
                className="flex h-11 w-full items-center justify-between gap-3 rounded-md px-2 text-left hover:bg-elevated"
              >
                {t(item.label)}
                <span className="text-muted tabular-nums">
                  {new Date(item.at).toLocaleString(intl(), {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="grid grid-cols-[1fr_7rem] gap-2 border-t border-line pt-3">
          <input
            type="date"
            required
            aria-label={t("Fecha")}
            min={dateKey(now)}
            value={day}
            onChange={(event) => setDay(event.target.value)}
            className={field}
          />
          <input
            type="time"
            required
            aria-label={t("Hora")}
            value={hour}
            onChange={(event) => setHour(event.target.value)}
            className={field}
          />
        </div>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={`${button} h-10`}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !good} className={primary}>
            {busy ? t("Programando…") : t("Programar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const STATE: Record<ScheduledView["state"], string> = {
  waiting: "Programado",
  sending: "Enviando…",
  sent: "Enviado",
  failed: "No se envió",
  cancelled: "Cancelado",
};

/** One message, and what can still be done with it. */
export function ScheduledMessage({
  message,
  onChange,
}: {
  message: ScheduledView;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const act = async (
    data: { act: "cancel" | "remove" } | { act: "time"; sendAt: number | null },
    done: (draft: boolean) => string,
  ) => {
    setBusy(true);
    setError("");
    const answer = await mailScheduledAct({ data: { id: message.id, ...data } }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(answer?.error ?? "No se pudo completar.");
    setPicking(false);
    toast(done(answer.draft));
    onChange();
  };
  const waiting = message.state === "waiting";
  const stopped = message.state === "failed" || message.state === "cancelled";
  return (
    <div data-scheduled={message.subject} data-state={message.state} className="min-w-0 text-sm">
      <h3 className="text-base leading-snug font-semibold break-words">
        {message.subject || t("(Sin asunto)")}
      </h3>
      <p className="mt-0.5 text-muted first-letter:uppercase">{sendWords(message.sendAt)}</p>
      <p className="mt-1 line-clamp-2 break-words text-muted">
        {t("Para")}: {message.recipients || "—"}
      </p>
      <p className="truncate text-xs text-faint">{message.accountEmail}</p>
      {waiting ? null : (
        <p
          className={`mt-2 inline-flex items-start gap-1.5 ${message.state === "failed" ? "text-danger" : "text-muted"}`}
        >
          {message.state === "failed" ? <CircleAlert className="mt-0.5 size-4 shrink-0" /> : null}
          {message.state === "sending" ? <Loader2 className="size-4 animate-spin" /> : null}
          {t(STATE[message.state])}
        </p>
      )}
      {message.error ? <p className="mt-1 break-words text-muted">{t(message.error)}</p> : null}
      {error ? (
        <p role="alert" className="mt-1 text-danger">
          {t(error)}
        </p>
      ) : null}
      {waiting || stopped ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => setPicking(true)} className={button}>
            {waiting ? t("Cambiar la hora") : t("Programar de nuevo")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act({ act: "time", sendAt: null }, () => t("El correo está saliendo"))
            }
            className={button}
          >
            {t("Enviar ahora")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void (waiting
                ? act({ act: "cancel" }, (draft) =>
                    draft
                      ? t("Envío cancelado: quedó en Borradores")
                      : t("Envío cancelado: sigue en Programados"),
                  )
                : act({ act: "remove" }, () => t("Correo descartado")))
            }
            className={`${button} text-danger`}
          >
            {waiting ? t("Cancelar envío") : t("Descartar")}
          </button>
        </div>
      ) : null}
      {picking ? (
        <PickTime
          initial={message.sendAt}
          busy={busy}
          error={error}
          onClose={() => setPicking(false)}
          onPick={(sendAt) =>
            void act({ act: "time", sendAt }, () => t("Saldrá el {0}", { 0: sendWords(sendAt) }))
          }
        />
      ) : null}
    </div>
  );
}

/** The card of a message in the calendar. */
export function ScheduledCard({
  message,
  anchor,
  onClose,
  onChange,
}: {
  message: ScheduledView;
  anchor: DOMRect;
  onClose: () => void;
  onChange: () => void;
}) {
  return (
    <Popover anchor={anchor} label={message.subject} onClose={onClose}>
      <div data-ui="calendar-scheduled" className="relative p-4 pr-10">
        <button
          type="button"
          aria-label={t("Cerrar")}
          onClick={onClose}
          className="absolute top-2 right-2 grid size-8 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <X className="size-4" />
        </button>
        <ScheduledMessage
          message={message}
          onChange={() => {
            onClose();
            onChange();
          }}
        />
      </div>
    </Popover>
  );
}

/** «Programados» in the mail window. */
export function ScheduledPanel({
  className,
  onBack,
  onChange,
}: {
  className: string;
  onBack: () => void;
  onChange: (waiting: number) => void;
}) {
  const [messages, setMessages] = useState<ScheduledView[] | null>(null);
  const load = useCallback(async () => {
    const answer = await mailScheduled().catch(() => null);
    if (!answer) return;
    setMessages(answer.messages);
    onChange(answer.messages.length);
  }, [onChange]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);
  return (
    <section data-ui="mail-scheduled" className={`${className} min-h-0 flex-col`}>
      <header className="flex h-14 items-center gap-2 border-b border-line px-3">
        <button
          type="button"
          aria-label={t("Atrás")}
          onClick={onBack}
          className="grid size-9 place-items-center rounded-md hover:bg-elevated @3xl:hidden"
        >
          <ArrowLeft className="size-4" />
        </button>
        <h2 className="text-base font-semibold">{t("Programados")}</h2>
      </header>
      <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {(messages ?? []).map((message) => (
          <li key={message.id} className="flex gap-3 border-b border-line/60 p-4">
            <CalendarClock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-faint" />
            <ScheduledMessage message={message} onChange={() => void load()} />
          </li>
        ))}
        {messages?.length === 0 ? (
          <li className="p-10 text-center text-sm text-faint">
            {t("No hay correos programados.")}
          </li>
        ) : null}
      </ul>
    </section>
  );
}
