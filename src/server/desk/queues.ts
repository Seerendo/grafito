import { randomUUID } from "node:crypto";
import type { Level } from "@/domain/classification";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";
import { mailReady, readMailSettings } from "@/server/mail";
import {
  holdOpenProject,
  holdProject,
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "@/server/projects/access";
import { forAnybody } from "@/domain/projects/fields";
import { cleanName } from "@/server/projects/catalog";
import { hoursOfProject } from "@/server/projects/calendars";
import { formFor } from "@/server/projects/forms";
import { slaOf, type Sla } from "./sla";

/**
 * The queues of the service desk (docs/PROJECTS-ENGINE.md, 6.12): where the requests of a project
 * come in, as packages of one of its types. Who saves a queue answers for it: what comes in is done
 * with their access.
 */

const MOST_QUEUES = 20;

export type Queue = {
  id: string;
  name: string;
  typeId: string;
  teamId: string | null;
  mailAccountId: string | null;
  authserv: string;
  portal: boolean;
  slug: string;
  intro: string;
  portalFields: string[];
  state: "on" | "off";
  problem: string;
  /** Who answers for it. */
  by: string;
  address: string;
  open: number;
  unanswered: number;
  sla: Sla;
};
type QueueRow = {
  id: string;
  name: string;
  type_id: string;
  team_id: string | null;
  mail_account_id: string | null;
  authserv_id: string;
  portal: boolean;
  slug: string | null;
  intro: string;
  portal_fields: string[];
  state: "on" | "off";
  problem: string;
  by: string | null;
  address: string | null;
  open: number;
  unanswered: number;
};

/** What a queue may be of: the types of the project, with the fields its portal may ask, and its teams. */
async function choicesOf(sql: Sql, projectId: string) {
  const types = await sql<{ id: string; name: string; flow: unknown }>`
    select t.id, t.name, f.definition as flow from project_type u
    join work_type t on t.id = u.type_id and not t.archived and t.planning = 'work'
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where u.project_id = ${projectId} order by t.position, t.id
  `;
  const teams = await sql<{ id: string; name: string }>`
    select t.id, t.name from project_member m join work_team t on t.id = m.team_id
    where m.project_id = ${projectId} and t.archived_at is null order by lower(t.name)
  `;
  const withFields = [];
  for (const { id, name, flow } of types)
    withFields.push({
      id,
      name,
      fields: (await formFor(sql, id, projectId, flow))
        .filter((item) => forAnybody(item.field))
        .map((item) => ({ id: item.field.id, name: item.field.name })),
    });
  return [withFields, teams] as const;
}

/** The queues of a project, for who is in it; and the mailboxes that who asks may give one. */
export async function readQueues(sql: Sql, actor: Actor, projectId: string) {
  const level = await levelIn(sql, actor.id, projectId);
  if (!level) throw missing();
  const rows = await sql<QueueRow>`
    select q.*, u.name as by, a.email as address,
      count(w.id)::int as open,
      count(w.id) filter (where t.first_reply_at is null)::int as unanswered
    from desk_queue q left join "user" u on u.id = q.intake_by
    left join mail_account a on a.id = q.mail_account_id
    left join desk_ticket t on t.queue_id = q.id
    left join work_package w on w.id = t.package_id and w.deleted_at is null and w.closed_at is null
      and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${actor.id})))
        or work_reserved_for(w.id, ${actor.id}))
    where q.project_id = ${projectId}
    group by q.id, u.name, a.email order by lower(q.name), q.id
  `;
  const manages = level >= LEVEL.manage;
  const mailboxes = manages
    ? await sql<{ id: string; email: string }>`
        select id, email from mail_account where user_id = ${actor.id} order by lower(email)
      `
    : [];
  const sla = await slaOf(
    sql,
    rows.map((row) => row.id),
  );
  // For the times it promises: a clock goes by the hours of the calendar.
  const choices = manages
    ? await sql<{ id: string; name: string; kind: "status" | "priority" }>`
        select id, name, kind from work_choice where kind in ('status', 'priority') and not archived
          and coalesce(category, 'open') in ('open', 'active') order by position, id
      `
    : [];
  const { calendars } = await hoursOfProject(sql, projectId);
  const [types, teams] = manages ? await choicesOf(sql, projectId) : [[], []];
  return {
    may: { manage: manages, work: level >= LEVEL.work },
    mailboxes,
    choices,
    hours: calendars.some((one) => one.week),
    types,
    teams,
    queues: rows.map((row): Queue => ({
      id: row.id,
      name: row.name,
      typeId: row.type_id,
      teamId: row.team_id,
      mailAccountId: row.mail_account_id,
      authserv: row.authserv_id,
      portal: row.portal,
      slug: row.slug ?? "",
      intro: row.intro,
      portalFields: row.portal_fields,
      state: row.state,
      problem: row.problem,
      by: row.by ?? "",
      address: row.address ?? "",
      open: Number(row.open),
      unanswered: Number(row.unanswered),
      sla: sla.get(row.id)!,
    })),
  };
}

export type QueueInput = {
  projectId: string;
  id?: string | undefined;
  name: string;
  typeId: string;
  teamId: string | null;
  mailAccountId: string | null;
  authserv: string;
  portal: boolean;
  slug: string;
  intro: string;
  portalFields: string[];
};

const SLUG = /^[a-z0-9][a-z0-9-]{2,59}$/;

export async function saveQueue(
  sql: Sql,
  actor: Actor,
  input: QueueInput,
): Promise<{ id: string }> {
  const name = cleanName(input.name);
  const slug = input.slug.trim().toLowerCase();
  if (input.portal && !SLUG.test(slug))
    throw new ProjectError("La dirección del portal lleva de 3 a 60 letras, números o guiones.");
  return sql.transaction(async (tx) => {
    await holdOpenProject(tx, input.projectId);
    await requireLevel(tx, actor.id, input.projectId, LEVEL.manage);
    const [fits] = await tx<{
      type: boolean;
      team: boolean;
      mailbox: boolean;
      taken: boolean;
      level: Level;
    }>`
      select (select level from project where id = ${input.projectId}) as level,
        exists (select 1 from project_type where project_id = ${input.projectId}
          and type_id = ${input.typeId}) as type,
        ${input.teamId}::text is null or exists (select 1 from project_member
          where project_id = ${input.projectId} and team_id = ${input.teamId}) as team,
        ${input.mailAccountId}::text is null or exists (select 1 from mail_account
          where id = ${input.mailAccountId} and user_id = ${actor.id}) as mailbox,
        exists (select 1 from desk_queue where id <> ${input.id ?? ""}
          and (mail_account_id = ${input.mailAccountId} or slug = ${slug || null})) as taken
    `;
    if (!fits!.type) throw new ProjectError("Ese tipo no se usa en este proyecto.");
    if (!fits!.team) throw new ProjectError("Ese equipo no participa en el proyecto.");
    if (!fits!.mailbox)
      throw new ProjectError("Ese buzón no es tuyo: guarda la cola quien lo tiene en Correo.");
    // Whoever asks gets a link and mails: a project that lets nothing out has no desk.
    if (!(await readPolicy(tx))[fits!.level].publicLink)
      throw new ProjectError("La clasificación de este proyecto no permite enlaces públicos.");
    // Its form asks to confirm the address by mail.
    if (input.portal && !input.mailAccountId && !mailReady(await readMailSettings(tx)))
      throw new ProjectError("El portal necesita un buzón, o el correo de Grafito configurado.");
    if (fits!.taken) throw new ProjectError("Otra cola usa ya ese buzón o esa dirección.");
    const id = input.id ?? randomUUID();
    const now = Date.now();
    if (input.id) {
      const [saved] = await tx`
        update desk_queue set name = ${name}, type_id = ${input.typeId}, team_id = ${input.teamId},
          intake_by = ${actor.id},
          mail_since = case when mail_account_id is not distinct from ${input.mailAccountId}
            then mail_since else ${now}::bigint end,
          mail_account_id = ${input.mailAccountId},
          authserv_id = ${input.authserv.trim().toLowerCase()}, portal = ${input.portal},
          slug = ${slug || null}, intro = ${input.intro.trim()},
          portal_fields = array(select jsonb_array_elements_text(${JSON.stringify(input.portalFields)}::jsonb)),
          problem = '', updated_at = ${now}::bigint
        where id = ${id} and project_id = ${input.projectId} returning id
      `;
      if (!saved) throw goneQueue();
      // What was held is looked at again, with whoever answers for it now.
      await tx`delete from desk_mail where queue_id = ${id} and outcome = 'held'`;
    } else {
      const [{ n }] = (await tx<{ n: number }>`
        select count(*)::int as n from desk_queue where project_id = ${input.projectId}
      `) as [{ n: number }];
      if (Number(n) >= MOST_QUEUES) throw new ProjectError("Hay como mucho 20 colas.");
      await tx`
        insert into desk_queue (id, project_id, name, type_id, team_id, intake_by, mail_account_id,
          mail_since, authserv_id, portal, slug, intro, portal_fields, created_at, updated_at)
        values (${id}, ${input.projectId}, ${name}, ${input.typeId}, ${input.teamId}, ${actor.id},
          ${input.mailAccountId}, ${now}::bigint, ${input.authserv.trim().toLowerCase()},
          ${input.portal}, ${slug || null}, ${input.intro.trim()},
          array(select jsonb_array_elements_text(${JSON.stringify(input.portalFields)}::jsonb)),
          ${now}::bigint, ${now}::bigint)
      `;
    }
    await writeChange(tx, input.projectId, actor, "queue-saved", [{ field: "name", to: name }]);
    return { id };
  });
}

const goneQueue = () => new ProjectError("Esa cola ya no existe.", "missing");

/** Off, nothing comes in through it; its tickets are still there. */
export async function switchQueue(
  sql: Sql,
  actor: Actor,
  id: string,
  state: "on" | "off",
): Promise<void> {
  await sql.transaction(async (tx) => {
    const [place] = await tx<{ project_id: string }>`
      select project_id from desk_queue where id = ${id}
    `;
    if (!place) throw goneQueue();
    await (state === "on" ? holdOpenProject : holdProject)(tx, place.project_id);
    await requireLevel(tx, actor.id, place.project_id, LEVEL.manage);
    const [row] = await tx<{ name: string }>`
      update desk_queue set state = ${state}, problem = '', updated_at = ${Date.now()}::bigint
      where id = ${id} returning name
    `;
    await writeChange(tx, place.project_id, actor, state === "on" ? "queue-on" : "queue-off", [
      { field: "name", to: row!.name },
    ]);
  });
}
