import { ArrowLeft, ArrowRight, CalendarDays, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { intl, t } from "@/app/i18n";
import { FIELD, PLAIN, PRIMARY } from "@/app/projects/look";
import { failed, showMinutes } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { addDays } from "@/domain/calendar/time";
import { loadRead } from "@/server/load.functions";
import type { Load, LoadCell, LoadScope, LoadUnit, PersonLoad } from "@/server/projects/load";
import { workMany } from "@/server/work-views.functions";
import { WorkCalendarEditor } from "../setup/Calendar";
import { Behind, type Move } from "./Behind";

const COUNT: Record<LoadUnit, number> = { day: 14, week: 8, month: 6 };
const UNIT: Record<LoadUnit, string> = { day: "Días", week: "Semanas", month: "Meses" };

const format = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(intl(), { timeZone: "UTC", ...options });
const periodName = (period: { from: string }, unit: LoadUnit) =>
  unit === "month"
    ? format(period.from, { month: "short", year: "numeric" })
    : unit === "day"
      ? format(period.from, { weekday: "short", day: "numeric", month: "short" })
      : t("Sem. del {0}", { 0: format(period.from, { day: "numeric", month: "short" }) });

const sum = (cell: LoadCell) => cell.here + cell.other;
/** Spreading is an assumption: a day only shades, and a week or a month says that there is too much. */
const isOver = (cell: LoadCell, unit: LoadUnit, person: PersonLoad) =>
  unit !== "day" && !person.noCalendar && sum(cell) > cell.capacity;

/** Who is counted, and how somebody comes to be here. */
const WHO: Record<LoadScope["kind"], string> = {
  me: "Sale lo que tienes asignado en los proyectos en los que participas.",
  project:
    "Salen las personas que participan en este proyecto y pueden trabajar en él. Quien lo dirige las añade en Participantes.",
  people:
    "Salen las personas de las organizaciones cuya carga puedes ver y que participan en algún proyecto. Se añaden en Participantes, dentro de cada proyecto; quien administra las cuentas decide en qué organización está cada una.",
};

type Asked = { person: PersonLoad; period: { from: string; to: string } | null };

/**
 * People by days, weeks or months, or by project: what is left to do against the hours there are.
 * Changing who does something can be tried here without writing it.
 */
export function LoadBoard({
  scope: base,
  onOpen,
}: {
  scope: LoadScope;
  onOpen: (ref: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [unit, setUnit] = useState<LoadUnit>("week");
  const [from, setFrom] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [by, setBy] = useState<"time" | "project">("time");
  const [moves, setMoves] = useState<Move[]>([]);
  const [load, setLoad] = useState<Load | null>(null);
  const [error, setError] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);
  const [calendar, setCalendar] = useState<PersonLoad | null>(null);
  const [busy, setBusy] = useState(false);
  const key = base.kind === "project" ? base.projectId : base.kind;
  const scope: LoadScope = base.kind === "people" ? { kind: "people", query } : base;
  /** Only the answer to the last question counts. */
  const turn = useRef(0);
  const read = useCallback(async () => {
    const mine = (turn.current += 1);
    const answer = await loadRead({
      data: {
        scope,
        from,
        unit,
        count: COUNT[unit],
        page,
        moves: moves.map(({ packageId, to }) => ({ packageId, to })),
      },
    }).catch(() => null);
    if (mine !== turn.current) return;
    if (answer?.ok) setLoad(answer.load);
    setError(answer?.ok ? "" : failed(answer).error);
    // `scope` is made anew each time: what it says is in `key` and `query`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, query, from, unit, page, moves]);
  useEffect(() => {
    const wait = setTimeout(() => void read(), query ? 250 : 0);
    return () => clearTimeout(wait);
  }, [read, query]);

  const move = (way: -1 | 1) => {
    if (!load) return;
    const first = load.periods[0]!.from;
    // The day before the first one, or after the last: the server finds the period it is in.
    if (way === 1) return setFrom(addDays(load.periods.at(-1)!.to, 1));
    const days = unit === "month" ? 31 * COUNT[unit] - 6 : (unit === "week" ? 7 : 1) * COUNT[unit];
    setFrom(addDays(first, -days));
  };
  const apply = async () => {
    setBusy(true);
    const left: Move[] = [];
    let trouble = "";
    for (const to of new Set(moves.map((one) => one.to))) {
      const some = moves.filter((one) => one.to === to);
      const answer = await workMany({
        data: {
          items: some.map(({ packageId, version }) => ({ id: packageId, version })),
          patch: { assigneeId: to },
        },
      }).catch(() => null);
      const refused = answer?.ok ? new Set(answer.refused.map((one) => one.id)) : null;
      left.push(...some.filter((one) => !refused || refused.has(one.packageId)));
      trouble ||= answer?.ok ? (answer.refused[0]?.error ?? "") : failed(answer).error;
    }
    setBusy(false);
    setMoves(left);
    if (trouble) toast(t(trouble), "danger");
    else toast(t("Cambios guardados"));
  };

  if (!load)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const people = base.kind === "me" ? [] : load.people;
  return (
    <div data-ui="work-load" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {base.kind === "people" ? (
          <input
            type="search"
            value={query}
            aria-label={t("Buscar a alguien")}
            placeholder={t("Buscar a alguien")}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            className={`${FIELD} max-w-60`}
          />
        ) : null}
        <Select
          label={t("Ver por")}
          value={by === "project" ? "project" : unit}
          onChange={(value) => {
            setBy(value === "project" ? "project" : "time");
            if (value !== "project") setUnit(value as LoadUnit);
            setFrom(null);
          }}
        >
          {(Object.keys(UNIT) as LoadUnit[]).map((one) => (
            <option key={one} value={one}>
              {t(UNIT[one])}
            </option>
          ))}
          {base.kind === "project" ? null : <option value="project">{t("Proyectos")}</option>}
        </Select>
        {by === "time" ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => move(-1)}
              aria-label={t("Antes")}
              className={PLAIN}
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
            </button>
            <button type="button" onClick={() => setFrom(null)} className={PLAIN}>
              {t("Hoy")}
            </button>
            <button
              type="button"
              onClick={() => move(1)}
              aria-label={t("Después")}
              className={PLAIN}
            >
              <ArrowRight aria-hidden="true" className="size-4" />
            </button>
          </span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {moves.length ? (
        <div
          role="status"
          data-ui="load-what-if"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-accent/60 px-3 py-2 text-sm"
        >
          <strong className="font-semibold">{t("Simulación: no se guarda nada")}</strong>
          <span className="min-w-40 flex-1 text-muted">
            {moves.map((one) => `${one.ref} → ${one.toName}`).join(" · ")}
          </span>
          <button type="button" disabled={busy} onClick={() => setMoves([])} className={PLAIN}>
            {t("Descartar")}
          </button>
          <button type="button" disabled={busy} onClick={() => void apply()} className={PRIMARY}>
            {t("Guardar los cambios")}
          </button>
        </div>
      ) : null}
      {load.people.length === 0 ? (
        <div
          data-ui="load-empty"
          className="grid max-w-prose gap-2 rounded-xl border border-dashed border-line p-6 text-sm"
        >
          <p>{query ? t("Nadie se llama así.") : t("Todavía no sale nadie.")}</p>
          <p className="text-muted">{t(WHO[base.kind])}</p>
        </div>
      ) : by === "project" ? (
        <ByProject load={load} onAsk={(person) => setAsked({ person, period: null })} />
      ) : (
        <ByTime load={load} unit={unit} onAsk={setAsked} onCalendar={setCalendar} />
      )}
      {page || load.more ? (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!page}
            onClick={() => setPage(page - 1)}
            className={PLAIN}
          >
            {t("Anteriores")}
          </button>
          <button
            type="button"
            disabled={!load.more}
            onClick={() => setPage(page + 1)}
            className={PLAIN}
          >
            {t("Siguientes")}
          </button>
        </div>
      ) : null}
      {load.unassigned.length ? (
        <section className="grid gap-1 text-sm">
          <h3 className="font-semibold">{t("Sin nadie que lo haga")}</h3>
          <ul className="grid gap-1 text-muted">
            {load.unassigned.map((one) => (
              <li key={one.name ?? ""}>
                {one.name ?? t("Sin asignar")}: {openText(one.open)}, {showMinutes(one.minutes)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="max-w-[90ch] text-xs text-muted">
        {t(
          "Lo que queda por hacer se reparte entre hoy y el fin de cada paquete según las horas de cada día: es una suposición, y por eso el exceso se avisa por semanas o meses, no por días. Solo cuenta para quien lo tiene asignado.",
        )}{" "}
        {base.kind === "project"
          ? t("La segunda cifra es lo que cada persona tiene libre para este proyecto.")
          : null}
      </p>
      {asked ? (
        <Behind
          scope={scope}
          person={asked.person}
          period={asked.period}
          moves={moves}
          people={people}
          onMove={(next) => {
            setMoves([...moves.filter((one) => one.packageId !== next.packageId), next]);
            setAsked(null);
          }}
          onOpen={onOpen}
          onClose={() => setAsked(null)}
        />
      ) : null}
      {calendar ? (
        <Modal
          title={t("Calendario de {0}", { 0: calendar.name })}
          wide
          onClose={() => {
            setCalendar(null);
            void read();
          }}
        >
          <WorkCalendarEditor scope="person" ownerId={calendar.id} readOnly={!load.may.calendars} />
        </Modal>
      ) : null}
    </div>
  );
}

const openText = (count: number) =>
  count === 1 ? t("1 paquete") : t("{0} paquetes", { 0: count });

const TABLE = "w-full border-separate border-spacing-0 text-sm";
const HEAD = "border-b border-line px-2 py-2 text-left text-xs font-normal text-muted";
const NAME =
  "sticky left-0 z-10 w-40 min-w-32 max-w-48 border-b border-line bg-surface px-3 py-2 text-left align-top font-medium @3xl:w-52";

function ByTime({
  load,
  unit,
  onAsk,
  onCalendar,
}: {
  load: Load;
  unit: LoadUnit;
  onAsk: (asked: Asked) => void;
  onCalendar: (person: PersonLoad) => void;
}) {
  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
      <table className={TABLE}>
        <caption className="sr-only">{t("Carga de cada persona")}</caption>
        <thead>
          <tr>
            <th scope="col" className={`${NAME} text-xs font-normal text-muted`}>
              {t("Persona")}
            </th>
            {load.periods.map((period) => (
              <th
                key={period.from}
                scope="col"
                aria-current={
                  period.from <= load.today && load.today <= period.to ? "date" : undefined
                }
                className={`${HEAD} whitespace-nowrap aria-[current]:font-semibold aria-[current]:text-accent`}
              >
                {periodName(period, unit)}
              </th>
            ))}
            <th scope="col" className={HEAD}>
              {t("Aparte")}
            </th>
          </tr>
        </thead>
        <tbody>
          {load.people.map((person) => (
            <tr key={person.id}>
              <th scope="row" className={NAME}>
                <button
                  type="button"
                  onClick={() => onAsk({ person, period: null })}
                  className="text-left [overflow-wrap:anywhere] hover:underline"
                >
                  {person.name}
                </button>
                {person.noCalendar ? (
                  <span className="block text-xs font-normal text-muted">
                    {t("Sin calendario")}
                  </span>
                ) : null}
                {load.may.calendars ? (
                  <button
                    type="button"
                    onClick={() => onCalendar(person)}
                    className="mt-1 flex min-h-8 items-center gap-1 text-xs font-normal text-muted hover:text-fg"
                  >
                    <CalendarDays aria-hidden="true" className="size-3.5" />
                    {t("Calendario")}
                  </button>
                ) : null}
              </th>
              {person.cells.map((cell, index) => {
                const period = load.periods[index]!;
                return (
                  <td key={period.from} className="border-b border-line p-1 align-top">
                    <Cell
                      cell={cell}
                      unit={unit}
                      past={period.to < load.today}
                      person={person}
                      onAsk={() => onAsk({ person, period })}
                    />
                  </td>
                );
              })}
              <td className="border-b border-line px-2 py-2 align-top text-xs text-muted">
                <Apart person={person} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cell({
  cell,
  unit,
  past,
  person,
  onAsk,
}: {
  cell: LoadCell;
  unit: LoadUnit;
  past: boolean;
  person: PersonLoad;
  onAsk: () => void;
}) {
  const away = cell.away
    ? unit === "day"
      ? t("No disponible")
      : cell.away === 1
        ? t("1 día no disponible")
        : t("{0} días no disponible", { 0: cell.away })
    : "";
  if (past)
    return (
      <div className="grid min-w-24 gap-0.5 p-2 text-xs text-muted">
        {cell.logged ? t("{0} apuntadas", { 0: showMinutes(cell.logged) }) : "—"}
        {away ? <span>{away}</span> : null}
      </div>
    );
  const total = sum(cell);
  const over = isOver(cell, unit, person);
  const part = cell.capacity ? Math.min(1, total / cell.capacity) : total ? 1 : 0;
  return (
    <button
      type="button"
      onClick={onAsk}
      data-over={over || undefined}
      className={`grid min-h-11 w-full min-w-24 content-start gap-1 rounded-md border p-2 text-left text-xs hover:bg-elevated ${
        over ? "border-danger" : "border-transparent"
      }`}
    >
      <span className="flex items-center gap-1 tabular-nums">
        {over ? (
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0 text-danger" />
        ) : null}
        <span className={total ? "font-medium" : "text-muted"}>
          {showMinutes(total)}
          {person.noCalendar ? "" : ` / ${showMinutes(cell.capacity)}`}
        </span>
        {over ? <span className="sr-only">{t("Más de lo que cabe")}</span> : null}
      </span>
      <span aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-inset">
        <span
          className={`block h-full ${over ? "bg-danger" : "bg-accent"}`}
          style={{ width: `${Math.round(part * 100)}%` }}
        />
      </span>
      {cell.other ? (
        <span className="text-muted">
          {t("{0} de otro trabajo", { 0: showMinutes(cell.other) })}
        </span>
      ) : null}
      {cell.logged ? (
        <span className="text-muted">{t("{0} apuntadas", { 0: showMinutes(cell.logged) })}</span>
      ) : null}
      {away ? <span className="text-muted">{away}</span> : null}
    </button>
  );
}

/** What is on no day: it is said, never lost. */
function Apart({ person }: { person: PersonLoad }) {
  const lines = [
    person.overdue ? t("Atrasado: {0}", { 0: showMinutes(person.overdue) }) : "",
    person.unplaced ? t("Sin hueco: {0}", { 0: showMinutes(person.unplaced) }) : "",
    person.undated ? t("Sin fechas: {0}", { 0: showMinutes(person.undated) }) : "",
    person.unestimated ? t("Sin estimar: {0}", { 0: openText(person.unestimated) }) : "",
  ].filter(Boolean);
  return lines.length ? (
    <ul className="grid gap-0.5 whitespace-nowrap">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  ) : (
    "—"
  );
}

/** People by project: how many packages are open and what is left of them. */
function ByProject({ load, onAsk }: { load: Load; onAsk: (person: PersonLoad) => void }) {
  const projects = new Map(
    load.people.flatMap((person) => person.projects.map((one) => [one.id, one.name] as const)),
  );
  const columns = [...projects].sort((a, b) => a[1].localeCompare(b[1]));
  if (!columns.length)
    return <p className="text-sm text-muted">{t("Nadie tiene trabajo abierto que veas.")}</p>;
  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
      <table className={TABLE}>
        <caption className="sr-only">{t("Trabajo de cada persona en cada proyecto")}</caption>
        <thead>
          <tr>
            <th scope="col" className={`${NAME} text-xs font-normal text-muted`}>
              {t("Persona")}
            </th>
            {columns.map(([id, name]) => (
              <th key={id} scope="col" className={`${HEAD} max-w-40 truncate`} title={name}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {load.people.map((person) => (
            <tr key={person.id}>
              <th scope="row" className={NAME}>
                <button
                  type="button"
                  onClick={() => onAsk(person)}
                  className="text-left [overflow-wrap:anywhere] hover:underline"
                >
                  {person.name}
                </button>
              </th>
              {columns.map(([id]) => {
                const one = person.projects.find((project) => project.id === id);
                return (
                  <td
                    key={id}
                    className="border-b border-line px-2 py-2 align-top whitespace-nowrap tabular-nums"
                  >
                    {one ? (
                      <>
                        {openText(one.open)}
                        <span className="block text-xs text-muted">{showMinutes(one.minutes)}</span>
                      </>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
