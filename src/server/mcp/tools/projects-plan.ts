import { PERMISSION } from "@/domain/permissions";
import { ProjectError } from "@/server/projects/access";
import { readLoad, type Load, type LoadScope } from "@/server/projects/load";
import { missingPackage } from "@/server/projects/packages";
import { changePlan, readPlan, type Place, type PlannedRow } from "@/server/projects/planning";
import { progressOfProject } from "@/server/projects/progress";
import { day as dayShape } from "@/server/projects/shapes";
import { text } from "./args.ts";
import { attempt, UNTRUSTED, type Opened } from "./projects.ts";
import { previewShape, reachable, readableIds } from "./projects-write.ts";
import type { Tool } from "./tool.ts";

/**
 * The plan of the projects and the load of people through MCP, only to read. What a level keeps
 * from assistants is left out, and so are the dependencies that touch it. A simulation is the
 * change itself, made and undone: nothing is written.
 */

/** Packages in an answer. */
const LIMIT = 200;
/** Weeks of load at most. */
const WEEKS = 12;
/** Pages of people looked through for one of them. */
const PAGES = 20;

const NOT_PERFORMANCE =
  "Son cifras del trabajo planificado y de la capacidad de cada persona: no miden el rendimiento de nadie.";

const wrong = (field: string, message: string) =>
  new ProjectError(message, "invalid", [{ field, message }]);

function dayOf(args: Record<string, unknown>, key: string): string | undefined {
  const value = text(args, key).trim();
  if (!value) return undefined;
  if (!dayShape.safeParse(value).success) throw wrong(key, "Un día como 2026-12-31.");
  return value;
}

function wholeOf(args: Record<string, unknown>, key: string, least: number, most: number) {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  const number = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(number) || number < least || number > most)
    throw wrong(key, "No es válido.");
  return number;
}

function rowShape(row: PlannedRow, shown: ReadonlySet<string>) {
  return {
    id: row.id,
    ref: row.ref,
    kind: row.kind,
    mode: row.mode,
    parent_id: row.parentId && shown.has(row.parentId) ? row.parentId : undefined,
    assignee_id: row.assigneeId ?? undefined,
    start_date: row.start ?? undefined,
    end_date: row.finish ?? undefined,
    working_days: row.days ?? undefined,
    /** As the plan would leave it now, when it is not so. */
    would_be: row.next ?? undefined,
    deadline: row.deadline ?? undefined,
    float_days: row.float ?? undefined,
    critical: row.critical || undefined,
    done: row.done || undefined,
    cancelled: row.cancelled || undefined,
    blocked: row.blocked || undefined,
    version: row.version,
    untrusted_content: { title: row.title },
  };
}

/** One person's load, by the rules of readLoad: of somebody else, only for who runs their organization. */
async function loadOfPerson(
  opened: Opened,
  personId: string,
  ask: Omit<Parameters<typeof readLoad>[2], "scope" | "page">,
): Promise<Load> {
  const { sql, actor } = opened.context;
  const gone = () => new ProjectError("No llevas la carga de esa persona.", "missing");
  if (!actor.seesLoad) throw new ProjectError("No tienes permiso para ver la carga.", "forbidden");
  const [user] = await sql<{ name: string }>`select name from "user" where id = ${personId}`;
  if (!user) throw gone();
  const scope: LoadScope = { kind: "people", query: user.name.slice(0, 100) };
  for (let page = 0; page < PAGES; page += 1) {
    const load = await readLoad(sql, actor, { ...ask, scope, page });
    const people = load.people.filter((one) => one.id === personId);
    if (people.length) return { ...load, people, more: false };
    if (!load.more) break;
  }
  throw gone();
}

export const projectPlanTools: Tool[] = [
  {
    permission: PERMISSION.projectsUse,
    extension: "proyectos",
    spec: {
      name: "read_project_schedule",
      description:
        "El plan de un proyecto de Grafito: paquetes con fechas, holgura y si son críticos, hitos, dependencias, fecha de fin, avisos y avance del proyecto. Solo lee.",
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "Id o código del proyecto" } },
        required: ["project"],
      },
    },
    run: (_vault, args, tool) =>
      attempt("No leyó el plan", tool, async (opened) => {
        const { sql, actor } = opened.context;
        const project = await reachable(opened, text(args, "project"), "project");
        const [plan, progress] = await Promise.all([
          readPlan(sql, actor, project.id),
          progressOfProject(sql, actor, project.id),
        ]);
        const readable = await readableIds(
          opened,
          plan.rows.map((row) => row.id),
        );
        const rows = plan.rows.filter((row) => readable.has(row.id));
        const shown = rows.slice(0, LIMIT);
        const ids = new Set(shown.map((row) => row.id));
        const refOf = new Map(shown.map((row) => [row.id, row.ref]));
        return {
          result: {
            warning: shown.length ? UNTRUSTED : undefined,
            id: project.id,
            code: plan.code,
            today: plan.today,
            finish: plan.finish ?? undefined,
            no_calendar: plan.noCalendar || undefined,
            calendar_changed: plan.calendarChanged || undefined,
            problem: plan.problem?.message,
            would_move: rows.filter((row) => row.next).length,
            // It counts all of them: with some left out, it would say how many.
            progress:
              readable.size === plan.rows.length
                ? {
                    method: progress.method,
                    percent: progress.percent,
                    counted: progress.counted,
                    missing: progress.missing,
                  }
                : { method: progress.method, partial: true },
            critical: shown.filter((row) => row.critical).map((row) => row.ref),
            milestones: shown
              .filter((row) => row.kind === "milestone")
              .map((row) => ({ ref: row.ref, date: row.finish ?? undefined })),
            packages: shown.map((row) => rowShape(row, ids)),
            dependencies: plan.links
              .filter((link) => ids.has(link.from) && ids.has(link.to))
              .map((link) => ({
                id: link.id,
                from: refOf.get(link.from),
                to: refOf.get(link.to),
                type: link.type,
                lag: link.lag || undefined,
                lag_unit: link.lag ? link.lagUnit : undefined,
                critical: link.critical || undefined,
              })),
            warnings: plan.warnings
              .filter((one) => !one.id || readable.has(one.id))
              .map((one) => ({ code: one.code, ref: one.ref })),
            more: rows.length > LIMIT || undefined,
          },
          event: { label: "Leyó el plan de un proyecto", ok: true, docId: project.id },
        };
      }),
  },
  {
    permission: PERMISSION.projectsUse,
    extension: "proyectos",
    spec: {
      name: "read_workload",
      description:
        "Carga de trabajo por semanas en Grafito: la de la persona (por defecto), la de alguien de las organizaciones que dirige o la de la gente de un proyecto que dirige. Solo cifras, en minutos.",
      parameters: {
        type: "object",
        properties: {
          person: { type: "string", description: "Id de la persona, o me (por defecto)" },
          project: {
            type: "string",
            description: "Id o código de un proyecto, en lugar de persona",
          },
          from: { type: "string", description: "Desde (AAAA-MM-DD); por defecto, hoy" },
          weeks: { type: "number", description: "Cuántas semanas: 8, como mucho 12" },
        },
        required: [],
      },
    },
    run: (_vault, args, tool) =>
      attempt("No leyó la carga", tool, async (opened) => {
        const { sql, actor } = opened.context;
        const ask = {
          from: dayOf(args, "from") ?? null,
          unit: "week" as const,
          count: wholeOf(args, "weeks", 1, WEEKS) ?? 8,
          moves: [],
        };
        const projectRef = text(args, "project").trim();
        const person = text(args, "person").trim() || "me";
        let load: Load;
        if (projectRef) {
          const { id } = await reachable(opened, projectRef, "project");
          load = await readLoad(sql, actor, {
            ...ask,
            scope: { kind: "project", projectId: id },
            page: 0,
          });
        } else if (person === "me" || person === actor.id)
          load = await readLoad(sql, actor, { ...ask, scope: { kind: "me" }, page: 0 });
        else load = await loadOfPerson(opened, person, ask);
        const unassigned = load.unassigned.reduce(
          (sum, one) => ({ open: sum.open + one.open, minutes: sum.minutes + one.minutes }),
          { open: 0, minutes: 0 },
        );
        return {
          result: {
            note: NOT_PERFORMANCE,
            today: load.today,
            people: load.people.map((one) => ({
              id: one.id,
              name: one.name,
              no_calendar: one.noCalendar || undefined,
              overdue: one.overdue,
              unplaced: one.unplaced,
              undated: one.undated,
              unestimated: one.unestimated,
              weeks: one.cells.map((cell, index) => ({
                from: load.periods[index]!.from,
                to: load.periods[index]!.to,
                capacity_minutes: cell.capacity,
                planned_minutes: cell.here,
                other_minutes: cell.other || undefined,
                logged_minutes: cell.logged,
                away_days: cell.away || undefined,
              })),
            })),
            more: load.more || undefined,
            unassigned: projectRef ? unassigned : undefined,
          },
          event: { label: "Leyó la carga de trabajo", ok: true },
        };
      }),
  },
  {
    permission: PERMISSION.projectsUse,
    extension: "proyectos",
    spec: {
      name: "simulate_schedule_change",
      description:
        "Simula en el plan de un proyecto de Grafito un cambio de fechas o de duración de un paquete y dice qué se movería, la fecha de fin antes y después y qué pasa a ser crítico. No escribe nada.",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "Id o código del proyecto" },
          package: { type: "string", description: "Id o referencia del paquete" },
          start_date: { type: "string", description: "Nuevo inicio (AAAA-MM-DD)" },
          end_date: { type: "string", description: "Nuevo fin (AAAA-MM-DD)" },
          duration_days: { type: "number", description: "Nueva duración en días laborables" },
        },
        required: ["project", "package"],
      },
    },
    run: (_vault, args, tool) =>
      attempt("No simuló el cambio", tool, async (opened) => {
        const { sql, actor } = opened.context;
        const project = await reachable(opened, text(args, "project"), "project");
        const found = await reachable(opened, text(args, "package"));
        if (found.projectId !== project.id) throw missingPackage();
        const place: Place = {};
        const [start, finish] = [dayOf(args, "start_date"), dayOf(args, "end_date")];
        if (start) place.start = start;
        if (finish) place.finish = finish;
        const days = wholeOf(args, "duration_days", 1, 3660);
        if (!start && !finish && days === undefined)
          throw wrong("start_date", "Indica una fecha o una duración.");
        const [row] = await sql<{ version: number }>`
          select version from work_package where id = ${found.id}
        `;
        if (!row) throw missingPackage();
        const done = await changePlan(sql, actor, project.id, {
          items: [
            {
              id: found.id,
              version: Number(row.version),
              patch: days === undefined ? {} : { durationDays: days },
              place: start || finish ? place : undefined,
            },
          ],
          link: [],
          unlink: [],
          from: null,
          free: false,
          replan: false,
          accept: null,
          simulate: true,
        });
        // A simulation always comes back as a preview, written nowhere.
        if (done.state !== "preview") throw new Error("A simulation was written.");
        return {
          result: {
            warning: UNTRUSTED,
            project_id: project.id,
            id: found.id,
            written: false,
            ...(await previewShape(opened, done.preview)),
          },
          event: { label: "Simuló un cambio del plan", ok: true, docId: found.id },
        };
      }),
  },
];
