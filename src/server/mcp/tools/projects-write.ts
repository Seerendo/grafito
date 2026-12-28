import { randomUUID } from "node:crypto";
import { stricter, type Level } from "@/domain/classification";
import { PERMISSION } from "@/domain/permissions";
import {
  PURPOSES,
  RELATION_KINDS,
  type Purpose,
  type RelationKind,
} from "@/domain/projects/package";
import { formatRef } from "@/domain/projects/refs";
import { docAllows } from "@/server/classification";
import { levelIn, missing, ProjectError } from "@/server/projects/access";
import { makeWork, stepWork, updateWork } from "@/server/projects/doing";
import { audit, noteReading, type Context } from "@/server/projects/door";
import { tellPeople, tellPlanned, tellWaiting, tellWork } from "@/server/projects/package-news";
import { addComment, addDocument, addRelation } from "@/server/projects/package-parts";
import {
  missingPackage,
  packageId,
  requireSeen,
  type PackagePatch,
} from "@/server/projects/packages";
import {
  changePlan,
  type PlanAsk,
  type Planned,
  type PlanPreview,
  type Place,
} from "@/server/projects/planning";
import {
  createProject,
  orgsForProjects,
  projectId,
  type ProjectKind,
} from "@/server/projects/projects";
import { day as dayShape, packagePatch } from "@/server/projects/shapes";
import { propose } from "@/server/projects/proposals";
import { addTime } from "@/server/projects/time";
import { shareForUser } from "@/server/share";
import type { ToolResult } from "../corpus.ts";
import { text, yesNo } from "./args.ts";
import { attempt, UNTRUSTED, type Opened } from "./projects.ts";
import type { Tool } from "./tool.ts";

/**
 * Projects and work packages through MCP, to write. Every package, project and parent named goes
 * through `reachable` first: of a level that keeps it from assistants, it does not exist for them,
 * and nothing is written. What moves other packages of the plan is only shown: a person accepts it
 * in Grafito. No tool here deletes, changes levels or approves; access is given in projects-members.ts.
 */

export type Reached = { id: string; projectId: string };

/**
 * A package, or a project, that the person reaches and whose level lets an assistant read it;
 * otherwise, the same answer as one that does not exist.
 */
export async function reachable(
  { context, levels }: Opened,
  ref: string,
  kind: "package" | "project" = "package",
): Promise<Reached> {
  const { sql, actor } = context;
  if (kind === "project") {
    const id = await projectId(sql, ref.trim());
    const [row] = await sql<{ level: Level }>`select level from project where id = ${id}`;
    if (!row || !levels.includes(row.level) || !(await levelIn(sql, actor.id, id))) throw missing();
    await noteReading(context, id);
    return { id, projectId: id };
  }
  const id = await packageId(sql, ref.trim());
  const [row] = await sql<{
    project_id: string;
    level: Level | null;
    project_level: Level;
    deleted: boolean;
  }>`
    select w.project_id, w.level, p.level as project_level,
      w.deleted_at is not null as deleted
    from work_package w join project p on p.id = w.project_id where w.id = ${id}
  `;
  if (!row || row.deleted || !(await levelIn(sql, actor.id, row.project_id)))
    throw missingPackage();
  await requireSeen(sql, actor, { id });
  if (!levels.includes(stricter(row.level ?? row.project_level, row.project_level)))
    throw missingPackage();
  await noteReading(context, row.project_id);
  return { id, projectId: row.project_id };
}

/** Of the packages named, those whose level lets an assistant read them. */
export async function readableIds(
  { context, levels }: Opened,
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await context.sql<{ id: string; level: Level | null; project_level: Level }>`
    select w.id, w.level, p.level as project_level
    from work_package w join project p on p.id = w.project_id
    where w.id = any(string_to_array(${[...new Set(ids)].join("\n")}, E'\\n'))
  `;
  return new Set(
    rows
      .filter((row) => levels.includes(stricter(row.level ?? row.project_level, row.project_level)))
      .map((row) => row.id),
  );
}

/** What a change of the plan would move, without what an assistant may not read. */
export async function previewShape(opened: Opened, preview: PlanPreview) {
  const named = [
    ...preview.changes,
    ...preview.becomeCritical,
    ...preview.noLongerCritical,
    ...preview.warnings.flatMap((one) => (one.id ? [{ id: one.id }] : [])),
  ];
  const readable = await readableIds(
    opened,
    named.map((one) => one.id),
  );
  const changes = preview.changes.filter((one) => readable.has(one.id));
  const refs = (list: readonly { id: string; ref: string }[]) =>
    list.filter((one) => readable.has(one.id)).map((one) => one.ref);
  return {
    moves: changes.map((one) => ({
      id: one.id,
      ref: one.ref,
      asked: one.asked || undefined,
      parent: one.parent || undefined,
      before: one.before,
      after: one.after,
      untrusted_content: { title: one.title },
    })),
    more: preview.total > preview.changes.length || undefined,
    hidden: preview.hidden || changes.length < preview.changes.length || undefined,
    finish: preview.finish,
    become_critical: refs(preview.becomeCritical),
    no_longer_critical: refs(preview.noLongerCritical),
    warnings: preview.warnings
      .filter((one) => !one.id || readable.has(one.id))
      .map((one) => ({ code: one.code, ref: one.ref })),
  };
}

// ── Reading what was asked ───────────────────────────────────────────────────

const wrong = (field: string, message: string) =>
  new ProjectError(message, "invalid", [{ field, message }]);

/** Undefined when not said; null for «none». */
function said(args: Record<string, unknown>, key: string): string | null | undefined {
  const value = text(args, key).trim();
  if (!value) return undefined;
  return value.toLowerCase() === "none" ? null : value;
}

function needed(args: Record<string, unknown>, key: string): string {
  const value = text(args, key).trim();
  if (!value) throw wrong(key, "Falta.");
  return value;
}

/** As it was written, refused when longer than the forms of Grafito take. */
function bounded(args: Record<string, unknown>, key: string, most: number): string {
  const value = text(args, key);
  if (value.length > most) throw wrong(key, "Es demasiado largo.");
  return value;
}

function numberOf(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  const number = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(number)) throw wrong(key, "Escribe un número.");
  return number;
}

function wholeOf(args: Record<string, unknown>, key: string, least: number, most: number) {
  const value = numberOf(args, key);
  if (value !== undefined && (!Number.isInteger(value) || value < least || value > most))
    throw wrong(key, "No es válido.");
  return value;
}

function versionOf(args: Record<string, unknown>): number {
  const version = numberOf(args, "version");
  if (version === undefined || !Number.isInteger(version) || version < 1)
    throw wrong("version", "Indica la versión que leíste (version de read_work_package).");
  return version;
}

function dayOf(field: string, value: string): string {
  if (!dayShape.safeParse(value).success) throw wrong(field, "Un día como 2026-12-31.");
  return value;
}

const listOf = (value: string) =>
  value
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);

const DATES = [
  ["start_date", "startDate"],
  ["end_date", "endDate"],
  ["deadline", "deadline"],
] as const;
const CHOSEN = [
  ["team", "teamId"],
  ["priority", "priorityId"],
] as const;

/** The fields of a package as the tools take them; «none» empties one, «me» is the person. */
async function patchOf(opened: Opened, args: Record<string, unknown>): Promise<PackagePatch> {
  const me = opened.context.actor.id;
  const patch: PackagePatch = {};
  if (text(args, "title").trim()) patch.title = text(args, "title");
  for (const key of ["description", "acceptance"] as const) {
    const value = said(args, key);
    if (value !== undefined) patch[key] = value === null ? "" : text(args, key);
  }
  const parent = said(args, "parent");
  if (parent !== undefined) patch.parentId = parent && (await reachable(opened, parent)).id;
  for (const [key, field] of [
    ["assignee", "assigneeId"],
    ["responsible", "responsibleId"],
  ] as const) {
    const value = said(args, key);
    if (value !== undefined) patch[field] = value === "me" ? me : value;
  }
  for (const [key, field] of CHOSEN) {
    const value = said(args, key);
    if (value !== undefined) patch[field] = value;
  }
  for (const [key, field] of DATES) {
    const value = said(args, key);
    if (value !== undefined) patch[field] = value && dayOf(key, value);
  }
  const labels = said(args, "labels");
  if (labels !== undefined) patch.labels = labels ? listOf(labels) : [];
  if (said(args, "estimated_hours") === null) patch.estimatedMinutes = null;
  else {
    const hours = numberOf(args, "estimated_hours");
    if (hours !== undefined) patch.estimatedMinutes = Math.round(hours * 60);
  }
  // The same limits as the forms of Grafito.
  const checked = packagePatch.safeParse(patch);
  if (!checked.success)
    throw new ProjectError(
      "Revisa los campos marcados.",
      "invalid",
      checked.error.issues.map((issue) => ({
        field: String(issue.path[0] ?? ""),
        message: "No es válido.",
      })),
    );
  return patch;
}

// ── Answering ────────────────────────────────────────────────────────────────

/** Where a package is now: what the next change has to start from. */
async function stateOf({ sql }: Context, id: string) {
  const [row] = await sql<{ code: string; number: number; version: number }>`
    select c.code, w.number, w.version from work_package w
    join project_code c on c.project_id = w.project_id and c.current where w.id = ${id}
  `;
  if (!row) throw missingPackage();
  return { id, ref: formatRef(row.code, Number(row.number)), version: Number(row.version) };
}

const PLAN_WAITS =
  "Esto mueve otros paquetes del plan: no se ha escrito nada. Una persona tiene que verlo y aceptarlo en Grafito.";
const WAITS = "Espera una aprobación: la deciden otras personas en Grafito.";

const NO_PLAN = { link: [], unlink: [], from: null, free: false, replan: false, accept: null };

/** A change of the plan; what moves others comes back to be shown, and nothing is written. */
async function throughPlan(
  opened: Opened,
  projectId: string,
  ask: Pick<PlanAsk, "items" | "link">,
): Promise<Extract<Planned, { state: "done" }> | { preview: PlanPreview }> {
  const { context } = opened;
  const done = await changePlan(context.sql, context.actor, projectId, {
    ...NO_PLAN,
    ...ask,
    simulate: false,
  });
  if (done.state === "preview") return { preview: done.preview };
  // As the interface tells it (planning.functions.ts).
  if (done.changed.length) {
    tellWork(projectId, done.changed.length === 1 ? done.changed[0]! : null);
    await tellPlanned(context, projectId, done.moved);
  }
  return done;
}

async function previewAnswer(
  opened: Opened,
  id: string,
  preview: PlanPreview,
): Promise<ToolResult> {
  return {
    result: {
      warning: UNTRUSTED,
      ...(await stateOf(opened.context, id)),
      written: false,
      message: PLAN_WAITS,
      preview: await previewShape(opened, preview),
    },
    event: { label: "Propuso un cambio del plan", ok: true, docId: id },
  };
}

/** Its dates are the plan's: it waits for others, others for it, or the plan places it. */
async function planned({ sql }: Context, id: string) {
  const [row] = await sql<{
    auto: boolean;
    linked: boolean;
    assignee_id: string | null;
    responsible_id: string | null;
  }>`
    select w.schedule_mode = 'auto' as auto, w.assignee_id, w.responsible_id,
      exists (select 1 from work_dependency d where d.from_id = w.id or d.to_id = w.id) as linked
    from work_package w where w.id = ${id}
  `;
  if (!row) throw missingPackage();
  return row;
}

const PLAN_WRITES =
  "Sus fechas las pone el plan: cambia su duración o de qué depende, o ponlo en manual.";

async function updateThroughPlan(
  opened: Opened,
  found: Reached,
  version: number,
  patch: PackagePatch,
  was: { assignee_id: string | null; responsible_id: string | null },
): Promise<ToolResult> {
  const { context } = opened;
  const { startDate, endDate, ...rest } = patch;
  if (startDate === null || endDate === null) throw new ProjectError(PLAN_WRITES);
  const place: Place = {};
  if (startDate) place.start = startDate;
  if (endDate) place.finish = endDate;
  const done = await throughPlan(opened, found.projectId, {
    items: [{ id: found.id, version, patch: rest, place }],
    link: [],
  });
  if ("preview" in done) return previewAnswer(opened, found.id, done.preview);
  // What the interface tells of a change of its people and its dates (doing.ts).
  const given = [
    rest.assigneeId !== was.assignee_id ? rest.assigneeId : undefined,
    rest.responsibleId !== was.responsible_id ? rest.responsibleId : undefined,
  ];
  await tellPeople(context, found.id, "assigned", given);
  const now = await planned(context, found.id);
  await tellPeople(context, found.id, "dates", [now.assignee_id, now.responsible_id]);
  return {
    result: { ...(await stateOf(context, found.id)), written: true },
    event: { label: "Cambió un paquete", ok: true, docId: found.id },
  };
}

// ── The tools ────────────────────────────────────────────────────────────────

const KINDS: readonly ProjectKind[] = ["project", "program", "portfolio"];
const isKind = (value: string): value is ProjectKind =>
  (KINDS as readonly string[]).includes(value);
const isRelation = (value: string): value is RelationKind =>
  (RELATION_KINDS as readonly string[]).includes(value);
const isPurpose = (value: string): value is Purpose =>
  (PURPOSES as readonly string[]).includes(value);

/** The organization of a new project, by its id or its name; not said, that of the one above. */
async function orgFor(
  { context: { sql, actor } }: Opened,
  asked: string | null | undefined,
  parentId: string | null,
): Promise<string> {
  // Without it, that is what is missing, whichever it is.
  if (!actor.creates) throw new ProjectError("Tu rol no permite crear proyectos.", "forbidden");
  const orgs = await orgsForProjects(sql, actor);
  if (asked) {
    const plain = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();
    const byId = orgs.find((org) => org.id === asked);
    const named = byId ? [byId] : orgs.filter((org) => plain(org.name) === plain(asked));
    if (named.length > 1)
      throw wrong(
        "organization",
        "Hay varias organizaciones con ese nombre: usa su id, que da list_project_options.",
      );
    if (!named[0])
      throw wrong(
        "organization",
        "No puedes poner proyectos en esa organización. Mira cuáles puedes usar con list_project_options.",
      );
    return named[0].id;
  }
  if (parentId) {
    const [above] = await sql<{ org_id: string }>`
      select org_id from project where id = ${parentId}
    `;
    if (above && orgs.some((org) => org.id === above.org_id)) return above.org_id;
  }
  if (orgs.length !== 1)
    throw wrong(
      "organization",
      orgs.length
        ? "Elige la organización: puedes usar varias. Mira cuáles con list_project_options."
        : "No tienes ninguna organización donde crear proyectos.",
    );
  return orgs[0]!.id;
}

const ref = { type: "string", description: "Id o referencia del paquete" } as const;
const version = {
  type: "number",
  description: "version que dio read_work_package: si otro cambió lo mismo, se rechaza",
} as const;
const fields = {
  title: { type: "string", description: "Título" },
  description: { type: "string", description: "Descripción" },
  acceptance: { type: "string", description: "Criterios de aceptación" },
  parent: { type: "string", description: "Paquete de encima (id o referencia)" },
  assignee: {
    type: "string",
    description: "Asignado a (id de persona, de list_project_options, o me)",
  },
  responsible: { type: "string", description: "Responsable (id de persona o me)" },
  team: { type: "string", description: "Id del equipo" },
  priority: { type: "string", description: "Id de la prioridad" },
  start_date: { type: "string", description: "Inicio (AAAA-MM-DD)" },
  end_date: { type: "string", description: "Fin (AAAA-MM-DD)" },
  deadline: { type: "string", description: "Fecha límite (AAAA-MM-DD)" },
  labels: { type: "string", description: "Etiquetas separadas por comas" },
  estimated_hours: { type: "number", description: "Horas estimadas" },
} as const;

const tool = (spec: Tool["spec"], run: Tool["run"]): Tool => ({
  permission: PERMISSION.projectsUse,
  extension: "proyectos",
  writes: true,
  spec,
  run,
});

export const projectWriteTools: Tool[] = [
  tool(
    {
      name: "create_project",
      description:
        "Crea un proyecto, programa o portafolio de Grafito; quien lo crea lo dirige. Solo si su rol permite crear proyectos.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nombre" },
          code: {
            type: "string",
            description: "Código: de 2 a 10 mayúsculas o cifras, empieza por letra",
          },
          kind: { type: "string", description: "project (por defecto), program o portfolio" },
          organization: {
            type: "string",
            description:
              "Id o nombre de la organización (list_project_options). Sin ella, la del proyecto de encima, o la única que pueda usar",
          },
          parent: { type: "string", description: "Id o código del proyecto de encima" },
        },
        required: ["name", "code"],
      },
    },
    (_vault, args, context) =>
      attempt("No creó el proyecto", context, async (opened) => {
        const { sql, actor } = opened.context;
        const name = bounded(args, "name", 160);
        const code = needed(args, "code").toUpperCase();
        if (code.length > 10) throw wrong("code", "Es demasiado largo.");
        const kind = text(args, "kind").trim().toLowerCase() || "project";
        if (!isKind(kind)) throw wrong("kind", "Usa project, program o portfolio.");
        const parent = said(args, "parent");
        const parentId = parent ? (await reachable(opened, parent, "project")).id : null;
        const orgId = await orgFor(opened, said(args, "organization"), parentId);
        const id = await createProject(sql, actor, {
          name,
          code,
          kind,
          orgId,
          parentId,
          templateId: null,
          template: false,
        });
        await audit(opened.context, id, `Crea ${code}`);
        const [made] = await sql<{ version: number }>`select version from project where id = ${id}`;
        return {
          result: { id, code, version: Number(made?.version ?? 1) },
          event: { label: "Creó un proyecto", ok: true, docId: id },
        };
      }),
  ),
  tool(
    {
      name: "create_work_package",
      description:
        "Crea un paquete de trabajo (tarea, incidencia, hito…) en un proyecto de Grafito. Con id (un UUID), mandarlo dos veces crea uno solo.",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "Id o código del proyecto" },
          type: {
            type: "string",
            description:
              "Id del tipo: task por defecto; milestone, un hito; los demás, en list_project_options",
          },
          ...fields,
          id: { type: "string", description: "UUID nuevo, para que repetirlo no cree otro" },
        },
        required: ["project", "title"],
      },
    },
    (_vault, args, context) =>
      attempt("No creó el paquete", context, async (opened) => {
        const project = await reachable(opened, text(args, "project"), "project");
        const patch = await patchOf(opened, args);
        if (!patch.title) throw wrong("title", "Falta.");
        const made = await makeWork(opened.context, {
          ...patch,
          title: patch.title,
          projectId: project.id,
          typeId: text(args, "type").trim() || "task",
          id: said(args, "id") ?? undefined,
        });
        return {
          result: { ...(await stateOf(opened.context, made.id)), again: made.again || undefined },
          event: { label: "Creó un paquete", ok: true, docId: made.id },
        };
      }),
  ),
  tool(
    {
      name: "update_work_package",
      description:
        "Cambia campos de un paquete de trabajo de Grafito; «none» vacía uno. Si sus fechas las pone el plan y el cambio mueve otros paquetes, no escribe nada: devuelve lo que se movería para que una persona lo acepte en Grafito.",
      parameters: {
        type: "object",
        properties: { ref, version, ...fields },
        required: ["ref", "version"],
      },
    },
    (_vault, args, context) =>
      attempt("No cambió el paquete", context, async (opened) => {
        const found = await reachable(opened, text(args, "ref"));
        const version = versionOf(args);
        const patch = await patchOf(opened, args);
        const was = await planned(opened.context, found.id);
        const dated = patch.startDate !== undefined || patch.endDate !== undefined;
        if (dated && (was.auto || was.linked))
          return updateThroughPlan(opened, found, version, patch, was);
        const done = await updateWork(opened.context, found.id, version, patch);
        return {
          result: {
            ...(await stateOf(opened.context, found.id)),
            changed: done.changes.map((one) => one.field),
          },
          event: { label: "Cambió un paquete", ok: true, docId: found.id },
        };
      }),
  ),
  tool(
    {
      name: "transition_work_package",
      description:
        "Lleva un paquete de trabajo de Grafito a otro estado con una de las transiciones que da read_work_package. Si el paso pide una aprobación, se queda esperando (waiting).",
      parameters: {
        type: "object",
        properties: {
          ref,
          version,
          transition: { type: "string", description: "Id de la transición (de read_work_package)" },
          comment: { type: "string", description: "Comentario del paso" },
          resolution: { type: "string", description: "Id de la resolución, al cerrarlo" },
        },
        required: ["ref", "version", "transition"],
      },
    },
    (_vault, args, context) =>
      attempt("No dio el paso", context, async (opened) => {
        const found = await reachable(opened, text(args, "ref"));
        const version = versionOf(args);
        const transition = needed(args, "transition");
        const resolution = said(args, "resolution");
        const done = await stepWork(opened.context, found.id, {
          transition,
          version,
          comment: bounded(args, "comment", 50_000),
          patch: resolution ? { resolutionId: resolution } : {},
        });
        return {
          result: {
            ...(await stateOf(opened.context, found.id)),
            waiting: done.waiting || undefined,
            message: done.waiting ? WAITS : undefined,
          },
          event: { label: "Dio un paso en un paquete", ok: true, docId: found.id },
        };
      }),
  ),
  tool(
    {
      name: "comment_work_package",
      description:
        "Comenta un paquete de trabajo de Grafito en nombre de la persona; se ve que fue por MCP.",
      parameters: {
        type: "object",
        properties: {
          ref,
          body: { type: "string", description: "Texto del comentario" },
          reply_to: { type: "string", description: "Id del comentario al que responde" },
        },
        required: ["ref", "body"],
      },
    },
    (_vault, args, context) =>
      attempt("No comentó el paquete", context, async (opened) => {
        const { sql, actor } = opened.context;
        const found = await reachable(opened, text(args, "ref"));
        const { projectId } = await addComment(sql, actor, found.id, {
          body: bounded(args, "body", 50_000),
          replyTo: said(args, "reply_to") ?? null,
        });
        // As packageComment tells it; an assistant mentions nobody.
        tellWork(projectId, found.id);
        await tellPeople(opened.context, found.id, "comment");
        return {
          result: await stateOf(opened.context, found.id),
          event: { label: "Comentó un paquete", ok: true, docId: found.id },
        };
      }),
  ),
  tool(
    {
      name: "link_work_packages",
      description:
        "Relaciona dos paquetes de trabajo de Grafito (blocks, relates, duplicates, implements, fixes, verifies, replaces, causes, affects, requires, delivers) o hace que uno dependa de otro en el plan (depends_on: empieza cuando el otro termina). Si la dependencia mueve otros paquetes, no escribe nada y devuelve lo que se movería.",
      parameters: {
        type: "object",
        properties: {
          ref,
          other: { type: "string", description: "Id o referencia del otro paquete" },
          kind: { type: "string", description: "Tipo de relación, o depends_on" },
          back: {
            type: "boolean",
            description: "Al revés: el otro bloquea, duplica… a este; o depende de este",
          },
          lag_days: { type: "number", description: "Con depends_on: días laborables de espera" },
        },
        required: ["ref", "other", "kind"],
      },
    },
    (_vault, args, context) =>
      attempt("No relacionó los paquetes", context, async (opened) => {
        const { sql, actor } = opened.context;
        const one = await reachable(opened, text(args, "ref"));
        const other = await reachable(opened, text(args, "other"));
        const kind = text(args, "kind").trim().toLowerCase();
        const back = yesNo(args.back) === true;
        if (kind === "depends_on") {
          const lag = wholeOf(args, "lag_days", -366, 366) ?? 0;
          // Who depends is who waits: the end of the dependency.
          const [from, to] = back ? [one, other] : [other, one];
          const link = {
            from: from.id,
            to: to.id,
            type: "FS" as const,
            lag,
            lagUnit: "working" as const,
          };
          const done = await throughPlan(opened, to.projectId, { items: [], link: [link] });
          if ("preview" in done) return previewAnswer(opened, one.id, done.preview);
        } else {
          if (!isRelation(kind))
            throw wrong(
              "kind",
              "Usa depends_on o un tipo de relación: blocks, relates, duplicates, implements, fixes, verifies, replaces, causes, affects, requires o delivers.",
            );
          await addRelation(sql, actor, one.id, { kind, back, otherId: other.id });
          // As packageRelate tells it.
          tellWork(one.projectId, one.id);
          tellWork(other.projectId, other.id);
          if (kind === "blocks") {
            const [waits, by] = back ? [one.id, other.id] : [other.id, one.id];
            await tellWaiting(opened.context, waits, by, "blocked");
          }
        }
        return {
          result: { ...(await stateOf(opened.context, one.id)), written: true },
          event: { label: "Relacionó dos paquetes", ok: true, docId: one.id },
        };
      }),
  ),
  tool(
    {
      name: "link_project_document",
      description:
        "Cita un documento de Grafito en un paquete de trabajo, como referencia, entregable o evidencia. No abre el documento a nadie.",
      parameters: {
        type: "object",
        properties: {
          ref,
          document_id: { type: "string", description: "Id del documento" },
          share_id: { type: "string", description: "Id de la compartición, si es de otra persona" },
          purpose: {
            type: "string",
            description: "reference (por defecto), deliverable o evidence",
          },
        },
        required: ["ref", "document_id"],
      },
    },
    (_vault, args, context) =>
      attempt("No citó el documento", context, async (opened) => {
        const { sql, actor } = opened.context;
        const found = await reachable(opened, text(args, "ref"));
        const docId = needed(args, "document_id");
        const shareId = said(args, "share_id") ?? null;
        const purpose = text(args, "purpose").trim().toLowerCase() || "reference";
        if (!isPurpose(purpose)) throw wrong("purpose", "Usa reference, deliverable o evidence.");
        const owner = shareId ? (await shareForUser(sql, actor.id, shareId))?.ownerId : actor.id;
        // Its own level has to let assistants read it, as read_work_package asks.
        if (!owner || !(await docAllows(sql, owner, docId, "mcp")))
          throw new ProjectError("Ese documento ya no está, o no puedes abrirlo.", "missing");
        await addDocument(sql, actor, found.id, {
          pick: { kind: "document", id: docId, shareId },
          purpose,
        });
        tellWork(found.projectId, found.id);
        return {
          result: await stateOf(opened.context, found.id),
          event: { label: "Citó un documento", ok: true, docId: found.id },
        };
      }),
  ),
  tool(
    {
      name: "log_work_time",
      description:
        "Apunta horas de la persona en un paquete de trabajo de Grafito: solo las suyas, de hoy o de antes. Con id (un UUID), mandarlo dos veces apunta una sola vez.",
      parameters: {
        type: "object",
        properties: {
          ref,
          day: { type: "string", description: "Día trabajado (AAAA-MM-DD)" },
          hours: { type: "number", description: "Horas, p. ej. 1.5" },
          minutes: { type: "number", description: "O minutos, en lugar de horas" },
          kind: { type: "string", description: "Tipo de trabajo" },
          note: { type: "string", description: "Nota" },
          id: { type: "string", description: "UUID nuevo, para que repetirlo no apunte dos veces" },
        },
        required: ["ref", "day"],
      },
    },
    (_vault, args, context) =>
      attempt("No apuntó las horas", context, async (opened) => {
        const found = await reachable(opened, text(args, "ref"));
        const day = dayOf("day", needed(args, "day"));
        const hours = numberOf(args, "hours");
        const minutes =
          numberOf(args, "minutes") ?? (hours === undefined ? undefined : Math.round(hours * 60));
        if (minutes === undefined) throw wrong("hours", "Indica las horas o los minutos.");
        const { sql, actor } = opened.context;
        const logged = await addTime(sql, actor, {
          id: said(args, "id") ?? randomUUID(),
          packageId: found.id,
          day,
          minutes,
          kind: bounded(args, "kind", 200),
          note: bounded(args, "note", 5000),
        });
        const { ref: packageRef } = await stateOf(opened.context, found.id);
        return {
          result: {
            id: logged.id,
            ref: packageRef,
            version: logged.version,
            minutes,
            again: logged.again || undefined,
            over_workday: logged.warning ?? undefined,
            remaining_minutes: logged.remaining.now ?? undefined,
            proposed_remaining_minutes: logged.remaining.proposed ?? undefined,
          },
          event: { label: "Apuntó horas", ok: true, docId: found.id },
        };
      }),
  ),
  tool(
    {
      name: "propose_work_plan",
      description:
        "Deja propuesto un plan en un proyecto de Grafito: paquetes nuevos, cambios de fechas, personas o jerarquía y qué espera a qué. No cambia nada: una persona ve en Grafito, en Planificación, lo que haría y lo aplica o lo descarta. Úsalo para planificar o reorganizar varias cosas a la vez.",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "Id o código del proyecto" },
          title: { type: "string", description: "Qué se propone, en una frase" },
          reason: { type: "string", description: "Por qué, para quien decide" },
          items: {
            type: "string",
            description:
              'Lista JSON, en orden, de hasta 100: {"do":"create","key":"a","title":"…","type":"task","description":"…","parent":"…"}, {"do":"change","package":"REF"} o {"do":"link","from":"el que va antes","to":"el que espera","lag":0}. create y change admiten además assignee y responsible (id de persona), start, end y deadline (AAAA-MM-DD), days (días laborables: las fechas las pone el plan) y hours. parent, package, from y to: referencia de un paquete, o la key de uno creado más arriba.',
          },
        },
        required: ["project", "title", "items"],
      },
    },
    (_vault, args, context) =>
      attempt("No dejó la propuesta", context, async (opened) => {
        const { sql, actor } = opened.context;
        const project = await reachable(opened, text(args, "project"), "project");
        let items: unknown = args.items;
        if (typeof items === "string")
          try {
            items = JSON.parse(items);
          } catch {
            throw wrong("items", "No es una lista JSON.");
          }
        const { id } = await propose(
          sql,
          actor,
          project.id,
          { title: needed(args, "title"), reason: bounded(args, "reason", 5000), items },
          (one) => reachable(opened, one),
        );
        return {
          result: {
            id,
            written: false,
            message:
              "Queda propuesto. No se ha cambiado nada: una persona tiene que verlo y aplicarlo en Grafito, en Planificación.",
          },
          event: { label: "Propuso un plan", ok: true, docId: project.id },
        };
      }),
  ),
];
