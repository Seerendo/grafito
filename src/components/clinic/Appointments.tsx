import { CalendarPlus, ListFilter } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { DayInput, ROW } from "@/components/modules/fields";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { Pick, type Choice } from "@/components/modules/Pick";
import { BAR, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { useColumns } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import {
  addDays,
  APPOINTMENT_NAMES,
  APPOINTMENT_STATUSES,
  type Appointment,
  type AppointmentOrder,
  type AppointmentStatus,
  type CatalogKind,
} from "@/domain/clinic-agenda";
import { clinicAppointments } from "@/server/clinic-appointments.functions";
import { APPOINTMENT_COLUMNS } from "./appointment-columns";
import { AppointmentMoves } from "./appointment-parts";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { Making } from "./Making";
import { Empty, NoMatch } from "./parts";
import { appointmentPlace } from "./sections";
import { nameOf, today } from "./text";
import { useCatalog } from "./use-catalog";
import { between } from "./when";

const EVERY_MS = 60_000;
const LISTS: readonly CatalogKind[] = ["professional", "service"];
const PERIODS = { all: "Todas", today: "Hoy", week: "Próximos 7 días", chosen: "Elegir fechas" };
type Period = keyof typeof PERIODS;
const NONE = {
  period: "all" as Period,
  first: "" as string | null,
  last: "" as string | null,
  professionalId: "",
  serviceId: "",
  status: "" as AppointmentStatus | "",
};
type Filters = typeof NONE;

/** The days that are asked for; an end that is not written is open. */
function daysOf({ period, first, last }: Filters): { from?: number; to?: number } {
  const now = today();
  if (period === "today") return between(now, now);
  if (period === "week") return between(now, addDays(now, 6));
  if (period === "all") return {};
  return {
    ...(first ? { from: between(first, first).from } : {}),
    ...(last ? { to: between(last, last).to } : {}),
  };
}

/** The appointments of a centre. By days and hours they are in the calendar of Grafito. */
export function Appointments(tab: InTab) {
  const { orgId, active, seen, onOpen, onChanged } = tab;
  const [making, setMaking] = useState(false);
  const [changing, setChanging] = useState<Appointment | null>(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(NONE);
  const [filtering, setFiltering] = useState(false);
  const [order, setOrder] = useState<AppointmentOrder>("-start");
  const [page, setPage] = useState(0);
  const [found, setFound] = useState<{ appointments: Appointment[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const chosen = useColumns("clinic-appointments", APPOINTMENT_COLUMNS);
  const catalog = useCatalog(orgId, seen, LISTS);
  const { professionalId, serviceId, status } = filters;

  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const answer = await clinicAppointments({
      data: {
        orgId,
        query,
        ...daysOf(filters),
        ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
        ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        order,
        page,
      },
    }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound(answer);
  }, [orgId, query, filters, order, page]);
  const asked = useRef(query);
  useEffect(() => {
    // While somebody writes, only the last one is asked for.
    const written = asked.current !== query;
    asked.current = query;
    const wait = setTimeout(() => void load(), written && query ? 300 : 0);
    return () => clearTimeout(wait);
  }, [load, query, seen]);
  // Who came, and who was given one, as others say it: only of what is in sight.
  const watched = active && !making && !changing && !query && page === 0;
  useEffect(() => {
    if (!watched) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [watched, load]);

  const set = (change: Partial<Filters>) => {
    setFilters((now) => ({ ...now, ...change }));
    setPage(0);
  };
  const clear = () => {
    setQuery("");
    set(NONE);
  };
  const one = found?.appointments.find(({ id }) => id === picked);
  const inside = [professionalId, serviceId, status].filter(Boolean).length;
  const choices = (kind: CatalogKind): Choice[] | null =>
    catalog.items &&
    catalog.items
      .filter((item) => item.kind === kind)
      .map(({ id, name, code }) => ({ id, name, hint: code }));
  const make = (look: string) => (
    <button type="button" onClick={() => setMaking(true)} className={look}>
      <CalendarPlus className="size-4" aria-hidden="true" />
      {t("Nueva cita")}
    </button>
  );
  const dates = filters.period === "chosen";
  return (
    <>
      {making ? (
        <Making made={{ what: "appointment" }} tab={tab} onBack={() => setMaking(false)} />
      ) : changing ? (
        <Booking
          {...tab}
          appointment={changing}
          onBack={() => setChanging(null)}
          onMade={() => {
            setChanging(null);
            onChanged();
          }}
        />
      ) : null}
      <div className={making || changing ? "hidden" : "h-full"}>
        <ListPage
          bar={
            <Bar
              chosen={one && `${nameOf(one.patient)} · ${moment(one.start)}`}
              onOpen={() => onOpen(appointmentPlace(picked))}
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
                    onChange={() => setChanging(one)}
                    onDone={async () => {
                      await load();
                      onChanged();
                    }}
                    onError={setError}
                  />
                </>
              ) : null}
            </Bar>
          }
          tools={
            <>
              <SearchField
                value={query}
                onChange={(text) => {
                  setQuery(text);
                  setPage(0);
                }}
                placeholder={t("Buscar paciente")}
                className="h-11 min-w-52 flex-1"
              />
              <Select
                label={t("Fecha")}
                value={filters.period}
                onChange={(next) => {
                  const period = next as Period;
                  set({ period });
                  // What is to come is read from the first one.
                  setOrder(period === "today" || period === "week" ? "start" : "-start");
                }}
                className="min-w-40 text-sm"
              >
                {Object.entries(PERIODS).map(([id, name]) => (
                  <option key={id} value={id}>
                    {t(name)}
                  </option>
                ))}
              </Select>
              <button
                type="button"
                aria-expanded={filtering}
                onClick={() => setFiltering(!filtering)}
                className={PLAIN}
              >
                <ListFilter className="size-4" aria-hidden="true" />
                {inside ? `${t("Filtros")} (${inside})` : t("Filtros")}
              </button>
              <ColumnsButton columns={APPOINTMENT_COLUMNS} chosen={chosen} />
              {make(PRIMARY)}
              {dates ? (
                <div className={`${ROW} basis-full`}>
                  <DayInput
                    label={t("Desde")}
                    value={filters.first}
                    onChange={(first) => set({ first })}
                    error={filters.first === null ? t("Escribe la fecha como día/mes/año.") : ""}
                  />
                  <DayInput
                    label={t("Hasta")}
                    value={filters.last}
                    onChange={(last) => set({ last })}
                    error={filters.last === null ? t("Escribe la fecha como día/mes/año.") : ""}
                  />
                </div>
              ) : null}
              {filtering ? (
                <div className={`${ROW} basis-full`}>
                  <Pick
                    label={t("Profesional")}
                    choices={choices("professional")}
                    value={professionalId}
                    onChange={(id) => set({ professionalId: id })}
                    none={t("Todos")}
                  />
                  <Pick
                    label={t("Servicio")}
                    choices={choices("service")}
                    value={serviceId}
                    onChange={(id) => set({ serviceId: id })}
                    none={t("Todos")}
                  />
                  <Pick
                    label={t("Estado")}
                    choices={APPOINTMENT_STATUSES.map((id) => ({
                      id,
                      name: t(APPOINTMENT_NAMES[id]),
                    }))}
                    value={status}
                    onChange={(id) => set({ status: id as AppointmentStatus | "" })}
                    none={t("Todos")}
                  />
                </div>
              ) : null}
            </>
          }
          foot={
            found && (page > 0 || found.more) ? (
              <div className="shrink-0 border-t border-line px-3 py-1">
                <Pager page={page} more={found.more} onPage={setPage} />
              </div>
            ) : null
          }
        >
          {error || catalog.error ? (
            <div className="px-3 py-2">
              <Problem>{error || catalog.error}</Problem>
            </div>
          ) : null}
          {failed ? (
            <NotRead onRetry={() => void load()} />
          ) : !found ? (
            <Said>
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            </Said>
          ) : found.appointments.length ? (
            <DataTable
              name="clinic-appointments"
              label={t("Citas")}
              columns={chosen.shown}
              rows={found.appointments}
              keyOf={(row) => row.id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={(row) => onOpen(appointmentPlace(row.id))}
              order={order}
              onOrder={(next) => {
                setOrder(next as AppointmentOrder);
                setPage(0);
              }}
            />
          ) : query.trim() || inside || filters.period !== "all" ? (
            <NoMatch text={t("Ninguna cita coincide con la búsqueda.")} onClear={clear}>
              {make(PLAIN)}
            </NoMatch>
          ) : (
            <Empty text={t("Todavía no hay citas.")}>{make(PLAIN)}</Empty>
          )}
        </ListPage>
      </div>
    </>
  );
}
