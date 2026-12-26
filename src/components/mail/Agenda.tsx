import { ArrowLeft, ChevronLeft, ChevronRight, MapPin, Plus, RefreshCw, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowView } from "@/app/window-context";
import { intl, t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import {
  mailCalendars,
  mailDeleteEvent,
  mailEvents,
  mailFindCalendars,
  mailRespondEvent,
  mailSaveEvent,
  mailShowCalendar,
} from "@/server/mailbox.functions";
import { Recipients } from "./Compose";
import type { Answer } from "@/app/mail/meeting-style";
import {
  addDays,
  at,
  clock,
  dateKey,
  fromKey,
  MODES,
  rangeOf,
  startOfDay,
  step,
  time,
  titleOf,
  type Mode,
} from "@/app/calendar/dates";
import { PALETTE, type Entry } from "@/app/calendar/entry";
import {
  ListView,
  ModeSwitch,
  MonthGrid,
  TimeGrid,
  type Moved,
  type Slot,
} from "@/components/calendar/views";
import { AnswerBadge, AnswerButtons, EventIcons } from "./meeting";

/**
 * Agenda: the calendars of the person's mail accounts (CalDAV: Zimbra and others), month or
 * week, with the server as the only source. Events are read for the range on screen; creating,
 * changing or deleting one goes straight to the server, which sends invitations when it handles
 * scheduling. Repeating events show every occurrence and are changed on the mail server.
 */

type Account = { id: string; email: string; provider: string; hasSecret: boolean };
type Calendars = Extract<Awaited<ReturnType<typeof mailCalendars>>, { ok: true }>["calendars"];
type Calendar = Calendars[number];
type Events = Extract<Awaited<ReturnType<typeof mailEvents>>, { ok: true }>["events"];
type Event = Events[number];

export function Agenda({
  accounts,
  className,
  onBack,
}: {
  accounts: Account[];
  className: string;
  onBack: () => void;
}) {
  const [calendars, setCalendars] = useState<Calendars | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  // The view and the date shown live in the address (the mail window's place).
  const [place, setPlace] = useWindowView("mail");
  const search = place ?? { kind: "mail" as const };
  const mode: Mode = MODES.some((item) => item.id === search.view)
    ? (search.view as Mode)
    : "month";
  const anchor = useMemo(
    () =>
      search.date && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
        ? fromKey(search.date)
        : startOfDay(new Date()),
    [search.date],
  );
  const go = (next: { mode?: Mode; anchor?: Date }) =>
    setPlace({
      ...search,
      agenda: true,
      view: next.mode ?? mode,
      date: dateKey(next.anchor ?? anchor),
    });
  const setMode = (value: Mode) => go({ mode: value });
  const setAnchor = (value: Date | ((current: Date) => Date)) =>
    go({ anchor: typeof value === "function" ? value(anchor) : value });
  const [events, setEvents] = useState<Events>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Event | null>(null);
  const [creating, setCreating] = useState<Slot | null>(null);
  const [searching, setSearching] = useState(false);

  const range = useMemo(() => rangeOf(mode, anchor, { list: 14 }), [mode, anchor]);

  const accountKey = accounts
    .filter((item) => item.provider === "imap" && item.hasSecret)
    .map((item) => item.id)
    .join(",");
  const request = useRef(0);

  const find = useCallback(async () => {
    setSearching(true);
    const found: string[] = [];
    for (const account of accounts.filter((item) => item.provider === "imap" && item.hasSecret)) {
      const answer = await mailFindCalendars({ data: { accountId: account.id } }).catch(() => null);
      if (!answer?.ok)
        found.push(`${account.email}: ${t(answer?.error ?? "No se pudo completar.")}`);
    }
    setProblems(found);
    const listed = await mailCalendars().catch(() => null);
    if (listed?.ok) setCalendars(listed.calendars);
    setSearching(false);
    // Only when the accounts themselves change, not on every refresh of their state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey]);

  useEffect(() => {
    void mailCalendars()
      .then((answer) => {
        if (!answer.ok) return setCalendars((current) => current ?? []);
        if (answer.calendars.length === 0) void find();
        else setCalendars(answer.calendars);
      })
      .catch(() => setCalendars((current) => current ?? []));
  }, [find]);

  const load = useCallback(async () => {
    if (!calendars?.length) {
      setEvents([]);
      return;
    }
    // Only the latest request counts: an older answer arriving late does not replace it.
    const ticket = ++request.current;
    setLoading(true);
    const from = range.from.getTime();
    const to = range.to.getTime();
    const answer = await mailEvents({ data: { from, to } }).catch(() => null);
    if (ticket !== request.current) return;
    setLoading(false);
    if (answer?.ok) {
      // A calendar that failed this time keeps the events it had on screen in this range.
      setEvents((current) =>
        [
          ...answer.events,
          ...current.filter(
            (event) =>
              answer.failed.includes(event.calendarId) && event.start < to && event.end >= from,
          ),
        ].sort((a, b) => a.start - b.start),
      );
      setProblems(answer.problems);
    } else setProblems([answer?.error ?? "No se pudo leer la agenda."]);
  }, [calendars, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const colorOf = (id: string) => {
    const index = calendars?.findIndex((item) => item.id === id) ?? 0;
    const calendar = calendars?.[index];
    return calendar?.color || PALETTE[Math.max(index, 0) % PALETTE.length]!;
  };
  const toggle = async (calendar: Calendar) => {
    await mailShowCalendar({ data: { id: calendar.id, shown: !calendar.shown } }).catch(() => null);
    setCalendars((current) =>
      (current ?? []).map((item) =>
        item.id === calendar.id ? { ...item, shown: !item.shown } : item,
      ),
    );
  };
  const days = Array.from({ length: range.days }, (_, index) => addDays(range.from, index));
  const writable = (calendars ?? []).filter((item) => item.writable && item.shown);
  const editable = (event: Event) =>
    Boolean(
      calendars?.find((item) => item.id === event.calendarId)?.writable &&
      !event.recurring &&
      event.organizerMe,
    );
  const entries: Entry[] = events.map((event) => ({
    key: event.id,
    title: event.title,
    color: colorOf(event.calendarId),
    allDay: event.allDay,
    start: event.start,
    end: event.end,
    startDate: event.startDate,
    endDate: event.endDate,
    detail: event.location,
    answer: event.mine,
    movable: editable(event),
    look:
      event.mine === "DECLINED"
        ? "declined"
        : event.mine === "TENTATIVE"
          ? "tentative"
          : event.mine === "NEEDS-ACTION"
            ? "unanswered"
            : "plain",
    icons: (
      <EventIcons
        recurring={event.recurring}
        meeting={event.attendees.length > 0}
        mine={event.mine}
      />
    ),
  }));
  const reschedule = async (entry: Entry, to: Moved) => {
    const event = events.find((item) => item.id === entry.key);
    if (!event) return;
    setEvents((current) => current.map((item) => (item === event ? { ...item, ...to } : item)));
    const answer = await mailSaveEvent({
      data: {
        calendarId: event.calendarId,
        href: event.href,
        etag: event.etag,
        title: event.title,
        allDay: event.allDay,
        ...to,
        location: event.location,
        description: event.description,
        attendees: event.attendees.map((item) => item.address),
      },
    }).catch(() => null);
    if (!answer?.ok) toast(answer?.error ?? "No se pudo guardar.", "danger");
    void load();
  };
  const views = {
    days,
    entries,
    onOpen: (entry: Entry) => setOpen(events.find((item) => item.id === entry.key) ?? null),
    onCreate: writable.length
      ? (slot: Slot) => setCreating(mode === "month" ? { ...slot, allDay: false } : slot)
      : undefined,
    onMove: (entry: Entry, to: Moved) => void reschedule(entry, to),
    onDay: (day: Date) => go({ mode: "day", anchor: day }),
  };

  return (
    <section data-ui="mail-agenda" className={`${className} min-h-0 flex-col`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line p-2">
        <button
          type="button"
          aria-label={t("Atrás")}
          onClick={onBack}
          className="grid size-9 place-items-center rounded-md hover:bg-elevated @3xl:hidden"
        >
          <ArrowLeft className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setAnchor(startOfDay(new Date()))}
          className="h-9 rounded-md border border-line px-3 text-sm hover:bg-elevated"
        >
          {t("Hoy")}
        </button>
        <button
          type="button"
          aria-label={t("Anterior")}
          onClick={() => setAnchor(step(mode, anchor, -1, range.days))}
          className="grid size-9 place-items-center rounded-md hover:bg-elevated"
        >
          <ChevronLeft className="size-4" />
        </button>
        <button
          type="button"
          aria-label={t("Siguiente")}
          onClick={() => setAnchor(step(mode, anchor, 1, range.days))}
          className="grid size-9 place-items-center rounded-md hover:bg-elevated"
        >
          <ChevronRight className="size-4" />
        </button>
        <h2
          data-ui="agenda-title"
          className="min-w-0 flex-1 truncate text-base font-semibold first-letter:uppercase"
        >
          {titleOf(mode, anchor, range)}
        </h2>
        <ModeSwitch mode={mode} onChange={setMode} />
        <button
          type="button"
          aria-label={t("Buscar calendarios")}
          title={t("Buscar calendarios")}
          disabled={searching}
          onClick={() => void find()}
          className="grid size-9 place-items-center rounded-md hover:bg-elevated disabled:opacity-50"
        >
          <RefreshCw className={`size-4 ${searching || loading ? "animate-spin" : ""}`} />
        </button>
        <button
          type="button"
          disabled={writable.length === 0}
          onClick={() => {
            const day = dateKey(anchor);
            setCreating({ allDay: false, start: at(day, "09:00"), end: at(day, "10:00"), day });
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          <Plus className="size-4" />
          {t("Nuevo evento")}
        </button>
      </header>
      {calendars?.length ? (
        <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2 text-xs">
          {calendars.map((calendar) => (
            <label
              key={calendar.id}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line px-2.5 hover:bg-elevated ${calendar.shown ? "" : "opacity-60"}`}
            >
              <input
                type="checkbox"
                checked={calendar.shown}
                onChange={() => void toggle(calendar)}
                style={{ accentColor: colorOf(calendar.id) }}
              />
              {calendar.name}
              <span className="text-faint">{calendar.accountEmail}</span>
            </label>
          ))}
        </div>
      ) : null}
      {problems.length ? (
        <div role="alert" className="border-b border-line px-3 py-2 text-xs text-danger">
          {problems.map((item) => (
            <p key={item}>{t(item)}</p>
          ))}
        </div>
      ) : null}
      {calendars === null ? (
        <p className="p-6 text-sm text-faint">{t("Cargando…")}</p>
      ) : mode === "month" ? (
        <MonthGrid {...views} month={anchor.getMonth()} />
      ) : mode === "list" ? (
        <ListView {...views} empty={t("No hay eventos.")} />
      ) : (
        <TimeGrid {...views} />
      )}
      {open ? (
        <EventDialog
          event={open}
          calendars={writable}
          calendarName={calendars?.find((item) => item.id === open.calendarId)?.name ?? ""}
          editable={editable(open)}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            void load();
          }}
        />
      ) : null}
      {creating ? (
        <EventDialog
          slot={
            mode === "month"
              ? { ...creating, start: at(creating.day, "09:00"), end: at(creating.day, "10:00") }
              : creating
          }
          calendars={writable}
          calendarName=""
          editable
          onClose={() => setCreating(null)}
          onSaved={() => {
            setCreating(null);
            void load();
          }}
        />
      ) : null}
    </section>
  );
}

/** An event: read it, or (when the calendar allows) change it, invite people, delete it. */
export function EventDialog({
  event,
  day,
  slot,
  prefill,
  calendars,
  calendarName,
  editable,
  onClose,
  onSaved,
}: {
  event?: Event;
  day?: Date;
  /** The hours chosen on the grid. */
  slot?: Slot;
  /** A meeting started from a message: its subject, people and text. */
  prefill?: { title: string; attendees: string[]; description: string };
  calendars: Pick<Calendar, "id" | "name" | "accountEmail">[];
  calendarName: string;
  editable: boolean;
  onClose: () => void;
  onSaved: (invited: number) => void;
}) {
  const startDay = event
    ? event.allDay
      ? event.startDate
      : dateKey(new Date(event.start))
    : (slot?.day ?? dateKey(day ?? new Date()));
  const endDay = event
    ? event.allDay
      ? dateKey(addDays(fromKey(event.endDate), -1))
      : dateKey(new Date(event.end))
    : startDay;
  const [form, setForm] = useState({
    calendarId: event?.calendarId ?? calendars[0]?.id ?? "",
    title: event?.title ?? prefill?.title ?? "",
    allDay: event?.allDay ?? slot?.allDay ?? false,
    startDay,
    endDay,
    startTime:
      event && !event.allDay
        ? clock(event.start)
        : slot && !slot.allDay
          ? clock(slot.start)
          : "09:00",
    endTime:
      event && !event.allDay ? clock(event.end) : slot && !slot.allDay ? clock(slot.end) : "10:00",
    location: event?.location ?? "",
    description: event?.description ?? prefill?.description ?? "",
    attendees: event
      ? event.attendees
          .map(
            (item) =>
              `${item.name ? `${item.name.replace(/[<>,;"]/g, "")} <${item.address}>` : item.address}, `,
          )
          .join("")
      : (prefill?.attendees ?? []).map((item) => `${item}, `).join(""),
  });
  const [editing, setEditing] = useState(!event);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);

  const save = async () => {
    setBusy(true);
    setError("");
    const answer = await mailSaveEvent({
      data: {
        calendarId: form.calendarId,
        href: event?.href ?? null,
        etag: event?.etag ?? null,
        title: form.title,
        allDay: form.allDay,
        start: at(form.startDay, form.startTime),
        end: at(form.endDay, form.endTime),
        startDate: form.startDay,
        endDate: dateKey(addDays(fromKey(form.endDay), 1)),
        location: form.location,
        description: form.description,
        attendees: form.attendees
          .split(/[,;]/)
          .map((item) => /<([^<>]+)>/.exec(item)?.[1] ?? item)
          .map((item) => item.trim())
          .filter(Boolean),
      },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(answer.invited);
    else setError(answer?.error ?? "No se pudo guardar.");
  };
  const respond = async (value: Answer) => {
    if (!event) return;
    setBusy(true);
    setError("");
    const answer = await mailRespondEvent({
      data: { calendarId: event.calendarId, href: event.href, etag: event.etag, answer: value },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(0);
    else setError(answer?.error ?? "No se pudo responder.");
  };
  const remove = async () => {
    if (!event) return;
    setBusy(true);
    const answer = await mailDeleteEvent({
      data: { calendarId: event.calendarId, href: event.href, etag: event.etag },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onSaved(0);
    else setError(answer?.error ?? "No se pudo borrar.");
  };
  const input = "h-10 w-full rounded-md border border-line bg-inset px-3 text-sm";

  if (event && !editing) {
    const when = event.allDay
      ? event.startDate === dateKey(addDays(fromKey(event.endDate), -1))
        ? fromKey(event.startDate).toLocaleDateString(intl(), { dateStyle: "full" })
        : `${fromKey(event.startDate).toLocaleDateString(intl(), { dateStyle: "long" })} – ${addDays(fromKey(event.endDate), -1).toLocaleDateString(intl(), { dateStyle: "long" })}`
      : `${new Date(event.start).toLocaleString(intl(), { dateStyle: "full", timeStyle: "short" })} – ${time(event.end)}`;
    return (
      <Modal title={event.title || t("(sin título)")} onClose={onClose}>
        <div data-ui="agenda-event" className="flex flex-col gap-2 text-sm">
          <p>{when}</p>
          <p className="flex items-center gap-2 text-xs text-faint">
            {calendarName}
            <EventIcons
              recurring={event.recurring}
              meeting={event.attendees.length > 0}
              mine={event.mine}
            />
          </p>
          {event.mine ? (
            <AnswerButtons
              mine={event.mine}
              busy={busy}
              onAnswer={(value) => void respond(value)}
            />
          ) : null}
          {event.location ? (
            <p className="flex items-center gap-1.5">
              <MapPin className="size-4 text-faint" />
              {event.location}
            </p>
          ) : null}
          {event.attendees.length ? (
            <div className="flex items-start gap-1.5">
              <Users className="mt-0.5 size-4 shrink-0 text-faint" />
              <ul className="flex flex-col gap-0.5">
                {event.organizer ? (
                  <li className="text-xs text-faint">
                    {t("Organiza")}: {event.organizer}
                  </li>
                ) : null}
                {event.attendees.map((item) => (
                  <li key={item.address} className="flex flex-wrap items-center gap-2">
                    {item.name || item.address}
                    <AnswerBadge status={item.status} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {event.description ? (
            <p className="max-h-60 overflow-y-auto whitespace-pre-wrap text-muted">
              {event.description}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-danger">
              {t(error)}
            </p>
          ) : null}
          <div className="mt-2 flex justify-end gap-2">
            {editable ? (
              confirm ? (
                <>
                  <span className="self-center text-xs">{t("¿Borrar el evento?")}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove()}
                    className="h-10 rounded-md bg-danger px-3 text-accent-fg"
                  >
                    {t("Sí")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirm(false)}
                    className="h-10 rounded-md border border-line px-3"
                  >
                    {t("No")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirm(true)}
                    className="h-10 rounded-md border border-line px-3 text-danger hover:bg-elevated"
                  >
                    {t("Borrar")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="h-10 rounded-md bg-accent px-4 font-medium text-accent-fg"
                  >
                    {t("Editar")}
                  </button>
                </>
              )
            ) : null}
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={event ? t("Editar evento") : prefill ? t("Programar reunión") : t("Nuevo evento")}
      onClose={onClose}
    >
      <form
        data-ui="agenda-form"
        className="flex flex-col gap-3 text-sm"
        onSubmit={(submit) => {
          submit.preventDefault();
          void save();
        }}
      >
        {!event ? (
          <label className="flex flex-col gap-1">
            {t("Calendario")}
            <select
              aria-label={t("Calendario")}
              value={form.calendarId}
              onChange={(change) => setForm({ ...form, calendarId: change.target.value })}
              className={input}
            >
              {calendars.map((calendar) => (
                <option key={calendar.id} value={calendar.id}>
                  {calendar.name} · {calendar.accountEmail}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1">
          {t("Título")}
          <input
            required
            aria-label={t("Título")}
            value={form.title}
            onChange={(change) => setForm({ ...form, title: change.target.value })}
            className={input}
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.allDay}
            onChange={(change) => setForm({ ...form, allDay: change.target.checked })}
          />
          {t("Todo el día")}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            {t("Empieza")}
            <input
              type="date"
              aria-label={t("Empieza")}
              value={form.startDay}
              onChange={(change) =>
                setForm({
                  ...form,
                  startDay: change.target.value,
                  endDay: form.endDay < change.target.value ? change.target.value : form.endDay,
                })
              }
              className={input}
            />
          </label>
          {form.allDay ? (
            <span />
          ) : (
            <label className="flex flex-col gap-1">
              {t("Hora de inicio")}
              <input
                type="time"
                aria-label={t("Hora de inicio")}
                value={form.startTime}
                onChange={(change) => setForm({ ...form, startTime: change.target.value })}
                className={input}
              />
            </label>
          )}
          <label className="flex flex-col gap-1">
            {t("Termina")}
            <input
              type="date"
              aria-label={t("Termina")}
              value={form.endDay}
              min={form.startDay}
              onChange={(change) => setForm({ ...form, endDay: change.target.value })}
              className={input}
            />
          </label>
          {form.allDay ? (
            <span />
          ) : (
            <label className="flex flex-col gap-1">
              {t("Hora de fin")}
              <input
                type="time"
                aria-label={t("Hora de fin")}
                value={form.endTime}
                onChange={(change) => setForm({ ...form, endTime: change.target.value })}
                className={input}
              />
            </label>
          )}
        </div>
        <label className="flex flex-col gap-1">
          {t("Lugar")}
          <input
            aria-label={t("Lugar")}
            value={form.location}
            onChange={(change) => setForm({ ...form, location: change.target.value })}
            className={input}
          />
        </label>
        <Recipients
          label="Invitados"
          value={form.attendees}
          onChange={(attendees) => setForm((current) => ({ ...current, attendees }))}
        />
        <label className="flex flex-col gap-1">
          {t("Descripción")}
          <textarea
            aria-label={t("Descripción")}
            rows={4}
            value={form.description}
            onChange={(change) => setForm({ ...form, description: change.target.value })}
            className="w-full rounded-md border border-line bg-inset p-3"
          />
        </label>
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-md border border-line px-3 hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={busy || !form.calendarId}
            className="h-10 rounded-md bg-accent px-4 font-medium text-accent-fg disabled:opacity-50"
          >
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * «Programar reunión» from a message: the event form with the message's subject and people,
 * in a calendar of the person's accounts (looked up first when none is known yet).
 */
export function ScheduleMeeting({
  accounts,
  prefill,
  onClose,
  onDone,
}: {
  accounts: Account[];
  prefill: { title: string; attendees: string[]; description: string };
  onClose: () => void;
  onDone: (invited: number) => void;
}) {
  const [calendars, setCalendars] = useState<Calendars | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let alive = true;
    void (async () => {
      let listed = await mailCalendars().catch(() => null);
      if (listed?.ok && listed.calendars.length === 0) {
        for (const account of accounts.filter(
          (item) => item.provider === "imap" && item.hasSecret,
        )) {
          const found = await mailFindCalendars({ data: { accountId: account.id } }).catch(
            () => null,
          );
          if (!found?.ok && found?.error) setProblem(found.error);
        }
        listed = await mailCalendars().catch(() => null);
      }
      if (alive) setCalendars(listed?.ok ? listed.calendars.filter((item) => item.writable) : []);
    })();
    return () => {
      alive = false;
    };
  }, [accounts]);
  if (calendars === null)
    return (
      <Modal title={t("Programar reunión")} onClose={onClose}>
        <p className="text-sm text-faint">{t("Cargando…")}</p>
      </Modal>
    );
  if (calendars.length === 0)
    return (
      <Modal title={t("Programar reunión")} onClose={onClose}>
        <p role="alert" className="text-sm text-danger">
          {t(problem || "No hay un calendario donde crear la reunión.")}
        </p>
      </Modal>
    );
  return (
    <EventDialog
      day={new Date()}
      prefill={prefill}
      calendars={calendars}
      calendarName=""
      editable
      onClose={onClose}
      onSaved={onDone}
    />
  );
}
