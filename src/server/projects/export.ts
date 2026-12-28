import { LEVELS } from "@/domain/classification";
import { PERMISSION } from "@/domain/permissions";
import { querySchema } from "@/domain/projects/query";
import type { Sql } from "@/lib/db";
import { apiError, type ApiCaller } from "../api.ts";
import { logActivity } from "../audit.ts";
import { readPolicy } from "../classification.ts";
import { extensionActive } from "../extensions.ts";
import { allows } from "../profile.ts";
import { LEVEL, ProjectError, requireLevel, type ProjectFault } from "./access.ts";
import { actorOf, noteReading, type Context } from "./door.ts";
import { readFields } from "./forms.ts";
import { countWork, findWork, type FoundPackage } from "./query.ts";

/**
 * A whole project as JSON, streamed page by page so that neither the server nor a file holds it.
 * It goes through the same door as a CSV of its list: the packages the reader reaches, without
 * the reserved ones that are not theirs, and without those whose classification does not let
 * them be downloaded, which are counted.
 */

const PAGE = 200;

/** A package as it goes out; `names` are those of what its own fields link to. */
function entry({ works: _works, ...item }: FoundPackage, names: Record<string, string>): string {
  const fields = JSON.stringify(item.fields);
  const linked = Object.entries(names).filter(([id]) => fields.includes(JSON.stringify(id)));
  return JSON.stringify({ ...item, names: Object.fromEntries(linked) });
}

export async function projectJson(
  context: Context,
  projectId: string,
  today: string,
): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
  const { sql, actor } = context;
  await requireLevel(sql, actor.id, projectId, LEVEL.read);
  await noteReading(context, projectId);
  const policy = await readPolicy(sql);
  const levels = LEVELS.filter((level) => policy[level].download);
  const reader = { sql, actor, today };
  const query = querySchema.parse({ projects: [projectId] });
  const [[project], fields, all, total] = await Promise.all([
    sql<{ id: string; name: string; code: string }>`
      select p.id, p.name, c.code from project p
      join project_code c on c.project_id = p.id and c.current where p.id = ${projectId}`,
    readFields(sql),
    countWork(reader, query),
    countWork({ ...reader, levels }, query),
  ]);
  await logActivity(sql, {
    actorId: actor.id,
    actorName: actor.loginName,
    area: "Proyectos",
    message: `Exporta ${total} paquetes en JSON`,
  });
  const head = JSON.stringify({
    format: "grafito-project",
    version: 1,
    exportedAt: new Date().toISOString(),
    project,
    total,
    left: all - total,
    fields: fields.map(({ id, name, type, multiple, options, archived }) => ({
      id,
      name,
      type,
      multiple,
      options,
      archived,
    })),
  });
  const encoder = new TextEncoder();
  const ids = fields.map((field) => field.id);
  let after: string | null = null;
  let first = true;
  const gone: string[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`${head.slice(0, -1)},"packages":[`));
    },
    // One page per pull: the next is asked for only once the client has taken this one.
    async pull(controller) {
      const page = await findWork({ ...reader, levels }, query, {
        after,
        limit: PAGE,
        fields: ids,
      });
      gone.push(...page.packages.map((item) => item.id));
      const items = page.packages.map((item) => entry(item, page.names));
      if (items.length) controller.enqueue(encoder.encode(`${first ? "" : ","}${items.join(",")}`));
      first &&= !items.length;
      after = page.next;
      if (!after) {
        const ties = JSON.stringify(await tiesAmong(sql, gone));
        controller.enqueue(encoder.encode(`],${ties.slice(1)}\n`));
        controller.close();
      }
    },
  });
  return { name: project?.code ?? projectId, body };
}

/** What ties them, when both ends have gone out: of any other, nothing is said. */
async function tiesAmong(sql: Sql, ids: readonly string[]) {
  const list = ids.join("\n");
  const [dependencies, relations] = await Promise.all([
    sql`
      with gone as (select unnest(string_to_array(${list}, E'\\n')) as id)
      select from_id as "from", to_id as "to", type, lag, lag_unit as "lagUnit" from work_dependency
      where from_id in (select id from gone) and to_id in (select id from gone) order by id
    `,
    sql`
      with gone as (select unnest(string_to_array(${list}, E'\\n')) as id)
      select from_id as "from", to_id as "to", kind from work_relation
      where from_id in (select id from gone) and to_id in (select id from gone) order by id
    `,
  ]);
  return { dependencies, relations };
}

const STATUS: Record<ProjectFault, number> = {
  missing: 404,
  forbidden: 403,
  invalid: 400,
  conflict: 409,
};

/** The answer of the route, for a person with a session or a personal token. */
export async function projectExport(
  { sql, userId, profile }: ApiCaller,
  projectId: string,
  today: string,
): Promise<Response> {
  if (!(await extensionActive(sql, "proyectos")))
    return apiError(403, "Los proyectos no están activados.");
  if (!allows(profile, PERMISSION.projectsUse))
    return apiError(403, "No tienes permiso para usar los proyectos.");
  try {
    const { name, body } = await projectJson(
      { sql, actor: actorOf(userId, profile) },
      projectId,
      today,
    );
    return new Response(body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.json`)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof ProjectError) return apiError(STATUS[error.code], error.message);
    throw error;
  }
}
