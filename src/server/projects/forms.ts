import { randomUUID } from "node:crypto";
import {
  checkForm,
  checkOptions,
  formOf,
  type Field,
  type FieldOptions,
  type FieldType,
  type FormField,
  type FormRow,
  type LinkType,
} from "@/domain/projects/fields";
import { neededFields, readFlow } from "@/domain/projects/flow";
import type { Sql } from "@/lib/db";
import { viewItems } from "../chat-items.ts";
import { holdOpenProject, LEVEL, ProjectError, requireLevel, type Actor } from "./access.ts";
import { cleanName, holdSetup, requireConfigures } from "./catalog.ts";

/** Custom fields and the forms that ask for them: of a type, and what a project changes in it. */

type FieldRow = Omit<Field, "options"> & { options: FieldOptions };

export const readFields = (sql: Sql) => sql<FieldRow>`
  select id, name, type, multiple, options, archived from work_field order by archived, position, id
`;

const rowsOf = (sql: Sql, typeId: string | null, projectId: string | null) => sql<FormRow>`
  select type_id as "typeId", project_id as "projectId", field_id as "fieldId", section, position,
    required, hidden, shown_when as "shownWhen"
  from work_type_field where (${typeId}::text is null or type_id = ${typeId})
    and (project_id is null or project_id = ${projectId}) order by position, id
`;

export type FieldUse = {
  fieldId: string;
  typeId: string;
  /** In the form of the type for everybody, or only where some project added it. */
  everywhere: boolean;
  required: boolean;
  /** Projects whose form of that type has it, and those of them that who asks may see. */
  count: number;
  projects: { id: string; name: string }[];
};
const SOME = 20;

/** Where each field is asked for: by type, and in which projects. */
export const fieldUses = (sql: Sql, actor: Actor) => sql<FieldUse>`
  with pair as (select distinct field_id, type_id from work_type_field),
  used as (
    select pair.field_id, pair.type_id, base.id is not null and not base.hidden as everywhere,
      coalesce(base.required and not base.hidden, false) as required, p.id as project_id, p.name
    from pair
    left join work_type_field base on base.field_id = pair.field_id
      and base.type_id = pair.type_id and base.project_id is null
    left join project_type u on u.type_id = pair.type_id
    left join work_type_field own on own.field_id = pair.field_id
      and own.type_id = pair.type_id and own.project_id = u.project_id
    left join project p on p.id = u.project_id and not coalesce(
      own.hidden and not coalesce(base.required and not base.hidden, false), base.hidden, true)
  )
  select field_id as "fieldId", type_id as "typeId", everywhere, required,
    count(project_id)::int as count,
    coalesce((
      select json_agg(json_build_object('id', x.project_id, 'name', x.name) order by x.name)
      from (
        select s.project_id, s.name from used s
        where s.field_id = used.field_id and s.type_id = used.type_id
          and (${actor.passes} or s.project_id in (select project_id from project_access(${actor.id})))
          and s.project_id is not null
        order by s.name limit ${SOME}
      ) x
    ), '[]'::json) as projects
  from used group by field_id, type_id, everywhere, required
`;

/** The rows of every type, and those of one project over them. */
export const readFormRows = (sql: Sql, projectId: string | null) => rowsOf(sql, null, projectId);

/** The form of a type in a project; `flow`, the definition of the one it uses there. */
export async function formFor(
  sql: Sql,
  typeId: string,
  projectId: string,
  flow: unknown,
): Promise<FormField[]> {
  const rows = await rowsOf(sql, typeId, projectId);
  if (!rows.length) return [];
  const read = readFlow(flow);
  return formOf(await readFields(sql), rows, {
    typeId,
    projectId,
    needed: read ? neededFields(read) : undefined,
  });
}

/** What the flows in force ask of a type, or of all: hiding it would be a way around them. */
async function neededIn(sql: Sql, typeId: string | null, projectId: string | null) {
  const rows = await sql<{ definition: unknown }>`
    select distinct f.definition from project_type u
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where (${typeId}::text is null or u.type_id = ${typeId})
      and (${projectId}::text is null or u.project_id = ${projectId})
  `;
  const needed = new Set<string>();
  for (const { definition } of rows) {
    const flow = readFlow(definition);
    if (flow) for (const field of neededFields(flow)) needed.add(field);
  }
  return needed;
}

export async function saveField(
  sql: Sql,
  actor: Actor,
  input: {
    id?: string;
    name: string;
    type: FieldType;
    multiple: boolean;
    options: unknown;
    archived: boolean;
  },
): Promise<string> {
  requireConfigures(actor);
  const name = cleanName(input.name);
  const checked = checkOptions(input.type, input.multiple, input.options);
  if (!("options" in checked)) throw new ProjectError(checked.message);
  return sql.transaction(async (tx) => {
    await holdSetup(tx);
    const id = input.id ?? randomUUID();
    if (!input.id) {
      await tx`
        insert into work_field (id, name, type, multiple, options, position)
        values (${id}, ${name}, ${input.type}, ${input.multiple},
          ${JSON.stringify(checked.options)}::jsonb,
          (select coalesce(max(position), 0) + 1 from work_field))
      `;
      return id;
    }
    const [was] = await tx<FieldRow>`select * from work_field where id = ${id}`;
    if (!was) throw new ProjectError("Eso ya no existe.", "missing");
    // What is written in the packages would mean another thing.
    if (was.type !== input.type || was.multiple !== input.multiple)
      throw new ProjectError("El tipo de un campo no se cambia: haz otro y archiva este.");
    if (was.options.currency !== checked.options.currency)
      throw new ProjectError("La moneda de un campo no se cambia: haz otro y archiva este.");
    const left = new Set(checked.options.choices?.map((choice) => choice.id));
    if (was.options.choices?.some((choice) => !left.has(choice.id)))
      throw new ProjectError("Una opción de la lista no se quita: archívala.");
    if (input.archived && !was.archived && (await neededIn(tx, null, null)).has(id))
      throw new ProjectError("Un flujo en uso pide ese campo: no se puede archivar.");
    await tx`
      update work_field set name = ${name}, options = ${JSON.stringify(checked.options)}::jsonb,
        archived = ${input.archived} where id = ${id}
    `;
    return id;
  });
}

export type FormInput = Omit<FormRow, "typeId" | "projectId" | "position">[];

/** The whole form of a type, or all that a project changes in it, in the order given. */
export async function saveForm(
  sql: Sql,
  actor: Actor,
  { typeId, projectId, rows }: { typeId: string; projectId: string | null; rows: FormInput },
): Promise<void> {
  if (projectId === null) requireConfigures(actor);
  await sql.transaction(async (tx) => {
    await holdSetup(tx);
    if (projectId !== null) {
      await holdOpenProject(tx, projectId);
      await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    }
    const used = projectId
      ? await tx`select 1 from project_type where project_id = ${projectId} and type_id = ${typeId}`
      : await tx`select 1 from work_type where id = ${typeId}`;
    if (!used[0]) throw new ProjectError("Ese tipo no se usa en este proyecto.", "missing");
    const next: FormRow[] = rows.map((row, position) => ({ ...row, typeId, projectId, position }));
    const above = projectId ? (await rowsOf(tx, typeId, null)).filter((row) => !row.projectId) : [];
    const fields = await readFields(tx);
    const needed = await neededIn(tx, typeId, projectId);
    const problems = checkForm(fields, [...above, ...next], { typeId, projectId, needed });
    const form = formOf(fields, [...above, ...next], { typeId, projectId, needed });
    for (const field of needed)
      if (!form.some((item) => item.field.id === field))
        problems.push({
          field: `fields.${field}`,
          message: "Un flujo en uso pide este campo: tiene que estar en el formulario.",
        });
    if (problems.length)
      throw new ProjectError("El formulario tiene algo que corregir.", "invalid", problems);
    await tx`
      delete from work_type_field where type_id = ${typeId}
        and project_id is not distinct from ${projectId}
    `;
    for (const row of next)
      await tx`
        insert into work_type_field (id, type_id, project_id, field_id, section, position, required,
          hidden, shown_when)
        values (${randomUUID()}, ${typeId}, ${projectId}, ${row.fieldId},
          ${row.section.replace(/\s+/g, " ").trim().slice(0, 80)}, ${row.position}, ${row.required},
          ${row.hidden}, ${row.shownWhen ? JSON.stringify(row.shownWhen) : null}::jsonb)
      `;
  });
}

/** A document in a field says whose it is: `<owner>:<document>`. */
function documentIn(value: string) {
  const at = value.indexOf(":");
  return { kind: "document" as const, ownerId: value.slice(0, at), id: value.slice(at + 1) };
}

export type Linked = { type: LinkType; id: string };
/**
 * What a person sees of the things named in some fields: how they are called, without those they
 * do not reach. The people and the teams are those of the project or, once in it, whoever they are.
 */
export async function namesOfLinks(
  sql: Sql,
  personId: string,
  links: readonly Linked[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!links.length) return names;
  const ids = (type: LinkType) =>
    links
      .filter((link) => link.type === type)
      .map((link) => link.id)
      .join("\n");
  const rows = await sql<{ id: string; name: string }>`
    select id, name from "user" where id = any(string_to_array(${ids("user")}, E'\\n'))
    union all select id, name from work_team where id = any(string_to_array(${ids("team")}, E'\\n'))
    union all select p.id, p.name from project p join project_access(${personId}) a on a.project_id = p.id
      where p.id = any(string_to_array(${ids("project")}, E'\\n'))
    union all select w.id, c.code || '-' || lpad(w.number::text, greatest(4, length(w.number::text)), '0')
        || ' ' || w.title
      from work_package w join project_access(${personId}) a on a.project_id = w.project_id
      join project_code c on c.project_id = w.project_id and c.current
      where w.deleted_at is null and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${personId})))
        or work_reserved_for(w.id, ${personId}))
        and w.id = any(string_to_array(${ids("package")}, E'\\n'))
  `;
  for (const row of rows) names.set(row.id, row.name);
  const documents = links.filter((link) => link.type === "document").map((link) => link.id);
  if (documents.length) {
    const views = await viewItems(sql, personId, documents.map(documentIn));
    documents.forEach((id, index) => {
      const title = views[index]?.title;
      if (title) names.set(id, title);
    });
  }
  return names;
}

/** What is named in a field has to be reached by who writes it; people and teams, by the project. */
export async function requireLinks(
  tx: Sql,
  actor: Pick<Actor, "id">,
  projectId: string,
  links: readonly (Linked & { field: string })[],
): Promise<void> {
  if (!links.length) return;
  const seen = await namesOfLinks(tx, actor.id, links);
  const inside = await tx<{ id: string }>`
    select u.id from "user" u where u.id = any(string_to_array(${links
      .filter((link) => link.type === "user")
      .map((link) => link.id)
      .join("\n")}, E'\\n'))
      and exists (select 1 from project_access(u.id) a where a.project_id = ${projectId})
      and not exists (select 1 from app_user_role r where r.user_id = u.id and r.role_id like 'guest:%')
    union all
    select m.team_id from project_member m where m.project_id = ${projectId} and m.team_id is not null
  `;
  const known = new Set(inside.map((row) => row.id));
  const wrong = links.filter(
    ({ type, id }) => !seen.has(id) || ((type === "user" || type === "team") && !known.has(id)),
  );
  if (wrong.length)
    throw new ProjectError(
      "Uno de los campos nombra algo que no existe o no puedes ver.",
      "invalid",
      wrong.map(({ field }) => ({ field, message: "Elige un elemento de la lista." })),
    );
}
