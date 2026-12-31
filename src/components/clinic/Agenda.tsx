import { CalendarPlus, ChevronLeft, ChevronRight, ListFilter } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { readDay, writeDay } from "@/components/modules/day";
import { INPUT } from "@/components/modules/fields";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { BAR, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { useColumns } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Select } from "@/components/ui/Select";
import {
  addDays,
  APPOINTMENT_NAMES,
  APPOINTMENT_STATUSES,
  weekday,
  weekOf,
  type Appointment,
  type AppointmentStatus,
  type Slot,
} from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicAgenda } from "@/server/clinic-appointments.functions";
import { AgendaGrid, type AgendaColumn } from "./AgendaGrid";
import { appointmentColumns } from "./appointment-columns";
import { AppointmentMoves } from "./appointment-parts";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { Empty } from "./parts";
import { appointmentPlace } from "./sections";
import { nameOf, today } from "./text";
import { useCatalog } from "./use-catalog";
import { between, dayAt, longDay, shortDay } from "./when";

const VIEWS = [
  ["day", "Día"],
  ["week", "Semana"],
  ["list", "Lista"],
] as const;
type View = (typeof VIEWS)[number][0];
const STORE = "grafito-clinic-agenda";
const EVERY_MS = 60_000;
/** The longest list that is asked for at once. */
const LONGEST = 366;
const readView = (): View => {
  try {
    const saved = localStorage.getItem(STORE);
    return VIEWS.find(([id]) => id === saved)?.[0] ?? "day";
  } catch {
    return "day";
  }
};
type Making = { appointment?: Appointment; wanted?: Slot };

/** The appointments of a centre: by the hours of a day or a week, or in a list. */
export function Agenda(tab: InTab) {
  const { orgId, active, seen, onOpen, onChanged } = tab;
  const manages = useCan(PERMISSION.clinicManage);
  const [view, setView] = useState(readView);
  const [day, setDay] = useState(today);
  /** Of the list, until when. */
  const [last, setLast] = useState(() => addDays(today(), 6));
  const [professionalId, setProfessional] = useState("");
  const [serviceId, setService] = useState("");
  const [status, setStatus] = useState<AppointmentStatus | "">("");
  /** On a narrow window they are only there when they are asked for. */
  const [filtering, setFiltering] = useState(false);
  const [picked, setPicked] = useState("");
  const [making, setMaking] = useState<Making | null>(null);
  const [found, setFound] = useState<{ appointments: Appointment[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const catalog = useCatalog(orgId, seen);
  const until = last < day ? day : last;
  const span =
    view === "day"
      ? [day, day]
      : view === "week"
        ? [weekOf(day), addDays(weekOf(day), 6)]
        : [day, until > addDays(day, LONGEST) ? addDays(day, LONGEST) : until];
  const oneDay = span[0] === span[1];
  const columns = appointmentColumns(oneDay);
  const chosen = useColumns("clinic-appointments", columns);
  const turn = useRef(0);
  const [first, end] = span as [string, string];
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const answer = await clinicAgenda({
      data: {
        orgId,
        ...between(first, end),
        ...(professionalId ? { professionalId } : {}),
        ...(serviceId ? { serviceId } : {}),
        ...(status ? { status } : {}),
      },
    }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound(answer);
  }, [orgId, first, end, professionalId, serviceId, status]);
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

  const pick = (next: View) => {
    setView(next);
    if (next === "list" && last < day) setLast(addDays(day, 6));
    try {
      localStorage.setItem(STORE, next);
    } catch {
      // It stays for as long as the window.
    }
  };
  const go = (by: number) => {
    setDay(addDays(day, by));
    setLast(addDays(last, by));
  };
  const step =
    view === "day"
      ? 1
      : view === "week"
        ? 7
        : Math.round((Date.parse(end) - Date.parse(first)) / 864e5) + 1;
  const all = found?.appointments ?? [];
  // One that is cancelled leaves its time free: it is in the list, or when it is asked for.
  const shown = view === "list" || status ? all : all.filter((one) => one.status !== "cancelled");
  const one = shown.find((appointment) => appointment.id === picked);
  const people = (catalog.items ?? []).filter((item) => item.kind === "professional");
  const some = people.filter(
    ({ id, active, details }) =>
      (!professionalId || id === professionalId) &&
      (!serviceId || !details.serviceIds?.length || details.serviceIds.includes(serviceId)) &&
      ((active && details.hours?.some((hours) => hours.day === weekday(day))) ||
        id === professionalId ||
        shown.some((appointment) => appointment.professionalId === id)),
  );
  const only = people.find((item) => item.id === professionalId);
  const grid: AgendaColumn[] =
    view === "day"
      ? (some.length ? some : people.filter((item) => item.active)).map((item) => ({
          key: item.id,
          title: item.name,
          day,
          professional: item,
        }))
      : Array.from({ length: 7 }, (_, count) => {
          const each = addDays(first, count);
          return { key: each, title: shortDay(each), day: each, professional: only };
        });
  const open = (id: string) => onOpen(appointmentPlace(id));
  const filter = (
    label: string,
    value: string,
    set: (value: string) => void,
    options: readonly { id: string; name: string }[],
  ) => (
    <Select label={label} value={value} onChange={set} className="w-44 max-w-full text-sm">
      <option value="">{`${label}: ${t("Todos")}`}</option>
      {options.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </Select>
  );
  return (
    <>
      {making ? (
        <Booking
          {...tab}
          {...making}
          onBack={() => setMaking(null)}
          onMade={(id) => {
            setMaking(null);
            setPicked(id);
            onChanged();
          }}
        />
      ) : null}
      <div className={making ? "hidden" : "h-full"}>
        <ListPage
          tools={
            <>
              <div
                role="group"
                aria-label={t("Mostrar")}
                className="flex shrink-0 rounded-md border border-line bg-inset p-1"
              >
                {VIEWS.map(([id, name]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={view === id}
                    onClick={() => pick(id)}
                    className="h-9 rounded px-3 text-sm text-muted hover:text-fg aria-pressed:bg-accent aria-pressed:text-accent-fg"
                  >
                    {t(name)}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t("Anterior")}
                  title={t("Anterior")}
                  onClick={() => go(-step)}
                  className={`${PLAIN} w-11 px-0`}
                >
                  <ChevronLeft className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDay(today());
                    setLast(addDays(today(), 6));
                  }}
                  className={PLAIN}
                >
                  {t("Hoy")}
                </button>
                <button
                  type="button"
                  aria-label={t("Siguiente")}
                  title={t("Siguiente")}
                  onClick={() => go(step)}
                  className={`${PLAIN} w-11 px-0`}
                >
                  <ChevronRight className="size-4" aria-hidden="true" />
                </button>
              </div>
              <DayFilter
                label={view === "list" ? t("Desde") : t("Fecha")}
                value={day}
                onChange={(next) => {
                  setDay(next);
                  if (last < next) setLast(addDays(next, 6));
                }}
              />
              {view === "list" ? (
                <DayFilter label={t("Hasta")} value={until} onChange={setLast} />
              ) : null}
              <button
                type="button"
                aria-expanded={filtering}
                onClick={() => setFiltering(!filtering)}
                className={`${PLAIN} @3xl:hidden`}
              >
                <ListFilter className="size-4" aria-hidden="true" />
                {t("Filtros")}
              </button>
              <div className={`flex-wrap gap-2 ${filtering ? "flex" : "hidden"} @3xl:flex`}>
                {filter(t("Profesional"), professionalId, setProfessional, people)}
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
              </div>
              <div className="ml-auto flex gap-2">
                {view === "list" ? <ColumnsButton columns={columns} chosen={chosen} /> : null}
                <button type="button" onClick={() => setMaking({})} className={PRIMARY}>
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  {t("Nueva cita")}
                </button>
              </div>
            </>
          }
          bar={
            <Bar
              chosen={one && `${nameOf(one.patient)} · ${moment(one.start)}`}
              idle={oneDay ? longDay(first) : `${shortDay(first)} – ${longDay(end)}`}
              onOpen={() => open(picked)}
            >
              {one ? (
                <>
                  <button type="button" onClick={() => onOpen(one.patient.id)} className={BAR}>
                    {t("Ver ficha")}
                  </button>
                  <AppointmentMoves
                    key={one.id}
                    appointment={one}
                    small
                    onChange={() => setMaking({ appointment: one })}
                    onError={setError}
                    onDone={async () => {
                      await load();
                      onChanged();
                    }}
                  />
                </>
              ) : null}
            </Bar>
          }
          foot={
            found?.more ? (
              <p className="shrink-0 border-t border-line px-3 py-2 text-sm text-muted">
                {t("Hay más: elige menos días o filtra.")}
              </p>
            ) : null
          }
        >
          <div className="flex h-full flex-col">
            {error || catalog.error ? (
              <Said>
                <Problem>{error || catalog.error}</Problem>
              </Said>
            ) : null}
            <div className="min-h-0 flex-1">
              {failed && !found ? (
                <NotRead onRetry={() => void load()} />
              ) : !found || !catalog.items ? (
                <Said>
                  <p className="text-sm text-muted">{t("Cargando…")}</p>
                </Said>
              ) : !people.length ? (
                <Empty text={t("Todavía no hay profesionales.")}>
                  {manages ? (
                    <button type="button" onClick={() => onOpen("catalogs")} className={PLAIN}>
                      {t("Catálogos")}
                    </button>
                  ) : null}
                </Empty>
              ) : view !== "list" ? (
                <AgendaGrid
                  columns={grid}
                  appointments={shown}
                  chosen={picked}
                  onChoose={setPicked}
                  onOpen={open}
                  onNew={(wanted) => setMaking(dayAt(wanted.start) < today() ? {} : { wanted })}
                />
              ) : shown.length ? (
                <DataTable
                  name="clinic-appointments"
                  label={t("Citas")}
                  columns={chosen.shown}
                  rows={shown}
                  keyOf={(row) => row.id}
                  chosen={picked}
                  onChoose={setPicked}
                  onOpen={(row) => open(row.id)}
                />
              ) : (
                <Empty text={t("No hay citas en esos días.")} />
              )}
            </div>
          </div>
        </ListPage>
      </div>
    </>
  );
}

/** The date in the tools: written as in the forms, and used once it is one. */
function DayFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (day: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const read = text === null ? value : readDay(text);
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <input
        value={text ?? writeDay(value)}
        inputMode="numeric"
        maxLength={10}
        autoComplete="off"
        placeholder={t("dd/mm/aaaa")}
        aria-invalid={read ? undefined : true}
        onChange={(event) => {
          setText(event.target.value);
          const day = readDay(event.target.value);
          if (day) onChange(day);
        }}
        onBlur={() => setText(null)}
        className={`${INPUT} w-32`}
      />
    </label>
  );
}
