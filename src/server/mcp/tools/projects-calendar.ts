import { PERMISSION } from "@/domain/permissions";
import type { Interval } from "@/domain/projects/calendar";
import { ProjectError } from "@/server/projects/access";
import {
  readCalendar,
  saveCalendar,
  type CalendarScope,
  type Exception,
} from "@/server/projects/calendars";
import { requireConfigures } from "@/server/projects/catalog";
import { audit, configured, noteReading } from "@/server/projects/door";
import { day as dayShape } from "@/server/projects/shapes";
import { text } from "./args.ts";
import { attempt, UNTRUSTED, type Opened } from "./projects.ts";
import { reachable } from "./projects-write.ts";
import type { Tool } from "./tool.ts";

/**
 * The working days of the installation, of an organization or of a project through MCP, for whoever
 * may change them in Grafito. Those of people are not here: hours and absences are theirs to say.
 * Changing them moves no package.
 */

const wrong = (field: string, message: string) =>
  new ProjectError(message, "invalid", [{ field, message }]);

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
/** As its form takes. */
const MOST_HOLIDAYS = 1000;

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const hoursText = (hours: readonly Interval[]) =>
  hours.map(([from, to]) => `${clock(from)}-${clock(to)}`).join(" ");

/** As it is written to change it: «mon 08:00-17:00; tue …», the days that are worked. */
const weekText = (week: readonly (readonly Interval[])[] | null) =>
  week
    ?.flatMap((hours, at) => (hours.length ? [`${DAYS[at]} ${hoursText(hours)}`] : []))
    .join("; ");

const WEEK = "Escribe la semana como «mon-fri 08:00-12:00 13:00-17:00; sat 09:00-13:00».";
const HOLIDAYS = "Escribe los festivos como «2026-12-25 Navidad; 2027-02-08..2027-02-09 Carnaval».";

function minuteOf(value: string): number {
  const [, hour, minute] = /^(\d{1,2}):(\d{2})$/.exec(value) ?? [];
  const at = Number(hour) * 60 + Number(minute);
  if (hour === undefined || Number(minute) > 59 || at > 1440) throw wrong("week", WEEK);
  return at;
}

/** The whole week: a day that is not named is not worked. */
function weekOf(value: string): Interval[][] {
  const week: Interval[][] = DAYS.map(() => []);
  const said = new Set<number>();
  for (const part of value.split(";").map((one) => one.trim())) {
    if (!part) continue;
    const [days = "", ...hours] = part.toLowerCase().split(/[\s,]+/);
    const [first, last = first, ...more] = days.split("-").map((one) => DAYS.indexOf(one as never));
    if (first === undefined || first < 0 || last! < first || more.length || !hours.length)
      throw wrong("week", WEEK);
    const intervals = hours.map((one): Interval => {
      const [from, to, ...rest] = one.split("-");
      if (!from || !to || rest.length) throw wrong("week", WEEK);
      return [minuteOf(from), minuteOf(to)];
    });
    for (let at = first; at <= last!; at += 1) {
      if (said.has(at)) throw wrong("week", WEEK);
      said.add(at);
      week[at] = intervals;
    }
  }
  return week;
}

function holidaysOf(value: string): Exception[] {
  return value.split(";").flatMap((part) => {
    const one = part.trim();
    if (!one) return [];
    const [, from, to = from, label = ""] =
      /^(\d{4}-\d{2}-\d{2})(?:\.\.(\d{4}-\d{2}-\d{2}))?(?:\s+(.*))?$/s.exec(one) ?? [];
    if (!from || ![from, to].every((day) => dayShape.safeParse(day).success))
      throw wrong("add_holidays", HOLIDAYS);
    if (label.length > 80) throw wrong("add_holidays", "Es demasiado largo.");
    return [{ from, to: to!, hours: null, label }];
  });
}

/** Whose it is, and only for whoever may read it there. */
async function whose(
  opened: Opened,
  args: Record<string, unknown>,
): Promise<{ scope: CalendarScope; ownerId: string | null }> {
  const { sql, actor } = opened.context;
  const project = text(args, "project").trim();
  const organization = text(args, "organization").trim();
  if (project && organization)
    throw wrong("project", "Indica un proyecto o una organización, no los dos.");
  if (project)
    return { scope: "project", ownerId: (await reachable(opened, project, "project")).id };
  requireConfigures(actor);
  if (!organization) return { scope: "instance", ownerId: null };
  const found = await sql<{ id: string }>`
    select id from app_org where id = ${organization}
      or lower(regexp_replace(trim(name), '\\s+', ' ', 'g'))
        = lower(regexp_replace(trim(${organization}), '\\s+', ' ', 'g'))
    order by id <> ${organization} limit 2
  `;
  if (!found[0]) throw new ProjectError("Esa organización no existe.", "missing");
  if (found[1] && found[0].id !== organization)
    throw wrong(
      "organization",
      "Hay varias organizaciones con ese nombre: usa su id, que da list_project_options.",
    );
  return { scope: "org", ownerId: found[0].id };
}

const shown = (exceptions: readonly Exception[]) =>
  exceptions.map((one) => ({
    from: one.from,
    to: one.to,
    hours: one.hours ? hoursText(one.hours) : undefined,
    untrusted_content: one.label ? { name: one.label } : undefined,
  }));

async function calendarOf(opened: Opened, scope: CalendarScope, ownerId: string | null) {
  const { own, above } = await readCalendar(
    opened.context.sql,
    opened.context.actor,
    scope,
    ownerId,
  );
  return {
    warning: UNTRUSTED,
    version: own.version,
    /** Without a week in any of them, the plan cannot work out dates. */
    ready: Boolean(own.week ?? above.week),
    week: weekText(own.week),
    time_zone: own.timeZone ?? undefined,
    holidays: shown(own.exceptions),
    from_above:
      scope === "instance"
        ? undefined
        : {
            week: weekText(above.week),
            time_zone: above.timeZone ?? undefined,
            holidays: shown(above.exceptions),
          },
  };
}

const where = {
  project: { type: "string", description: "Id o código del proyecto, si es el suyo" },
  organization: {
    type: "string",
    description: "Id o nombre de la organización, si es el suyo. Sin nada, el de la instalación",
  },
} as const;

export const projectCalendarTools: Tool[] = [
  {
    permission: PERMISSION.projectsUse,
    extension: "proyectos",
    spec: {
      name: "read_work_calendar",
      description:
        "El calendario laboral de Grafito con el que se calcula el plan: días y horas de trabajo, zona horaria y festivos, de la instalación, de una organización o de un proyecto. ready dice si basta para planificar y poner dependencias.",
      parameters: { type: "object", properties: where, required: [] },
    },
    run: (_vault, args, tool) =>
      attempt("No leyó el calendario laboral", tool, async (opened) => {
        const { scope, ownerId } = await whose(opened, args);
        const result = await calendarOf(opened, scope, ownerId);
        if (scope === "project") await noteReading(opened.context, ownerId!);
        return { result, event: { label: "Leyó el calendario laboral", ok: true } };
      }),
  },
  {
    permission: PERMISSION.projectsUse,
    extension: "proyectos",
    writes: true,
    spec: {
      name: "set_work_calendar",
      description:
        "Cambia el calendario laboral de la instalación, de una organización (quien configura los proyectos) o de un proyecto (quien lo dirige). Lo que no se indica se queda como está. No mueve ningún paquete. Los días, las horas y los festivos los decide la persona: pregúntale, no los supongas.",
      parameters: {
        type: "object",
        properties: {
          ...where,
          version: {
            type: "number",
            description: "version que dio read_work_calendar (0 si no hay ninguno)",
          },
          week: {
            type: "string",
            description:
              "La semana entera: «mon-fri 08:00-12:00 13:00-17:00; sat 09:00-13:00». El día que no se nombra no se trabaja",
          },
          time_zone: { type: "string", description: "Zona horaria, p. ej. America/Guayaquil" },
          add_holidays: {
            type: "string",
            description:
              "Días sin trabajo que se añaden: «2026-12-25 Navidad; 2027-02-08..2027-02-09 Carnaval»",
          },
          remove_holidays: {
            type: "string",
            description: "Festivos que se quitan: su primer día, separados por comas",
          },
        },
        required: ["version"],
      },
    },
    run: (_vault, args, tool) =>
      attempt("No cambió el calendario laboral", tool, async (opened) => {
        const { context } = opened;
        const version = Number(text(args, "version") || NaN);
        if (!Number.isInteger(version) || version < 0)
          throw wrong("version", "Indica la versión que leíste (version de read_work_calendar).");
        const { scope, ownerId } = await whose(opened, args);
        const [week, zone, adds, removes] = [
          "week",
          "time_zone",
          "add_holidays",
          "remove_holidays",
        ].map((key) => text(args, key).trim());
        if (!week && !zone && !adds && !removes)
          throw wrong("week", "Indica qué cambia: la semana, la zona horaria o los festivos.");
        const { own } = await readCalendar(context.sql, context.actor, scope, ownerId);
        const added = holidaysOf(adds!);
        const again = new Set(added.map((one) => `${one.from} ${one.to}`));
        const gone = new Set(removes!.split(/[\s,;]+/).filter(Boolean));
        for (const day of gone)
          if (!own.exceptions.some((one) => one.from === day))
            throw wrong("remove_holidays", "Ningún festivo empieza ese día.");
        // Sent twice, a holiday is still one.
        const exceptions = [
          ...own.exceptions.filter(
            (one) => !gone.has(one.from) && !again.has(`${one.from} ${one.to}`),
          ),
          ...added,
        ];
        if (exceptions.length > MOST_HOLIDAYS)
          throw wrong("add_holidays", "Son demasiados festivos.");
        await saveCalendar(context.sql, context.actor, {
          scope,
          ownerId,
          version,
          week: week ? weekOf(week) : own.week,
          timeZone: zone || own.timeZone,
          exceptions,
        });
        if (scope === "project")
          await audit(context, ownerId!, "Cambia el calendario laboral del proyecto");
        else await configured(context, "Calendario laboral");
        return {
          result: await calendarOf(opened, scope, ownerId),
          event: { label: "Cambió el calendario laboral", ok: true },
        };
      }),
  },
];
