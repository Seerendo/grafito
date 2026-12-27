import { z } from "zod";
import { PERMISSION } from "@/domain/permissions";
import type { Problem } from "@/domain/projects/fields";
import { isDay, querySchema, type Condition, type WorkQuery } from "@/domain/projects/query";
import type { Sql } from "@/lib/db";
import { apiCaller, failure, json, readJson, requirePermission } from "@/server/api";
import { extensionActive } from "@/server/extensions";
import { limiter } from "@/server/federation/limiter";
import { allows, type UserProfile } from "@/server/profile";
import { ProjectError, type Actor } from "./access.ts";
import type { Context } from "./door.ts";
import { tellWork } from "./package-news.ts";
import { projectId } from "./projects.ts";

/**
 * What every REST route of the projects shares (routes/api/v1/projects*, work-packages*): who
 * calls and how often, the body, the version, and how a refusal is answered.
 */

export const PER_MINUTE = 300;
const counted = limiter(PER_MINUTE);

export function actorOf(userId: string, profile: UserProfile): Actor {
  const name = profile.displayName || profile.loginName || "Alguien";
  return {
    id: userId,
    name,
    loginName: profile.loginName || name,
    passes: profile.roleId === "admin",
    creates: allows(profile, PERMISSION.projectsCreate),
    configures: allows(profile, PERMISSION.projectsAdmin),
  };
}

const refused = (status: number, error: string, code: string, fields: Problem[] = []) =>
  json({ error, code, fields }, status);

/** The caller, with the extension on, `projects.use` and requests left this minute. */
export async function openRest(request: Request): Promise<Context> {
  const { sql, userId, profile } = await apiCaller(request);
  if (!counted(userId)) {
    const answer = refused(429, "Demasiadas peticiones: espera un minuto.", "limit");
    answer.headers.set("retry-after", "60");
    throw answer;
  }
  if (!(await extensionActive(sql, "proyectos")))
    throw refused(403, "Los proyectos no están activados.", "forbidden");
  requirePermission(profile, PERMISSION.projectsUse, "No tienes permiso para usar los proyectos.");
  return { sql, actor: actorOf(userId, profile) };
}

const STATUS = { missing: 404, forbidden: 403, invalid: 400, conflict: 409 } as const;

/** What went wrong, as HTTP: `error` always, and `code` and `fields` for who wants them. */
export function answerError(error: unknown): Response {
  if (error instanceof ProjectError)
    return refused(STATUS[error.code], error.message, error.code, error.fields);
  return failure(error);
}

const invalid = (fields: Problem[], error = "La petición tiene algo que corregir.") =>
  refused(400, error, "invalid", fields);

function problemsOf(error: z.ZodError): Problem[] {
  return error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => ({
          field: [...issue.path, key].join("."),
          message: "Ese campo no existe o no se cambia por aquí.",
        }))
      : [{ field: issue.path.join(".") || "body", message: issue.message }],
  );
}

/** The body, as `shape` wants it; anything else is a 400 that says where. */
export async function bodyOf<T>(request: Request, shape: z.ZodType<T>): Promise<T> {
  const found = shape.safeParse(await readJson(request));
  if (!found.success) throw invalid(problemsOf(found.error));
  return found.data;
}

export const version = z.number().int().positive();

/** The version a change is made on: `version` in the body or `If-Match`. Without it, 428. */
export function versionOf(request: Request, inBody: number | undefined): number {
  const header = request.headers.get("if-match");
  const matched = header === null ? undefined : /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (matched === null)
    throw invalid([{ field: "If-Match", message: "Esa versión no se entiende." }]);
  const fromHeader = matched ? Number(matched[1]) : undefined;
  if (inBody !== undefined && fromHeader !== undefined && inBody !== fromHeader)
    throw invalid([{ field: "version", message: "version e If-Match no coinciden." }]);
  const found = inBody ?? fromHeader;
  if (found === undefined)
    throw refused(428, "Falta la versión: envía version o If-Match.", "version");
  return found;
}

/** An answer about one thing that has a version: it carries it as its ETag. */
export function withVersion(body: unknown, current: number, status = 200): Response {
  const answer = json(body, status);
  answer.headers.set("etag", `"${current}"`);
  return answer;
}

/** The query of the URL, refusing a name it does not know. */
export function paramsOf(request: Request, known: readonly string[]): URLSearchParams {
  const params = new URL(request.url).searchParams;
  const unknown = [...new Set(params.keys())].filter((name) => !known.includes(name));
  if (unknown.length)
    throw invalid(unknown.map((field) => ({ field, message: "Ese parámetro no existe." })));
  return params;
}

/** What is added to a package changes nothing of its own: it is told without a version. */
export async function touched(sql: Sql, id: string): Promise<void> {
  const rows = await sql<{
    project_id: string;
  }>`select project_id from work_package where id = ${id}`;
  if (rows[0]) tellWork(rows[0].project_id, id);
}

/** Run a route: what it throws, a Response or a refusal of the projects, is the answer. */
export async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    return answerError(error);
  }
}

// ── The list of the work, from the parameters of a URL or of a tool ─────────

export const LIST_PARAMS = [
  "project",
  "inside",
  "assignee",
  "responsible",
  "author",
  "team",
  "type",
  "status",
  "priority",
  "closed",
  "late",
  "blocked",
  "q",
  "sort",
  "after",
  "limit",
  "today",
] as const;
export type ListParam = (typeof LIST_PARAMS)[number];

const CHOICES: Partial<Record<ListParam, string>> = {
  assignee: "assigneeId",
  responsible: "responsibleId",
  author: "authorId",
  team: "teamId",
  type: "typeId",
  status: "statusId",
  priority: "priorityId",
};

export type ListAsk = {
  query: WorkQuery;
  after: string | null;
  limit: number;
  today: string;
};

/**
 * A list of the work as it is asked: each value is one or several separated by commas; `me` is
 * who asks and `none`, nobody. Projects go by id or code; one that is not there gives nothing, as
 * one out of reach does.
 */
export async function listAsk(sql: Sql, read: (name: ListParam) => string[]): Promise<ListAsk> {
  const problems: Problem[] = [];
  const wrong = (field: string, message: string) => problems.push({ field, message });
  const many = (name: ListParam) =>
    read(name)
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean);
  const one = (name: ListParam) => (read(name).at(-1) ?? "").trim();
  const flag = (name: ListParam): boolean | null => {
    const value = one(name).toLowerCase();
    if (!value) return null;
    if (["1", "true"].includes(value)) return true;
    if (["0", "false"].includes(value)) return false;
    wrong(name, "Usa true o false.");
    return null;
  };

  const where: Condition[] = [];
  for (const [name, field] of Object.entries(CHOICES) as [ListParam, string][]) {
    const values = many(name).map((value) => (value === "none" ? "" : value));
    if (values.length) where.push({ field, op: "is", value: values });
  }
  const closed = one("closed").toLowerCase() || "false";
  if (closed === "true" || closed === "false")
    where.push({ field: "closed", op: "is", value: closed === "true" });
  else if (closed !== "all") wrong("closed", "Usa true, false o all.");
  for (const name of ["late", "blocked"] as const) {
    const value = flag(name);
    if (value !== null) where.push({ field: name, op: "is", value });
  }
  const sort = many("sort").map((field) =>
    field.startsWith("-") ? { field: field.slice(1), down: true } : { field, down: false },
  );
  const limitText = one("limit");
  const limit = limitText ? Number(limitText) : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) wrong("limit", "Entre 1 y 200.");
  const today = one("today") || new Date().toISOString().slice(0, 10);
  if (!isDay(today)) wrong("today", "Un día como 2026-12-31.");
  const after = one("after");
  if (after.length > 8000) wrong("after", "Esa página no es de esta consulta.");
  const inside = flag("inside") ?? false;
  const refs = many("project");
  const asked = querySchema.safeParse({ projects: refs, inside, where, text: one("q"), sort });
  if (!asked.success) problems.push(...problemsOf(asked.error));
  if (problems.length || !asked.success)
    throw new ProjectError("La consulta tiene algo que corregir.", "invalid", problems);

  const projects: string[] = [];
  for (const ref of refs)
    projects.push(
      await projectId(sql, ref).catch((error: unknown) => {
        if (error instanceof ProjectError) return ref;
        throw error;
      }),
    );
  return { query: { ...asked.data, projects }, after: after || null, limit, today };
}
