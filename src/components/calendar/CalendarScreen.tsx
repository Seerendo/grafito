import {
  AlarmClock,
  Bell,
  Building2,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  FolderKanban,
  PanelLeft,
  Plus,
  Repeat,
  Search,
  Send,
  Stethoscope,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pokeAlerts } from "@/app/calendar/alerts";
import { useClinicAppointments } from "@/app/calendar/clinic-appointments";
import {
  addDays,
  at,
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
import { colorOutside, useCalendarsElsewhere, type OutsideEvent } from "@/app/calendar/elsewhere";
import { ownColor, type Entry } from "@/app/calendar/entry";
import { usePlannedCalls } from "@/app/calendar/planned-calls";
import { asDays, useWorkDates, WORK_KIND, type ShownWork } from "@/app/calendar/work-dates";
import { whenWords } from "@/app/calendar/words";
import { t } from "@/app/i18n";
import type { MenuEvent } from "@/app/touch";
import { toast } from "@/app/toast";
import { useWindowInfo, useWindowRefresh, useWindowView } from "@/app/window-context";
import { PlanForm } from "@/components/calls/PlanForm";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { EventDialog as MailEventDialog } from "@/components/mail/Agenda";
import { EventIcons } from "@/components/mail/meeting";
import { ScheduledCard } from "@/components/mail/Scheduled";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { Modal } from "@/components/ui/Modal";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { CALLS_CALENDAR, type PlannedCall } from "@/domain/call-plans";
import { agendaRange, agendaTargets } from "@/domain/calendar/agenda";
import { parseRule } from "@/domain/calendar/rule";
import {
  calendarDeleteEvent,
  calendarEvents,
  calendarFindMail,
  calendarMailEvents,
  calendarMarkDone,
  calendarSaveEvent,
  calendarSearch,
  calendarState,
  type ShownCalendar,
} from "@/server/calendar.functions";
import type { Appointment } from "@/domain/clinic-agenda";
import type { CalendarEvent, Scope } from "@/server/calendar-events";
import type { ScheduledView } from "@/server/mail/scheduled";
import { AgendaBar, type AgendaDock } from "./AgendaBar";
import { CalendarList } from "./CalendarList";
import { AppointmentCard, ClinicCalendars } from "./ClinicAppointments";
import { appointmentEntry } from "./clinic-entries";
import { DateJump } from "./DateJump";
import { EventCard } from "./EventCard";
import { EventForm, ScopeDialog } from "./EventForm";
import { OutsideCalendars, OutsideCard } from "./OutsideCalendars";
import { CallsCalendar, PlanCard } from "./PlannedCalls";
import { WorkCalendars, WorkCard } from "./WorkCalendars";
import {
  ListView,
  MiniMonth,
  ModeSwitch,
  MonthGrid,
  TimeGrid,
  type Moved,
  type Slot,
  type Spot,
} from "./views";

/**
 * The calendar: the person's own, their organizations', those shared with them and, when they
 * want, those of their mail accounts, the mail waiting to go out and those they have at other
 * instances. Day, week, month and list
 * over the same range of events; what is seen is kept in memory, so going back and forth is
 * immediate, and is read again when the window comes back and every two minutes.
 */

type MailEvent = Extract<
  Awaited<ReturnType<typeof calendarMailEvents>>,
  { ok: true }
>["events"][number];
type Seen = { events: CalendarEvent[]; scheduled: ScheduledView[]; more: boolean };
type Source =
  | { kind: "event"; event: CalendarEvent }
  | { kind: "mail"; event: MailEvent }
  | { kind: "outside"; shown: OutsideEvent }
  | { kind: "work"; shown: ShownWork }
  | { kind: "call"; plan: PlannedCall }
  | { kind: "clinic"; appointment: Appointment }
  | { kind: "scheduled"; message: ScheduledView };

const POLL_MS = 120_000;
const EMPTY: Seen = { events: [], scheduled: [], more: false };

const CHANGED = "grafito:calendar-changed";

export function CalendarScreen({ dock }: { dock?: AgendaDock }) {
  const compact = !!dock;
  const [pending, setPending] = useState(false);
  const [mailCreating, setMailCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [today, setToday] = useState(() => dateKey(new Date()));
  useEffect(() => {
    if (!compact) return;
    const tick = () => setToday(dateKey(new Date()));
    const timer = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [compact]);
  const [place, setPlace] = useWindowView("calendar");
  const { focused } = useWindowInfo();
  const normal: Mode =
    place?.view === "year" ? "year" : (MODES.find((item) => item.id === place?.view)?.id ?? "week");
  const mode: Mode = compact ? "list" : normal;
  const day = compact ? (place?.date ?? today) : place?.date;
  const anchor = useMemo(() => (day ? fromKey(day) : startOfDay(new Date())), [day]);
  const go = useCallback(
    (next: { mode?: Mode; date?: Date }) => {
      if (dock && next.mode === "day") return dock.expand(next.date ?? anchor);
      const date = dateKey(next.date ?? anchor);
      setPlace({
        kind: "calendar",
        view: next.mode ?? mode,
        date: dock && date === today ? undefined : date,
      });
    },
    [dock, setPlace, mode, anchor, today],
  );

  // What fits: on a narrow window the week is three days and the month a small one.
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(compact ? 384 : 1000);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width < 640;
  const [side, setSide] = useState<boolean | null>(null);
  const sideOpen = side ?? (!compact && width >= 900);

  const range = useMemo(
    () => (compact ? agendaRange(anchor) : rangeOf(mode, anchor, { week: narrow ? 3 : 7 })),
    [compact, mode, anchor, narrow],
  );
  const from = range.from.getTime();
  const to = range.to.getTime();
  const key = `${from}-${to}`;

  const outside = useCalendarsElsewhere(from, to);
  const { reload: reloadOutside, events: outsideEvents } = outside;
  const work = useWorkDates(from, to);
  const { reload: reloadWork, dates: workDates } = work;
  const planned = usePlannedCalls(from, to);
  const { reload: reloadPlanned, calls: plannedCalls } = planned;
  const clinic = useClinicAppointments(from, to);
  const { reload: reloadClinic, appointments } = clinic;
  const [planning, setPlanning] = useState<number | null>(null);
  const [calendars, setCalendars] = useState<ShownCalendar[] | null>(null);
  const [problem, setProblem] = useState("");
  const [mailProblems, setMailProblems] = useState<string[]>([]);
  const cache = useRef(new Map<string, Seen>());
  const mailCache = useRef(new Map<string, MailEvent[]>());
  const [seen, setSeen] = useState<Seen>(EMPTY);
  const [mailEvents, setMailEvents] = useState<MailEvent[]>([]);
  const ticket = useRef(0);
  const calendarTicket = useRef(0);
  const [calendarError, setCalendarError] = useState("");
  const looked = useRef(false);

  const loadCalendars = useCallback(async () => {
    const request = ++calendarTicket.current;
    const answer = await calendarState().catch(() => null);
    if (request !== calendarTicket.current) return;
    setCalendarError("");
    if (answer?.ok) {
      setCalendars(answer.calendars);
      // Mail accounts whose calendars nobody looked for yet: once per window.
      if (answer.unread && !looked.current) {
        looked.current = true;
        const found = await calendarFindMail().catch(() => null);
        if (request !== calendarTicket.current) return;
        if (found?.ok && found.calendars.length > answer.calendars.length)
          setCalendars(found.calendars);
      }
    } else {
      setCalendars([]);
      setCalendarError(answer?.error ?? "No se pudo leer el calendario.");
    }
  }, []);
  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const kept = cache.current.get(key);
    setSeen(kept ?? EMPTY);
    setSyncing(true);
    setMailEvents(mailCache.current.get(key) ?? []);
    const data = { from, to };
    // The mail's servers may be slow: they never hold the rest.
    const external = calendarMailEvents({ data })
      .catch(() => null)
      .then((answer) => {
        if (mine !== ticket.current) return;
        if (!answer?.ok) {
          mailCache.current.delete(key);
          setMailEvents([]);
          setMailProblems([answer?.error ?? "No se pudo sincronizar CalDAV."]);
          return;
        }
        if (mailCache.current.size > 40) mailCache.current.clear();
        mailCache.current.set(key, answer.events);
        setMailEvents(answer.events);
        setMailProblems(answer.problems);
      });
    const answer = await calendarEvents({ data }).catch(() => null);
    if (mine !== ticket.current) return;
    if (answer?.ok) {
      setProblem("");
      if (cache.current.size > 40) cache.current.clear();
      cache.current.set(key, answer);
      setSeen(answer);
    } else {
      cache.current.delete(key);
      setSeen(EMPTY);
      setProblem(answer?.error ?? "No se pudo leer el calendario.");
    }
    await external;
    if (mine === ticket.current) setSyncing(false);
  }, [key, from, to]);
  /** After a change: what was kept no longer counts. */
  const refresh = useCallback(async () => {
    cache.current.clear();
    mailCache.current.clear();
    await Promise.all([loadCalendars(), load()]);
  }, [load, loadCalendars]);
  // The panel and the full calendar may both be open. Notify without echoing refreshes.
  const reload = useCallback(() => {
    pokeAlerts();
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: ticket }));
    return refresh();
  }, [refresh]);
  useEffect(() => {
    const other = (event: Event) => {
      if ((event as CustomEvent).detail !== ticket) void refresh();
    };
    window.addEventListener(CHANGED, other);
    return () => window.removeEventListener(CHANGED, other);
  }, [refresh]);

  useEffect(() => {
    void loadCalendars();
  }, [loadCalendars]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") {
        void loadCalendars();
        void load();
      }
    };
    const timer = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [load, loadCalendars]);
  const syncNow = () => {
    void refresh();
    void reloadOutside();
    void reloadWork();
    void reloadPlanned();
    void reloadClinic();
  };
  useWindowRefresh(syncNow);

  const colorOf = useCallback(
    (id: string) => calendars?.find((item) => item.id === id)?.color || ownColor(id),
    [calendars],
  );
  const writable = useMemo(
    () =>
      (calendars ?? []).filter(
        (item) =>
          item.level !== "read" &&
          (item.kind === "own" || item.kind === "org" || item.kind === "shared"),
      ),
    [calendars],
  );
  const targets = agendaTargets(calendars ?? []);
  const hasExternal = calendars?.some((item) => item.kind === "mail");
  useEffect(() => {
    if (!targets.length) setMailCreating(false);
  }, [targets.length]);
  const canEdit = useCallback((id: string) => writable.some((item) => item.id === id), [writable]);

  const { entries, sources } = useMemo(() => {
    const sources = new Map<string, Source>();
    const entries: Entry[] = [];
    const shown = new Set((calendars ?? []).filter((item) => item.shown).map((item) => item.id));
    for (const event of seen.events) {
      if (calendars && !shown.has(event.calendarId)) continue;
      const calendar = calendars?.find((item) => item.id === event.calendarId);
      const id = `${event.id}:${event.occurrence ?? ""}`;
      sources.set(id, { kind: "event", event });
      const reminder = event.kind === "reminder";
      entries.push({
        key: id,
        title: event.title,
        color: colorOf(event.calendarId),
        allDay: event.allDay,
        start: event.start,
        end: event.end,
        startDate: event.startDate,
        endDate: event.endDate,
        // In an organization's calendar, whose it is matters as much as where.
        detail: [
          compact ? calendar?.name : "",
          event.location,
          calendar?.kind === "own" ? "" : event.author,
        ]
          .filter(Boolean)
          .join(" · "),
        look: event.done ? "done" : "plain",
        point: reminder || event.end === event.start,
        movable: canEdit(event.calendarId),
        mark: reminder ? (
          event.done ? (
            <Check aria-label={t("Hecho")} className="size-3.5 shrink-0" />
          ) : (
            <AlarmClock aria-label={t("Recordatorio")} className="size-3.5 shrink-0" />
          )
        ) : null,
        icons: event.rule ? (
          <Repeat aria-label={t("Se repite")} className="size-3 shrink-0 text-muted" />
        ) : null,
      });
    }
    if (!calendars || shown.has("scheduled"))
      for (const message of seen.scheduled) {
        const id = `mail:${message.id}`;
        sources.set(id, { kind: "scheduled", message });
        entries.push({
          key: id,
          title: message.subject,
          color: colorOf("scheduled"),
          allDay: false,
          start: message.sendAt,
          end: message.sendAt,
          startDate: "",
          endDate: "",
          detail: message.recipients,
          look:
            message.state === "failed" ? "declined" : message.state === "sent" ? "done" : "plain",
          point: true,
          mark:
            message.state === "failed" ? (
              <CircleAlert
                aria-label={t("No se envió")}
                className="size-3.5 shrink-0 text-danger"
              />
            ) : (
              <Send
                aria-label={message.state === "sent" ? t("Enviado") : t("Correo programado")}
                className="size-3.5 shrink-0"
              />
            ),
        });
      }
    for (const event of mailEvents) {
      if (!shown.has(event.calendarId)) continue;
      const id = `caldav:${event.id}`;
      const origin = calendars?.find((item) => item.id === event.calendarId);
      sources.set(id, { kind: "mail", event });
      entries.push({
        key: id,
        title: event.title,
        color: colorOf(event.calendarId),
        allDay: event.allDay,
        start: event.start,
        end: event.end,
        startDate: event.startDate,
        endDate: event.endDate,
        detail: compact
          ? [origin?.name, origin?.ownerName, event.location].filter(Boolean).join(" · ")
          : event.location,
        answer: event.mine,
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
      });
    }
    for (const shown of outsideEvents) {
      const { event, calendar, place } = shown;
      const id = `${calendar.key}:${event.id}:${event.occurrence ?? ""}`;
      sources.set(id, { kind: "outside", shown });
      entries.push({
        key: id,
        title: event.title,
        color: colorOutside(calendar),
        allDay: event.allDay,
        start: event.start,
        end: event.end,
        startDate: event.startDate,
        endDate: event.endDate,
        detail: [event.location, place.name].filter(Boolean).join(" · "),
        look: event.done ? "done" : "plain",
        point: event.kind === "reminder" || event.end === event.start,
        mark: <Building2 aria-label={place.name} className="size-3 shrink-0 text-muted" />,
        icons: event.repeats ? (
          <Repeat aria-label={t("Se repite")} className="size-3 shrink-0 text-muted" />
        ) : null,
      });
    }
    for (const shown of workDates) {
      const { date, calendar } = shown;
      sources.set(date.key, { kind: "work", shown });
      entries.push({
        key: date.key,
        title: date.kind === "package" ? date.title : `${t(WORK_KIND[date.kind])}: ${date.title}`,
        color: ownColor(calendar.id),
        ...asDays(date),
        detail: `${date.ref} · ${date.project}`,
        look: date.done ? "done" : "plain",
        mark: <FolderKanban aria-label={t("Proyectos")} className="size-3 shrink-0 text-muted" />,
      });
    }
    for (const plan of plannedCalls) {
      const id = `call:${plan.id}`;
      sources.set(id, { kind: "call", plan });
      entries.push({
        key: id,
        title: plan.name,
        color: ownColor(CALLS_CALENDAR),
        allDay: false,
        start: plan.start,
        end: plan.end,
        startDate: "",
        endDate: "",
        detail: [plan.host.name, plan.project?.name].filter(Boolean).join(" · "),
        look: plan.me === "no" ? "declined" : plan.me === "none" ? "unanswered" : "plain",
        mark: <Video aria-label={t("Videollamada")} className="size-3.5 shrink-0" />,
      });
    }
    for (const appointment of appointments) {
      const id = `clinic:${appointment.id}`;
      sources.set(id, { kind: "clinic", appointment });
      entries.push({
        key: id,
        ...appointmentEntry(appointment),
        // The name of a patient is never crossed out.
        look: appointment.status === "noshow" ? "unanswered" : "plain",
        mark: <Stethoscope aria-label={t("Cita médica")} className="size-3 shrink-0" />,
      });
    }
    return { entries, sources };
  }, [
    seen,
    mailEvents,
    outsideEvents,
    workDates,
    plannedCalls,
    appointments,
    calendars,
    colorOf,
    canEdit,
    compact,
  ]);

  // ── What is open ───────────────────────────────────────────────────────────────
  const [opened, setOpened] = useState<{ source: Source; anchor: DOMRect } | null>(null);
  const close = useCallback(() => setOpened(null), []);
  const [form, setForm] = useState<{
    event?: CalendarEvent;
    slot?: Slot;
    kind?: "event" | "reminder";
    copy?: Omit<OutsideEvent, "calendar">;
  } | null>(null);
  const [asking, setAsking] = useState<{ event: CalendarEvent; to: Moved | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState<DOMRect | null>(null);
  const [jumping, setJumping] = useState<DOMRect | null>(null);
  const stopJumping = useCallback(() => setJumping(null), []);
  const menu = useContextMenu();

  const create = (kind: "event" | "reminder", slot?: Slot) => {
    close();
    setAdding(null);
    if (!writable.length) return;
    const now = new Date();
    // The next whole hour, on the day in view.
    const today = anchor <= now && now < addDays(anchor, 1);
    const inside = now >= range.from && now < range.to;
    const base = today || (inside && mode !== "day") ? now : anchor;
    const start =
      base === now ? at(dateKey(now), `${now.getHours() + 1}:00`) : at(dateKey(base), "09:00");
    setForm({
      kind,
      slot: slot ?? { allDay: false, start, end: start + 3_600_000, day: dateKey(new Date(start)) },
    });
  };
  const createIn = (slot: Slot, kind: "event" | "reminder" = "event") => {
    // A day where no hours are seen: at nine, as an ordinary event.
    if (mode === "day" || mode === "week") return create(kind, slot);
    const start = at(slot.day, "09:00");
    create(kind, { allDay: false, start, end: start + 3_600_000, day: slot.day });
  };

  const inputOf = (event: CalendarEvent, moved: Moved | null) => ({
    calendarId: event.calendarId,
    kind: event.kind,
    title: event.title,
    description: event.description,
    location: event.location,
    allDay: event.allDay,
    start: moved?.start ?? event.start,
    end: moved?.end ?? event.end,
    startDate: moved?.startDate ?? event.startDate,
    endDate: moved?.endDate ?? event.endDate,
    timeZone: event.timeZone,
    rule: event.rule,
    alertMinutes: event.alertMinutes,
    alertMail: event.alertMail,
  });
  const finish = async (answer: { ok: boolean; error?: string } | null) => {
    if (!answer?.ok) toast(t(answer?.error ?? "No se pudo completar."), "danger");
    await reload();
  };
  const move = async (event: CalendarEvent, moved: Moved, scope: Scope) => {
    setAsking(null);
    // It stays where it was left while the server keeps it.
    setSeen((current) => ({
      ...current,
      events: current.events.map((item) =>
        item.id === event.id && item.occurrence === event.occurrence ? { ...item, ...moved } : item,
      ),
    }));
    await finish(
      await calendarSaveEvent({
        data: {
          target: { id: event.id, occurrence: event.occurrence, version: event.version, scope },
          event: inputOf(event, moved),
        },
      }).catch(() => null),
    );
  };
  const remove = async (event: CalendarEvent, scope: Scope) => {
    setAsking(null);
    close();
    await finish(
      await calendarDeleteEvent({
        data: { id: event.id, occurrence: event.occurrence, version: event.version, scope },
      }).catch(() => null),
    );
  };
  const mark = async (event: CalendarEvent, done: boolean) => {
    close();
    await finish(
      await calendarMarkDone({
        data: { id: event.id, occurrence: event.occurrence, version: event.version, done },
      }).catch(() => null),
    );
  };

  // Whoever comes from another instance is told so when they save it.
  const mayPlan = planned.shown !== null;

  /** A right click: what can be done with an event, or a new one at that hour or day. */
  const openMenu = (event: MenuEvent, spot: Spot) => {
    const items: ContextItem[] = [];
    if ("entry" in spot) {
      const source = sources.get(spot.entry.key);
      if (!source) return;
      items.push({ label: t("Abrir"), onClick: () => setOpened({ source, anchor: spot.anchor }) });
      if (source.kind === "event" && canEdit(source.event.calendarId)) {
        const own = source.event;
        items.push({ label: t("Editar"), onClick: () => setForm({ event: own }) });
        if (own.kind === "reminder")
          items.push({
            label: own.done ? t("Marcar como pendiente") : t("Marcar como hecho"),
            onClick: () => void mark(own, !own.done),
          });
        items.push({
          label: t("Borrar"),
          danger: true,
          onClick: () => setAsking({ event: own, to: null }),
        });
      }
    } else {
      const { slot } = spot;
      const label = (words: string) => (slot.allDay ? words : `${words}, ${time(slot.start)}`);
      if (writable.length)
        items.push(
          { label: label(t("Nuevo evento")), onClick: () => createIn(slot) },
          { label: label(t("Nuevo recordatorio")), onClick: () => createIn(slot, "reminder") },
        );
      if (mayPlan)
        items.push({
          label: label(t("Agendar videollamada")),
          onClick: () => setPlanning(slot.allDay ? at(slot.day, "09:00") : slot.start),
        });
      if (mode !== "day")
        items.push({
          label: t("Ver el día"),
          onClick: () => go({ mode: "day", date: fromKey(slot.day) }),
        });
    }
    close();
    menu.open(event, items);
  };

  const views = {
    days: Array.from({ length: range.days }, (_, index) => addDays(range.from, index)),
    entries,
    onOpen: (entry: Entry, box: DOMRect) => {
      const source = sources.get(entry.key);
      if (source) setOpened({ source, anchor: box });
    },
    onCreate: writable.length ? (slot: Slot) => createIn(slot) : undefined,
    onMenu: openMenu,
    onMove: (entry: Entry, to: Moved) => {
      const source = sources.get(entry.key);
      if (source?.kind !== "event") return;
      if (source.event.occurrence) setAsking({ event: source.event, to });
      else void move(source.event, to, "all");
    },
    onDay: (date: Date) => go({ mode: "day", date }),
  };

  // Keys, only with this window in front and nothing being written.
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keys.current = (event) => {
    if (compact) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector('[role="dialog"], [role="menu"]')
      ) {
        if (sideOpen) setSide(false);
        else dock?.close();
      }
      return;
    }
    if (!focused || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented)
      return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-ui="agenda-dock"]')) return;
    if (target.closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]"))
      return;
    if (document.querySelector("[role=dialog], [role=menu]")) return;
    const act: Record<string, () => void> = {
      ArrowLeft: () => go({ date: step(mode, anchor, -1, range.days) }),
      ArrowRight: () => go({ date: step(mode, anchor, 1, range.days) }),
      h: () => go({ date: new Date() }),
      n: () => create("event"),
      r: () => create("reminder"),
      "/": () => setSearching(true),
      ...Object.fromEntries(MODES.map((item, index) => [index + 1, () => go({ mode: item.id })])),
    };
    const run = act[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const busy = useMemo(() => {
    const days = new Set<string>();
    for (const entry of entries)
      days.add(entry.allDay ? entry.startDate : dateKey(new Date(entry.start)));
    return days;
  }, [entries]);
  const openedEvent = opened?.source.kind === "event" ? opened.source.event : null;
  const mailEvent = opened?.source.kind === "mail" ? opened.source.event : null;
  const there = opened?.source.kind === "outside" ? opened.source.shown : null;
  const dated = opened?.source.kind === "work" ? opened.source.shown : null;
  const called = opened?.source.kind === "call" ? opened.source.plan : null;
  const given = opened?.source.kind === "clinic" ? opened.source.appointment : null;
  const iconButton = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-elevated";

  const sidebar = (
    <aside
      data-ui="calendar-side"
      className={`flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line p-3 ${width < 900 ? "bg-surface absolute inset-y-0 left-0 z-30 shadow-2xl" : "bg-bg"}`}
    >
      <button
        type="button"
        disabled={!writable.length}
        aria-haspopup="dialog"
        onClick={(event) => setAdding(event.currentTarget.getBoundingClientRect())}
        className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-accent text-[0.95rem] font-medium text-accent-fg disabled:opacity-50"
      >
        <Plus className="size-4.5" />
        {t("Nuevo")}
      </button>
      <MiniMonth
        date={anchor}
        range={range}
        busy={mode === "month" ? busy : undefined}
        onPick={(date) => {
          go({ date });
          if (width < 900) setSide(false);
        }}
      />
      {calendars ? (
        <CalendarList
          calendars={calendars}
          colorOf={colorOf}
          onChange={setCalendars}
          onReload={() => void reload()}
        />
      ) : null}
      <CallsCalendar {...planned} />
      <WorkCalendars {...work} />
      <ClinicCalendars {...clinic} />
      <OutsideCalendars {...outside} />
    </aside>
  );

  return (
    <WindowScreen>
      {dock ? (
        <AgendaBar
          dock={dock}
          anchor={anchor}
          pending={pending}
          toggle={() => setPending(!pending)}
          syncing={syncing}
          refresh={syncNow}
          reminder={writable.length ? () => create("reminder") : undefined}
          external={targets.length ? () => setMailCreating(true) : undefined}
          showSources={hasExternal && !targets.length ? () => setSide(true) : undefined}
        />
      ) : null}
      <div
        ref={root}
        data-ui={dock ? "agenda-calendar" : "calendar"}
        className="relative flex min-h-0 flex-1 overflow-hidden bg-surface"
      >
        {sideOpen ? sidebar : null}
        {sideOpen && width < 900 ? (
          <button
            type="button"
            aria-label={t("Cerrar")}
            onClick={() => setSide(false)}
            className="absolute inset-0 z-20 bg-inset/70"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 flex-wrap items-center gap-x-0.5 gap-y-1 border-b @xl:gap-x-1.5 border-line px-2 py-2">
            <button
              type="button"
              aria-label={t("Calendarios")}
              aria-pressed={sideOpen}
              onClick={() => setSide(!sideOpen)}
              className={iconButton}
            >
              <PanelLeft className="size-4.5" />
            </button>
            <button
              type="button"
              onClick={() => go({ date: new Date() })}
              className={`${narrow ? "order-2" : ""} h-9 rounded-md border border-line px-2.5 text-sm hover:bg-elevated @xl:px-3`}
            >
              {t("Hoy")}
            </button>
            <button
              type="button"
              aria-label={t("Anterior")}
              onClick={() => go({ date: step(mode, anchor, -1, range.days) })}
              className={`${iconButton} ${narrow ? "order-2" : ""}`}
            >
              <ChevronLeft className="size-4.5" />
            </button>
            <button
              type="button"
              aria-label={t("Siguiente")}
              onClick={() => go({ date: step(mode, anchor, 1, range.days) })}
              className={`${iconButton} ${narrow ? "order-2" : ""}`}
            >
              <ChevronRight className="size-4.5" />
            </button>
            <h2 data-ui="calendar-title" className="flex min-w-0 flex-1 text-lg font-semibold">
              <button
                type="button"
                title={t("Ir a una fecha")}
                aria-haspopup="dialog"
                aria-expanded={jumping !== null}
                onClick={(event) => setJumping(event.currentTarget.getBoundingClientRect())}
                className="flex h-9 min-w-0 items-center gap-1 rounded-md px-1.5 hover:bg-elevated"
              >
                <span className="block min-w-0 truncate first-letter:uppercase">
                  {titleOf(mode, anchor, range)}
                </span>
                <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-faint" />
              </button>
            </h2>
            <button
              type="button"
              aria-label={t("Buscar eventos")}
              title={t("Buscar eventos")}
              onClick={() => setSearching(true)}
              className={iconButton}
            >
              <Search className="size-4.5" />
            </button>
            {sideOpen && width >= 900 ? null : (
              <button
                type="button"
                aria-label={t("Nuevo")}
                disabled={!writable.length}
                onClick={(event) => setAdding(event.currentTarget.getBoundingClientRect())}
                className="grid size-9 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-50"
              >
                <Plus className="size-4.5" />
              </button>
            )}
            {narrow ? <span aria-hidden="true" className="order-1 basis-full" /> : null}
            {compact ? null : (
              <div className={narrow ? "order-2 ml-auto" : ""}>
                <ModeSwitch mode={mode} short={narrow} onChange={(next) => go({ mode: next })} />
              </div>
            )}
          </header>
          {calendarError || problem || mailProblems.length || seen.more ? (
            <div
              role="alert"
              className="shrink-0 border-b border-line px-3 py-1.5 text-xs text-danger"
            >
              {calendarError || problem ? <p>{t(calendarError || problem)}</p> : null}
              {mailProblems.map((item) => (
                <p key={item}>{t(item)}</p>
              ))}
              {seen.more ? (
                <p>{t("Hay demasiados eventos para mostrarlos todos: oculta algún calendario.")}</p>
              ) : null}
            </div>
          ) : null}
          {compact ? (
            <ListView
              key={key}
              {...views}
              compact
              entries={entries.filter((entry) => {
                if (!pending) return true;
                const source = sources.get(entry.key);
                const event =
                  source?.kind === "outside"
                    ? source.shown.event
                    : source?.kind === "event"
                      ? source.event
                      : null;
                return event?.kind === "reminder" && !event.done;
              })}
              empty={
                syncing
                  ? t("Cargando…")
                  : pending
                    ? t("No hay recordatorios pendientes.")
                    : t("No hay eventos.")
              }
            />
          ) : mode === "month" ? (
            <>
              <MonthGrid
                {...views}
                month={anchor.getMonth()}
                compact={narrow}
                selected={dateKey(anchor)}
                onDay={narrow ? (date) => go({ date }) : views.onDay}
              />
              {narrow ? <ListView {...views} days={[anchor]} empty={t("No hay eventos.")} /> : null}
            </>
          ) : mode === "list" || mode === "year" ? (
            <ListView {...views} empty={t("No hay eventos.")} />
          ) : (
            <TimeGrid {...views} />
          )}
        </div>
      </div>

      {adding ? (
        <NewMenu
          anchor={adding}
          onClose={() => setAdding(null)}
          onPick={(kind) => create(kind)}
          onCall={
            mayPlan
              ? () => {
                  setAdding(null);
                  const next = Math.ceil(Date.now() / 1_800_000) * 1_800_000;
                  const today = anchor.getTime() <= next && next < addDays(anchor, 1).getTime();
                  setPlanning(
                    today || anchor.getTime() < next ? next : at(dateKey(anchor), "09:00"),
                  );
                }
              : null
          }
        />
      ) : null}
      {menu.element}
      {jumping ? (
        <DateJump
          mode={mode}
          date={anchor}
          anchor={jumping}
          onClose={stopJumping}
          onPick={(next) => {
            stopJumping();
            go(next);
          }}
        />
      ) : null}
      {openedEvent ? (
        <EventCard
          event={openedEvent}
          calendar={calendars?.find((item) => item.id === openedEvent.calendarId)}
          color={colorOf(openedEvent.calendarId)}
          anchor={opened!.anchor}
          onClose={close}
          onEdit={() => {
            close();
            setForm({ event: openedEvent });
          }}
          onDelete={() => {
            close();
            setAsking({ event: openedEvent, to: null });
          }}
          onDone={(done) => void mark(openedEvent, done)}
        />
      ) : null}
      {opened?.source.kind === "scheduled" ? (
        <ScheduledCard
          message={opened.source.message}
          anchor={opened.anchor}
          onClose={close}
          onChange={() => void reload()}
        />
      ) : null}
      {mailCreating && targets.length ? (
        <MailEventDialog
          day={anchor}
          calendars={targets}
          calendarName=""
          editable
          onClose={() => setMailCreating(false)}
          onSaved={() => {
            setMailCreating(false);
            setPending(false);
            void reload();
          }}
        />
      ) : null}
      {called ? <PlanCard plan={called} anchor={opened!.anchor} onClose={close} /> : null}
      {given ? (
        <AppointmentCard appointment={given} anchor={opened!.anchor} onClose={close} />
      ) : null}
      {planning !== null ? (
        <PlanForm seed={{ start: planning }} onClose={() => setPlanning(null)} />
      ) : null}
      {dated ? <WorkCard shown={dated} anchor={opened!.anchor} onClose={close} /> : null}
      {there ? (
        <OutsideCard
          shown={there}
          anchor={opened!.anchor}
          onClose={close}
          onCopy={
            writable.length
              ? () => {
                  close();
                  setForm({ copy: there });
                }
              : null
          }
        />
      ) : null}
      {mailEvent ? (
        <MailEventDialog
          event={mailEvent}
          calendars={[]}
          calendarName={calendars?.find((item) => item.id === mailEvent.calendarId)?.name ?? ""}
          editable={
            !mailEvent.recurring &&
            mailEvent.organizerMe &&
            calendars?.find((item) => item.id === mailEvent.calendarId)?.level === "edit"
          }
          onClose={close}
          onSaved={() => {
            close();
            void reload();
          }}
        />
      ) : null}
      {form ? (
        <EventForm
          {...form}
          calendars={
            // The first one shown and theirs: where new events go.
            [...writable].sort((a, b) => Number(b.shown) - Number(a.shown))
          }
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            if (!form.event) setPending(false);
            void reload();
          }}
        />
      ) : null}
      {asking ? (
        asking.event.occurrence ? (
          <ScopeDialog
            title={
              asking.to ? t("Cambiar un evento que se repite") : t("Borrar un evento que se repite")
            }
            scopes={scopesOf(asking.event)}
            action={asking.to ? t("Guardar") : t("Borrar")}
            danger={!asking.to}
            onClose={() => setAsking(null)}
            onPick={(scope) =>
              void (asking.to ? move(asking.event, asking.to, scope) : remove(asking.event, scope))
            }
          />
        ) : (
          <DeleteEvent
            event={asking.event}
            onClose={() => setAsking(null)}
            onDelete={() => void remove(asking.event, "all")}
          />
        )
      ) : null}
      {searching ? (
        <SearchEvents
          colorOf={colorOf}
          onClose={() => setSearching(false)}
          onPick={(event) => {
            setSearching(false);
            go({
              mode: mode === "list" || mode === "year" ? "week" : mode,
              date: event.allDay ? fromKey(event.startDate) : new Date(event.start),
            });
          }}
        />
      ) : null}
    </WindowScreen>
  );
}

/** The first day of a series and those that follow it are all of it. */
function scopesOf(event: CalendarEvent): Scope[] {
  return event.rule && parseRule(event.rule)?.count === 1 ? ["all"] : ["one", "following", "all"];
}

function NewMenu({
  anchor,
  onClose,
  onPick,
  onCall,
}: {
  anchor: DOMRect;
  onClose: () => void;
  onPick: (kind: "event" | "reminder") => void;
  /** Null when the calls are not for them. */
  onCall: (() => void) | null;
}) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onClose);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", onClose);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    <div
      role="menu"
      data-ui="menu"
      onPointerDown={(event) => event.stopPropagation()}
      className="fixed z-50 w-48 rounded-lg border border-line bg-surface p-1 text-sm shadow-2xl"
      style={{ top: anchor.bottom + 6, left: Math.max(8, Math.min(anchor.left, innerWidth - 200)) }}
    >
      {(
        [
          ["event", "Evento", Plus],
          ["reminder", "Recordatorio", Bell],
        ] as const
      ).map(([kind, label, Icon]) => (
        <button
          key={kind}
          type="button"
          role="menuitem"
          autoFocus={kind === "event"}
          onClick={() => onPick(kind)}
          className="flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-left hover:bg-elevated"
        >
          <Icon className="size-4 text-faint" />
          {t(label)}
        </button>
      ))}
      {onCall ? (
        <button
          type="button"
          role="menuitem"
          onClick={onCall}
          className="flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-left hover:bg-elevated"
        >
          <Video className="size-4 text-faint" />
          {t("Videollamada")}
        </button>
      ) : null}
    </div>
  );
}

function DeleteEvent({
  event,
  onClose,
  onDelete,
}: {
  event: CalendarEvent;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <Modal title={t("¿Borrar «{0}»?", { 0: event.title })} onClose={onClose}>
      <div data-ui="calendar-delete" className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-10 rounded-md border border-line px-3 text-sm hover:bg-elevated"
        >
          {t("Cancelar")}
        </button>
        <button
          type="button"
          autoFocus
          onClick={onDelete}
          className="h-10 rounded-md bg-danger px-4 text-sm font-medium text-bg"
        >
          {t("Borrar")}
        </button>
      </div>
    </Modal>
  );
}

function SearchEvents({
  colorOf,
  onClose,
  onPick,
}: {
  colorOf: (id: string) => string;
  onClose: () => void;
  onPick: (event: CalendarEvent) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CalendarEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      setFailed(false);
      if (query.trim().length < 2) return setFound(null);
      void calendarSearch({ data: { query } })
        .catch(() => null)
        .then((answer) => {
          if (!alive) return;
          setFailed(!answer?.ok);
          setFound(answer?.ok ? answer.events : null);
        });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);
  return (
    <Modal title={t("Buscar eventos")} onClose={onClose}>
      <div data-ui="calendar-search" className="flex min-h-64 flex-col gap-2 text-sm">
        <div className="relative">
          <input
            autoFocus
            aria-label={t("Buscar eventos")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-10 w-full rounded-md border border-line bg-inset pr-9 pl-3"
          />
          {query ? (
            <button
              type="button"
              aria-label={t("Borrar la búsqueda")}
              onClick={() => setQuery("")}
              className="absolute top-0 right-0 grid size-10 place-items-center text-faint hover:text-fg"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
        <ul className="flex flex-col">
          {(found ?? []).map((event) => (
            <li key={event.id}>
              <button
                type="button"
                data-found={event.title}
                onClick={() => onPick(event)}
                className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-elevated"
              >
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ background: colorOf(event.calendarId) }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{event.title}</span>
                  <span className="block truncate text-xs text-muted">{whenWords(event)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {failed ? (
          <p role="alert" className="p-6 text-center text-danger">
            {t("No se pudo buscar. Comprueba la conexión y vuelve a intentarlo.")}
          </p>
        ) : found?.length === 0 ? (
          <p className="p-6 text-center text-faint">{t("No hay eventos.")}</p>
        ) : null}
      </div>
    </Modal>
  );
}
