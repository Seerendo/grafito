import { randomBytes } from "node:crypto";
import type { Level } from "@/domain/classification";
import { mailboxOf, parseEmail } from "@/domain/desk/email";
import {
  checkFields,
  forAnybody,
  type FieldValues,
  type FormField,
} from "@/domain/projects/fields";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { readPolicy } from "@/server/classification";
import { MODULE_OFF, moduleOn } from "@/server/switches";
import { LEVEL, levelIn, ProjectError } from "@/server/projects/access";
import { formFor } from "@/server/projects/forms";
import { addComment } from "@/server/projects/package-parts";
import { tellPeople, tellWork } from "@/server/projects/package-news";
import { sendConfirm } from "./mail-out";
import { mayGoOut, publicUrl, queueMail } from "./outbox";
import { digest, intakeActor, openTicket } from "./tickets";
import { deskAt } from "./place";

/**
 * The pages of who asks, without an account: the form of a queue, the button that confirms an
 * address, and one ticket by its link. Whatever is closed or never was gets the same answer.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Links to confirm that one mailbox gets in a day from a queue: the form is no way to fill somebody's mail. */
const CONFIRMS = 3;
/** And those of one queue in an hour, whoever they are for. */
const CONFIRMS_IN_ALL = 200;
/** What one person writes in their tickets of a project in an hour. */
const ANSWERS = 20;
/** How long the link of a ticket opens it once it is closed. */
const LINK_DAYS = 90;

export const closedDoor = () => new ProjectError("Esta página no existe o ya no está.", "missing");

type Door = { id: string; project_id: string; intake_by: string | null; level: Level };

/** Whether what comes in through a queue may, with who answers for it. */
async function holds(sql: Sql, queue: Door): Promise<string> {
  const by = queue.intake_by;
  if (!(await moduleOn(sql, "mesa")) || !(await deskAt(sql, { projectId: queue.project_id })))
    throw new ProjectError(MODULE_OFF, "missing");
  if (
    !by ||
    !(await readPolicy(sql))[queue.level].publicLink ||
    (await levelIn(sql, by, queue.project_id)) < LEVEL.manage
  )
    throw closedDoor();
  return by;
}

type PortalQueue = Door & {
  name: string;
  intro: string;
  type_id: string;
  portal_fields: string[];
  flow: unknown;
};

async function portalOf(sql: Sql, slug: string): Promise<PortalQueue & { form: FormField[] }> {
  const [queue] = await sql<PortalQueue>`
    select q.id, q.project_id, q.intake_by, p.level, q.name, q.intro, q.type_id, q.portal_fields,
      f.definition as flow
    from desk_queue q join project p on p.id = q.project_id
    join project_type u on u.project_id = q.project_id and u.type_id = q.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where q.slug = ${slug.toLowerCase()} and q.portal and q.state = 'on' and p.archived_at is null
  `;
  if (!queue) throw closedDoor();
  await holds(sql, queue);
  const asked = new Set(queue.portal_fields);
  // Only what whoever manages it chose; what else is required, the team fills in.
  const form = (await formFor(sql, queue.type_id, queue.project_id, queue.flow))
    .filter(({ field }) => forAnybody(field) && asked.has(field.id))
    .map((one) => {
      const { choices, ...options } = one.field.options;
      const live = choices?.filter((choice) => !choice.archived);
      // A condition on what is not asked here would say its name, and could never be met.
      const known = one.shownWhen?.filter((condition) => asked.has(condition.field)) ?? [];
      return {
        ...one,
        field: { ...one.field, options: live ? { ...options, choices: live } : options },
        shownWhen: known.length ? known : null,
        required: one.required && known.length === (one.shownWhen?.length ?? 0),
      };
    });
  return { ...queue, form };
}

/** What the form of a queue asks, and nothing of its project. */
export async function openPortal(
  sql: Sql,
  slug: string,
): Promise<{ name: string; intro: string; form: FormField[] }> {
  const { name, intro, form } = await portalOf(sql, slug);
  return { name, intro, form };
}

export type Asked = {
  name: string;
  email: string;
  title: string;
  description: string;
  fields: Record<string, unknown>;
};
type Payload = Omit<Asked, "email" | "fields"> & { fields: FieldValues };

/**
 * Keep what was asked until its address confirms it. The answer is the same when the address has
 * had too many: it says nothing of who has asked before.
 */
export async function askPortal(sql: Sql, slug: string, asked: Asked): Promise<void> {
  const queue = await portalOf(sql, slug);
  const email = parseEmail(asked.email);
  if (!email)
    throw new ProjectError("Esa dirección de correo no vale.", "invalid", [
      { field: "email", message: "Esa dirección de correo no vale." },
    ]);
  const title = asked.title.replace(/\s+/g, " ").trim();
  if (!title)
    throw new ProjectError("Escribe un asunto.", "invalid", [
      { field: "title", message: "Escribe un asunto." },
    ]);
  const checked = checkFields(queue.form, null, { fields: asked.fields });
  if (checked.problems.length)
    throw new ProjectError("Revisa los campos marcados.", "invalid", checked.problems);
  const payload: Payload = {
    name: asked.name.trim(),
    title,
    description: asked.description.trim(),
    fields: checked.set,
  };
  const token = randomBytes(24).toString("base64url");
  const now = Date.now();
  const kept = await sql.transaction(async (tx) => {
    // One at a time, or several at once would all be under the limit.
    await tx`select pg_advisory_xact_lock(hashtext(${`desk confirm ${queue.id}`}))`;
    return tx`
      insert into desk_confirm (token_hash, queue_id, email, mailbox, payload, created_at)
      select ${digest(token)}, ${queue.id}, ${email}, ${mailboxOf(email)}, ${JSON.stringify(payload)}::jsonb, ${now}::bigint
      where (select count(*) from desk_confirm
          where queue_id = ${queue.id} and mailbox = ${mailboxOf(email)}
          and created_at > ${now - DAY}::bigint) < ${CONFIRMS}
        and (select count(*) from desk_confirm where queue_id = ${queue.id}
          and created_at > ${now - HOUR}::bigint) < ${CONFIRMS_IN_ALL}
      returning token_hash
    `;
  });
  if (!kept.length) return;
  const link = `${publicUrl()}/desk/c/${token}`;
  // Not waited for: how long it takes would say whether one was sent.
  void sendConfirm(sql, { queueId: queue.id, email, link }).catch((error: unknown) =>
    console.error("[desk]", error),
  );
}

type Pending = Door & { email: string; payload: Payload; queue: string };

const pending = (sql: Sql, token: string) => sql<Pending>`
  select q.id, q.project_id, q.intake_by, p.level, q.name as queue, o.email, o.payload
  from desk_confirm o join desk_queue q on q.id = o.queue_id join project p on p.id = q.project_id
  where o.token_hash = ${digest(token)} and o.created_at > ${Date.now() - DAY}::bigint
    and o.payload <> '{}'::jsonb and q.portal and q.state = 'on' and p.archived_at is null
`;

/** What is about to be asked. Programs that read mail open its links: opening it does nothing. */
export async function openConfirm(
  sql: Sql,
  token: string,
): Promise<{ queue: string; title: string }> {
  const [row] = await pending(sql, token);
  if (!row) throw closedDoor();
  await holds(sql, row);
  return { queue: row.queue, title: row.payload.title };
}

/** The request becomes a ticket, once. */
export async function confirmPortal(sql: Sql, token: string): Promise<{ link: string }> {
  const made = await sql.transaction(async (tx) => {
    // Two clicks: the second waits here, and finds it empty. The row stays for its limit.
    await tx`select 1 from desk_confirm where token_hash = ${digest(token)} for update`;
    const [row] = await pending(tx, token);
    if (!row) throw closedDoor();
    const by = await holds(tx, row);
    await tx`update desk_confirm set payload = '{}'::jsonb where token_hash = ${digest(token)}`;
    const ticket = await openTicket(tx, intakeActor(by), {
      ...row.payload,
      queueId: row.id,
      email: row.email,
      channel: "portal",
      verified: true,
    });
    await queueMail(tx, { packageId: ticket.id, kind: "ack" });
    return ticket;
  });
  tellWork(made.projectId, made.id);
  return { link: `/desk/t/${made.token}` };
}

type Opened = Door & {
  package_id: string;
  requester_id: string;
  queue: string;
  code: string;
  number: number;
  title: string;
  category: string | null;
  opened_at: number;
  closed: boolean;
  on: boolean;
  rating: number | null;
};

async function ticketBy(sql: Sql, token: string): Promise<Opened & { by: string }> {
  const [row] = await sql<Opened>`
    select q.id, q.project_id, q.intake_by, p.level, q.name as queue, q.state = 'on' as "on",
      t.package_id, t.requester_id, t.opened_at, t.rating, c.code, w.number,
      coalesce(t.asked_title, w.title) as title, s.category,
      w.closed_at is not null as closed
    from desk_ticket t join desk_queue q on q.id = t.queue_id
    join work_package w on w.id = t.package_id join project p on p.id = w.project_id
    join project_code c on c.project_id = p.id and c.current
    join work_choice s on s.id = w.status_id join desk_requester r on r.id = t.requester_id
    where t.link_hash = ${digest(token)} and w.deleted_at is null and p.archived_at is null
      and r.email is not null
      and (w.closed_at is null or w.closed_at > ${Date.now() - LINK_DAYS * DAY}::bigint)
  `;
  if (!row) throw closedDoor();
  const by = await holds(sql, row);
  if (!(await mayGoOut(sql, row.package_id))) throw closedDoor();
  return { ...row, by };
}

export type PublicTicket = {
  queue: string;
  ref: string;
  title: string;
  category: string | null;
  openedAt: number;
  closed: boolean;
  /** Whether they may still write in it. */
  open: boolean;
  rated: boolean;
  comments: { id: string; body: string; author: string; theirs: boolean; at: number }[];
};

/**
 * A ticket as who asked sees it: what was written for them and what they answered. Its description
 * is not here, for the project may have changed it since; nor anything else of the package.
 */
export async function openByLink(sql: Sql, token: string): Promise<PublicTicket> {
  const row = await ticketBy(sql, token);
  const comments = await sql<{
    id: string;
    body: string;
    author: string;
    theirs: boolean;
    at: number;
  }>`
    select id, body, case when requester_id is null then author_name else '' end as author,
      requester_id is not null as theirs, created_at as at
    from work_comment where package_id = ${row.package_id} and public and deleted_at is null
      and (requester_id is null or requester_id = ${row.requester_id})
    order by created_at desc, id limit 200
  `;
  return {
    queue: row.queue,
    ref: formatRef(row.code, Number(row.number)),
    title: row.title,
    category: row.category,
    openedAt: Number(row.opened_at),
    closed: row.closed,
    open: row.on,
    rated: row.rating !== null,
    comments: comments.map((one) => ({ ...one, at: Number(one.at) })).reverse(),
  };
}

/** Their answer, as a comment that the project reads and that is told as any other. */
export async function answerByLink(sql: Sql, token: string, body: string): Promise<void> {
  const ticket = await ticketBy(sql, token);
  if (!ticket.on) throw closedDoor();
  const actor = intakeActor(ticket.by);
  await sql.transaction(async (tx) => {
    // No row of theirs is held: a new ticket takes it after the project, and this one before.
    await tx`select pg_advisory_xact_lock(hashtext(${`desk answer ${ticket.requester_id}`}))`;
    const [{ n }] = (await tx<{ n: number }>`
      select count(*)::int as n from work_comment where requester_id = ${ticket.requester_id}
        and created_at > ${Date.now() - HOUR}::bigint
    `) as [{ n: number }];
    if (Number(n) >= ANSWERS)
      throw new ProjectError("Has escrito mucho en poco tiempo. Vuelve a intentarlo más tarde.");
    await addComment(tx, actor, ticket.package_id, {
      body,
      replyTo: null,
      public: true,
      requesterId: ticket.requester_id,
    });
  });
  // Nobody here wrote it: nobody is left out of knowing.
  await tellPeople({ sql, actor: { ...actor, id: "" } }, ticket.package_id, "comment");
  tellWork(ticket.project_id, ticket.package_id);
}

/** How it went: once, when it is closed. */
export async function rateByLink(
  sql: Sql,
  token: string,
  { rating, note }: { rating: number; note: string },
): Promise<void> {
  const ticket = await ticketBy(sql, token);
  const [kept] = await sql`
    update desk_ticket set rating = ${rating}, rating_note = ${note.trim()},
      rated_at = ${Date.now()}::bigint
    where package_id = ${ticket.package_id} and rating is null and ${ticket.closed} returning package_id
  `;
  if (!kept) throw new ProjectError("Ya nos lo habías dicho, o la solicitud se ha vuelto a abrir.");
  tellWork(ticket.project_id, ticket.package_id);
}
