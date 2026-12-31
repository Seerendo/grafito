import {
  CalendarPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  PanelLeft,
  UserCheck,
  UserX,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  addDays,
  dateKey,
  fromKey,
  rangeOf,
  startOfDay,
  step,
  time,
  titleOf,
  type Mode,
} from "@/app/calendar/dates";
import { ownColor, type Entry } from "@/app/calendar/entry";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import type { MenuEvent } from "@/app/touch";
import { DateJump } from "@/components/calendar/DateJump";
import { Popover, tool } from "@/components/calendar/EventCard";
import {
  ListView,
  MiniMonth,
  ModeSwitch,
  MonthGrid,
  TimeGrid,
  type Moved,
  type Slot as Pressed,
  type Spot,
} from "@/components/calendar/views";
import { Problem } from "@/components/modules/parts";
import { PLAIN } from "@/components/modules/text";
import { NotRead } from "@/components/ui/NotRead";
import { Select } from "@/components/ui/Select";
import { useContextMenu } from "@/components/ui/use-context-menu";
import {
  APPOINTMENT_NAMES,
  APPOINTMENT_STATUSES,
  CLASH_NAMES,
  movesOf,
  type Appointment,
  type AppointmentStatus,
  type Slot,
} from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicAgenda, saveClinicAppointment } from "@/server/clinic-appointments.functions";
import { AppointmentMoves, AppointmentState } from "./appointment-parts";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { Empty } from "./parts";
import { appointmentPlace } from "./sections";
import { nameOf } from "./text";
import { useCatalog } from "./use-catalog";
import { dayAt, longDay, spanOf } from "./when";

const STORE = "grafito-clinic-agenda";
const EVERY_MS = 60_000;
/** From here on, what goes beside the calendar has its own place. */
const ROOMY = 900;
const readMode = (): Mode => {
  try {
    const saved = localStorage.getItem(STORE);
    return saved === "day" || saved === "month" || saved === "list" ? saved : "week";
  } catch {
    return "week";
  }
};
type Making = { appointment?: Appointment; wanted?: Slot };

/** What an appointment is in a calendar. */
const entryOf = (one: Appointment): Entry => {
  const end = one.start + one.minutes * 60_000;
  return {
    key: one.id,
    title: nameOf(one.patient),
    color: ownColor(one.professionalId),
    allDay: false,
    start: one.start,
    end,
    startDate: dateKey(new Date(one.start)),
    endDate: dateKey(new Date(end)),
    detail: [one.service, one.professional, one.room].filter(Boolean).join(" · "),
    look:
      one.status === "cancelled" ? "declined" : one.status === "noshow" ? "unanswered" : "plain",
    icons:
      one.status === "arrived" || one.status === "fulfilled" ? (
        <UserCheck
          role="img"
          aria-label={t(APPOINTMENT_NAMES[one.status])}
          className={`size-3 shrink-0 ${one.status === "arrived" ? "text-accent" : "text-muted"}`}
        />
      ) : one.status === "noshow" ? (
        <UserX
          role="img"
          aria-label={t(APPOINTMENT_NAMES.noshow)}
          className="size-3 shrink-0 text-danger"
        />
      ) : null,
    movable: movesOf(one, Date.now()).includes("change"),
  };
};

/** The appointments of a centre, in the same calendar as the rest of Grafito. */
export function Agenda(tab: InTab) {
  const { orgId, active, seen, onOpen, onChanged } = tab;
  const manages = useCan(PERMISSION.clinicManage);
  const [mode, setMode] = useState(readMode);
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  /** The professionals that are not looked at. */
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [serviceId, setService] = useState("");
  const [status, setStatus] = useState<AppointmentStatus | "">("");
  const [making, setMaking] = useState<Making | null>(null);
  const [opened, setOpened] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const [jumping, setJumping] = useState<DOMRect | null>(null);
  const [found, setFound] = useState<{ appointments: Appointment[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const catalog = useCatalog(orgId, seen);
  const menu = useContextMenu();

  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    // Out of sight it has no width, and it keeps the one it had.
    const measure = () => element.clientWidth && setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width < 640;
  const [side, setSide] = useState<boolean | null>(null);
  const sideOpen = side ?? width >= ROOMY;

  const range = useMemo(
    () => rangeOf(mode, anchor, { week: narrow ? 3 : 7 }),
    [mode, anchor, narrow],
  );
  const from = range.from.getTime();
  const to = range.to.getTime();
  const people = (catalog.items ?? []).filter((item) => item.kind === "professional");
  const inUse = people.filter((item) => item.active);
  const looked = people.filter(({ id }) => !hidden.includes(id));
  // Nobody hidden is everybody, whoever they are.
  const professionals = looked.length === people.length ? "" : looked.map(({ id }) => id).join();
  const nobody = people.length > 0 && !looked.length;
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    if (nobody) return setFound({ appointments: [], more: false });
    const answer = await clinicAgenda({
      data: {
        orgId,
        from,
        to,
        ...(professionals ? { professionals: professionals.split(",") } : {}),
        ...(serviceId ? { serviceId } : {}),
        ...(status ? { status } : {}),
      },
    }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound(answer);
  }, [orgId, from, to, professionals, nobody, serviceId, status]);
  useEffect(() => {
    void load();
  }, [load, seen]);
  const showing = active && !making;
  // Only what is in sight is kept up to date.
  useEffect(() => {
    if (!showing) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [showing, load]);

  const go = (next: { mode?: Mode; date?: Date }) => {
    setOpened(null);
    if (next.date) setAnchor(startOfDay(next.date));
    if (!next.mode) return;
    setMode(next.mode);
    try {
      localStorage.setItem(STORE, next.mode);
    } catch {
      // It stays for as long as the window.
    }
  };
  const again = async () => {
    await load();
    onChanged();
  };
  const all = found?.appointments ?? [];
  // One that is cancelled leaves its time free: it is there when it is asked for.
  const shown = status ? all : all.filter((one) => one.status !== "cancelled");
  const entries = shown.map(entryOf);
  const card = opened && all.find((one) => one.id === opened.id);
  const book = (pressed?: Pressed) => {
    setOpened(null);
    const only = looked.length === 1 ? looked[0]!.id : "";
    const start = pressed && (pressed.allDay ? fromKey(pressed.day).getTime() : pressed.start);
    setMaking(
      start === undefined
        ? {}
        : { wanted: { start, professionalId: pressed!.allDay || start < Date.now() ? "" : only } },
    );
  };
  const move = async (entry: Entry, where: Moved) => {
    const one = all.find(({ id }) => id === entry.key);
    if (!one) return;
    setError("");
    const minutes = Math.round((where.end - where.start) / 60_000);
    // Where it was left, until it is known whether it may be there.
    const place = (start: number, long: number) =>
      setFound(
        (had) =>
          had && {
            ...had,
            appointments: had.appointments.map((other) =>
              other.id === one.id ? { ...other, start, minutes: long } : other,
            ),
          },
      );
    place(where.start, minutes);
    const answer = await saveClinicAppointment({
      data: {
        id: one.id,
        version: one.version,
        orgId: one.orgId,
        patientId: one.patient.id,
        serviceId: one.serviceId,
        professionalId: one.professionalId,
        ...(one.roomId ? { roomId: one.roomId } : {}),
        ...(one.visitId ? { visitId: one.visitId } : {}),
        start: where.start,
        minutes,
        reason: one.reason,
        notes: one.notes,
      },
    }).catch(() => null);
    if (!answer?.ok) setError(t(answer?.error ?? "No se pudo guardar."));
    else if (answer.clash) setError(t(CLASH_NAMES[answer.clash]));
    if (!answer?.ok || answer.clash) place(one.start, one.minutes);
    await again();
  };
  const views = {
    days: Array.from({ length: range.days }, (_, index) => addDays(range.from, index)),
    entries,
    onOpen: (entry: Entry, box: DOMRect) => setOpened({ id: entry.key, anchor: box }),
    onCreate: book,
    onMove: (entry: Entry, where: Moved) => void move(entry, where),
    onDay: (date: Date) => go({ mode: "day", date }),
    onMenu: (event: MenuEvent, spot: Spot) => {
      setOpened(null);
      if ("entry" in spot) {
        const one = all.find(({ id }) => id === spot.entry.key);
        if (!one) return;
        return menu.open(event, [
          { label: t("Abrir"), onClick: () => onOpen(appointmentPlace(one.id)) },
          { label: t("Ver ficha"), onClick: () => onOpen(one.patient.id) },
        ]);
      }
      const { slot } = spot;
      menu.open(event, [
        {
          label: slot.allDay ? t("Nueva cita") : `${t("Nueva cita")}, ${time(slot.start)}`,
          onClick: () => book(slot),
        },
        ...(mode === "day"
          ? []
          : [
              {
                label: t("Ver el día"),
                onClick: () => go({ mode: "day", date: fromKey(slot.day) }),
              },
            ]),
      ]);
    },
  };
  const filter = (
    label: string,
    value: string,
    set: (value: string) => void,
    options: readonly { id: string; name: string }[],
  ) => (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <Select label={label} value={value} onChange={set} className="mt-1 text-sm">
        <option value="">{t("Todos")}</option>
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
    </label>
  );
  const icon = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-elevated";
  const filtered = Boolean(serviceId || status || professionals || nobody);
  const sidebar = (
    <aside
      data-ui="clinic-agenda-side"
      className={`flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line p-3 ${width < ROOMY ? "absolute inset-y-0 left-0 z-30 bg-surface shadow-2xl" : "bg-bg"}`}
    >
      <button
        type="button"
        onClick={() => book()}
        className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-accent text-[0.95rem] font-medium text-accent-fg"
      >
        <CalendarPlus className="size-4.5" aria-hidden="true" />
        {t("Nueva cita")}
      </button>
      <MiniMonth
        date={anchor}
        range={range}
        busy={mode === "month" ? new Set(entries.map((entry) => entry.startDate)) : undefined}
        onPick={(date) => {
          go({ date });
          if (width < ROOMY) setSide(false);
        }}
      />
      {inUse.length ? (
        <section aria-label={t("Profesionales")}>
          <h3 className="px-1.5 text-sm font-medium">{t("Profesionales")}</h3>
          <ul className="mt-1">
            {inUse.map(({ id, name }) => (
              <li key={id}>
                <label className="flex min-h-9 items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-elevated">
                  <input
                    type="checkbox"
                    checked={!hidden.includes(id)}
                    style={{ accentColor: ownColor(id) }}
                    onChange={() =>
                      setHidden((had) =>
                        had.includes(id) ? had.filter((one) => one !== id) : [...had, id],
                      )
                    }
                  />
                  <span className="min-w-0 truncate" title={name}>
                    {name}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {filter(
        t("Servicio"),
        serviceId,
        setService,
        (catalog.items ?? []).filter((item) => item.kind === "service"),
      )}
      {filter(
        t("Estado"),
        status,
        (next) => setStatus(next as AppointmentStatus | ""),
        APPOINTMENT_STATUSES.map((id) => ({ id, name: t(APPOINTMENT_NAMES[id]) })),
      )}
    </aside>
  );
  const body = (): ReactNode => {
    if (failed && !found) return <NotRead onRetry={() => void load()} />;
    if (!found || !catalog.items) return <p className="p-4 text-sm text-muted">{t("Cargando…")}</p>;
    if (!people.length)
      return (
        <Empty text={t("Todavía no hay profesionales.")}>
          {manages ? (
            <button type="button" onClick={() => onOpen("catalogs")} className={PLAIN}>
              {t("Catálogos")}
            </button>
          ) : null}
        </Empty>
      );
    const none = t("No hay citas en esos días.");
    if (mode === "month")
      return (
        <>
          <MonthGrid
            {...views}
            month={anchor.getMonth()}
            compact={narrow}
            selected={dateKey(anchor)}
            onDay={narrow ? (date) => go({ date }) : views.onDay}
          />
          {narrow ? <ListView {...views} days={[anchor]} empty={none} /> : null}
        </>
      );
    return mode === "list" || mode === "year" ? (
      <ListView {...views} compact={narrow} empty={none} />
    ) : (
      <TimeGrid {...views} />
    );
  };
  return (
    <>
      {making ? (
        <Booking
          {...tab}
          {...making}
          onBack={() => setMaking(null)}
          onMade={() => {
            setMaking(null);
            onChanged();
          }}
        />
      ) : null}
      <div className={making ? "hidden" : "h-full"}>
        <div
          ref={root}
          data-ui="clinic-agenda"
          className="relative flex h-full min-h-0 overflow-hidden bg-surface"
        >
          {sideOpen ? sidebar : null}
          {sideOpen && width < ROOMY ? (
            <button
              type="button"
              aria-label={t("Cerrar")}
              onClick={() => setSide(false)}
              className="absolute inset-0 z-20 bg-inset/70"
            />
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="flex shrink-0 flex-wrap items-center gap-x-0.5 gap-y-1 border-b border-line px-2 py-2 @xl:gap-x-1.5">
              <button
                type="button"
                aria-label={t("Filtros")}
                title={t("Filtros")}
                aria-pressed={sideOpen}
                onClick={() => setSide(!sideOpen)}
                className={`${icon} ${filtered && !sideOpen ? "text-accent" : ""}`}
              >
                {filtered && !sideOpen ? (
                  <ListFilter className="size-4.5" aria-hidden="true" />
                ) : (
                  <PanelLeft className="size-4.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => go({ date: new Date() })}
                className={`${narrow ? "order-2" : ""} h-9 rounded-md border border-line px-2.5 text-sm hover:bg-elevated @xl:px-3`}
              >
                {t("Hoy")}
              </button>
              {(
                [
                  [-1, "Anterior", ChevronLeft],
                  [1, "Siguiente", ChevronRight],
                ] as const
              ).map(([by, label, Icon]) => (
                <button
                  key={by}
                  type="button"
                  aria-label={t(label)}
                  title={t(label)}
                  onClick={() => go({ date: step(mode, anchor, by, range.days) })}
                  className={`${icon} ${narrow ? "order-2" : ""}`}
                >
                  <Icon className="size-4.5" aria-hidden="true" />
                </button>
              ))}
              <h2
                data-ui="clinic-agenda-title"
                className="flex min-w-0 flex-1 text-lg font-semibold"
              >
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
              {sideOpen && width >= ROOMY ? null : (
                <button
                  type="button"
                  aria-label={t("Nueva cita")}
                  title={t("Nueva cita")}
                  onClick={() => book()}
                  className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-accent-fg"
                >
                  <CalendarPlus className="size-4.5" aria-hidden="true" />
                </button>
              )}
              {narrow ? <span aria-hidden="true" className="order-1 basis-full" /> : null}
              <div className={narrow ? "order-2 ml-auto" : ""}>
                <ModeSwitch mode={mode} short={narrow} onChange={(next) => go({ mode: next })} />
              </div>
            </header>
            {error || catalog.error || found?.more ? (
              <div className="shrink-0 border-b border-line px-3 py-1.5">
                <Problem>{error || catalog.error}</Problem>
                {found?.more ? (
                  <p className="text-sm text-muted">{t("Hay más: elige menos días o filtra.")}</p>
                ) : null}
              </div>
            ) : null}
            {body()}
          </div>
        </div>
      </div>
      {menu.element}
      {jumping ? (
        <DateJump
          mode={mode}
          date={anchor}
          anchor={jumping}
          onClose={() => setJumping(null)}
          onPick={(next) => {
            setJumping(null);
            go(next);
          }}
        />
      ) : null}
      {opened && card ? (
        <Popover
          anchor={opened.anchor}
          label={nameOf(card.patient)}
          onClose={() => setOpened(null)}
        >
          <div data-ui="clinic-appointment-card" className="space-y-3 p-4">
            <div className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                className="mt-1.5 size-3.5 shrink-0 rounded"
                style={{ background: ownColor(card.professionalId) }}
              />
              <div className="min-w-0 flex-1">
                <h3 className="text-lg leading-snug font-semibold break-words">
                  {nameOf(card.patient)}
                </h3>
                <p className="text-muted first-letter:uppercase">
                  {longDay(dayAt(card.start))} · {spanOf(card)}
                </p>
              </div>
              <button
                type="button"
                aria-label={t("Cerrar")}
                onClick={() => setOpened(null)}
                className={`${tool} -mt-1 -mr-2`}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <AppointmentState status={card.status} />
            <dl className="space-y-1.5">
              {(
                [
                  ["Profesional", card.professional],
                  ["Servicio", card.service],
                  ["Consultorio", card.room],
                  ["Teléfono", card.patient.phone],
                  ["Motivo", card.reason],
                ] as const
              ).map(([name, value]) =>
                value ? (
                  <div key={name} className="flex gap-2">
                    <dt className="w-24 shrink-0 text-muted">{t(name)}</dt>
                    <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]">{value}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onOpen(appointmentPlace(card.id))}
                className={PLAIN}
              >
                {t("Abrir")}
              </button>
              <button type="button" onClick={() => onOpen(card.patient.id)} className={PLAIN}>
                {t("Ver ficha")}
              </button>
              <AppointmentMoves
                key={card.id}
                appointment={card}
                onChange={() => {
                  setOpened(null);
                  setMaking({ appointment: card });
                }}
                onError={setError}
                onDone={again}
              />
            </div>
          </div>
        </Popover>
      ) : null}
    </>
  );
}
