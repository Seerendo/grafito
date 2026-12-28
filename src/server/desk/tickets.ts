import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Clock } from "@/domain/desk/clock";
import { parseEmail } from "@/domain/desk/email";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import { encrypt } from "@/server/crypto";
import {
  LEVEL,
  levelIn,
  missing,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "@/server/projects/access";
import { containing } from "@/server/people";
import { createPackage, missingPackage, requireSeen } from "@/server/projects/packages";

/** The tickets of the service desk: the package each one is, and who asks. */

const LISTED = 200;

export type Channel = "mail" | "portal" | "agent";
/** What the history says of who asks: their name is only in desk_requester, where it can be erased. */
export const REQUESTER = "Solicitante";
export const digest = (token: string) => createHash("sha256").update(token).digest("hex");

/** Who does what comes in: with the access of who saved the queue, and not as them. */
export const intakeActor = (by: string): Actor => ({
  id: by,
  name: REQUESTER,
  loginName: "",
  passes: false,
  creates: false,
  configures: false,
  seesLoad: false,
  keepsCalendars: false,
  via: "desk",
});

/** The requester with that address in the project; theirs is the first name that was given. */
export async function requesterOf(
  tx: Sql,
  projectId: string,
  email: string,
  name: string,
): Promise<string> {
  const address = parseEmail(email);
  if (!address) throw new ProjectError("Esa dirección de correo no vale.");
  const [row] = await tx<{ id: string }>`
    insert into desk_requester (id, project_id, email, name, created_at)
    values (${randomUUID()}, ${projectId}, ${address}, ${name.replace(/\s+/g, " ").trim().slice(0, 120)},
      ${Date.now()}::bigint)
    on conflict (project_id, email) do update
      set name = case when desk_requester.name = '' then excluded.name else desk_requester.name end
    returning id
  `;
  return row!.id;
}

export type NewTicket = {
  queueId: string;
  email: string;
  name: string;
  title: string;
  description: string;
  fields?: Record<string, unknown>;
  channel: Channel;
  verified: boolean;
};

/** A request, as a package of the type of its queue. An agent opens it as themselves. */
export async function openTicket(
  sql: Sql,
  actor: Actor,
  input: NewTicket,
): Promise<{ id: string; ref: string; projectId: string; queueId: string; token: string }> {
  return sql.transaction(async (tx) => {
    const [queue] = await tx<{
      project_id: string;
      type_id: string;
      team_id: string | null;
      state: string;
    }>`select project_id, type_id, team_id, state from desk_queue where id = ${input.queueId}`;
    if (!queue || !(await levelIn(tx, actor.id, queue.project_id)))
      throw new ProjectError("Esa cola ya no existe.", "missing");
    if (queue.state !== "on") throw new ProjectError("Esa cola está apagada.");
    const [team] = queue.team_id
      ? await tx`select 1 from project_member m join work_team t on t.id = m.team_id
          where m.project_id = ${queue.project_id} and m.team_id = ${queue.team_id}
            and t.archived_at is null`
      : [];
    const made = await createPackage(tx, actor, {
      projectId: queue.project_id,
      typeId: queue.type_id,
      title: input.title,
      description: input.description,
      lacking: true,
      ...(team ? { teamId: queue.team_id } : {}),
      ...(input.fields ? { fields: input.fields } : {}),
    });
    const requester = await requesterOf(tx, queue.project_id, input.email, input.name);
    const token = randomBytes(24).toString("base64url");
    await tx`
      insert into desk_ticket (package_id, queue_id, requester_id, channel, verified, link_hash,
        link_sealed, opened_at, asked_title)
      values (${made.id}, ${input.queueId}, ${requester}, ${input.channel}, ${input.verified},
        ${digest(token)}, ${encrypt(token)}, ${Date.now()}::bigint, ${input.title})
    `;
    return { ...made, projectId: queue.project_id, queueId: input.queueId, token };
  });
}

export type ReadClock = {
  kind: Clock;
  target: number;
  /** Minutes at the last look; of one that ended, what it took. */
  used: number;
  /** When its time is over, while it runs. */
  dueAt: number | null;
  state: "running" | "paused" | "ended";
  late: boolean;
  /** Nothing says which hours are worked. */
  blind: boolean;
};

async function clocksOf(sql: Sql, packageId: string): Promise<ReadClock[]> {
  const rows = await sql<{
    kind: Clock;
    target: number;
    used: number;
    due_at: number | null;
    running: boolean;
    ended: boolean;
    blind: boolean;
  }>`
    select kind, target, used, due_at, running, ended, blind from desk_clock
    where package_id = ${packageId} and target is not null order by kind
  `;
  return rows.map((row) => {
    const dueAt = row.due_at === null ? null : Number(row.due_at);
    return {
      kind: row.kind,
      target: Number(row.target),
      used: Math.round(Number(row.used)),
      dueAt,
      state: row.ended ? "ended" : row.running ? "running" : "paused",
      late: Number(row.used) > Number(row.target) || (dueAt !== null && dueAt < Date.now()),
      blind: row.blind,
    };
  });
}

export type Ticket = {
  queueId: string;
  queue: string;
  requesterId: string;
  requester: string;
  email: string;
  erased: boolean;
  channel: Channel;
  verified: boolean;
  openedAt: number;
  firstReplyAt: number | null;
  rating: number | null;
  ratingNote: string;
  clocks: ReadClock[];
  /** Mails that go or went, the latest first. */
  mails: { kind: string; outcome: string; reason: string; at: number }[];
};

/** What a package has as a ticket, for who sees it; null when it is none. */
export async function ticketOf(sql: Sql, actor: Actor, packageId: string): Promise<Ticket | null> {
  const [row] = await sql<{
    project_id: string;
    queue_id: string | null;
    queue: string;
    requester_id: string;
    requester: string;
    email: string | null;
    channel: Channel;
    verified: boolean;
    opened_at: number;
    first_reply_at: number | null;
    rating: number | null;
    rating_note: string;
  }>`
    select w.project_id, t.queue_id, q.name as queue, r.id as requester_id,
      r.name as requester, r.email, t.channel, t.verified, t.opened_at, t.first_reply_at, t.rating,
      t.rating_note
    from work_package w left join desk_ticket t on t.package_id = w.id
    left join desk_queue q on q.id = t.queue_id left join desk_requester r on r.id = t.requester_id
    where w.id = ${packageId}
  `;
  if (!row || !(await levelIn(sql, actor.id, row.project_id))) throw missingPackage();
  await requireSeen(sql, actor, { id: packageId });
  if (!row.queue_id) return null;
  const mails = await sql<{ kind: string; outcome: string; reason: string; at: number }>`
    select kind, outcome, reason, at from desk_mail
    where package_id = ${packageId} and direction = 'out' order by at desc limit 20
  `;
  return {
    queueId: row.queue_id,
    queue: row.queue,
    requesterId: row.requester_id,
    requester: row.requester,
    email: row.email ?? "",
    erased: row.email === null,
    channel: row.channel,
    verified: row.verified,
    openedAt: Number(row.opened_at),
    firstReplyAt: row.first_reply_at === null ? null : Number(row.first_reply_at),
    rating: row.rating,
    ratingNote: row.rating_note,
    clocks: await clocksOf(sql, packageId),
    mails: mails.map((one) => ({ ...one, at: Number(one.at) })),
  };
}

/**
 * Forget who asked: their address and their name go for good from all their tickets of the
 * project, whose work stays. Nothing more is sent to them, and their links open nothing.
 */
export async function eraseRequester(
  sql: Sql,
  actor: Actor,
  projectId: string,
  requesterId: string,
): Promise<void> {
  await sql.transaction(async (tx) => {
    await requireLevel(tx, actor.id, projectId, LEVEL.manage);
    const [who] = await tx<{ email: string }>`
      select email from desk_requester
      where id = ${requesterId} and project_id = ${projectId} and email is not null for update
    `;
    if (!who) throw missing();
    await tx`
      update desk_requester set email = null, name = ''
      where id = ${requesterId} and project_id = ${projectId} and email is not null
    `;
    // What they asked and never confirmed.
    await tx`
      delete from desk_confirm where email = ${who.email}
        and queue_id in (select id from desk_queue where project_id = ${projectId})
    `;
    // A new link that nobody has.
    await tx`
      update desk_ticket set link_hash = 'erased ' || package_id, link_sealed = '', rating_note = ''
      where requester_id = ${requesterId}
    `;
    await tx`
      update desk_mail set outcome = case when outcome = 'waiting' then 'failed' else outcome end,
        reason = '', next_at = null
      where direction = 'out' and package_id in (
        select package_id from desk_ticket where requester_id = ${requesterId})
    `;
    await writeChange(tx, projectId, actor, "requester-erased");
  });
}

export type ListedTicket = {
  id: string;
  ref: string;
  title: string;
  state: string;
  closed: boolean;
  assignee: string;
  requester: string;
  queueId: string;
  openedAt: number;
  answered: boolean;
  /** Which clock is over first, and when; `late`, that one already is. */
  dueAt: number | null;
  late: boolean;
};

/** The tickets of a project, the latest first; those that still wait for a first answer ahead. */
export async function listTickets(
  sql: Sql,
  actor: Actor,
  ask: { projectId: string; queueId: string | null; closed: boolean; query: string },
): Promise<{ tickets: ListedTicket[]; more: boolean }> {
  if (!(await levelIn(sql, actor.id, ask.projectId))) throw missing();
  const like = containing(ask.query.trim());
  const rows = await sql<
    Omit<ListedTicket, "ref" | "openedAt"> & { code: string; number: number; openedAt: number }
  >`
    select w.id, c.code, w.number, w.title, s.name as state, w.closed_at is not null as closed,
      coalesce(a.name, '') as assignee, coalesce(nullif(r.name, ''), r.email, '') as requester,
      t.queue_id as "queueId", t.opened_at as "openedAt", t.first_reply_at is not null as answered,
      k.due_at as "dueAt", coalesce(k.late, false) as late
    from desk_ticket t join work_package w on w.id = t.package_id
    join project_code c on c.project_id = w.project_id and c.current
    join work_choice s on s.id = w.status_id join desk_requester r on r.id = t.requester_id
    left join "user" a on a.id = w.assignee_id
    left join lateral (
      select min(due_at) as due_at, bool_or(used > target or due_at < ${Date.now()}::bigint) as late
      from desk_clock where package_id = w.id and target is not null and not ended) k on true
    where w.project_id = ${ask.projectId} and w.deleted_at is null
      and (w.closed_at is not null) = ${ask.closed}
      and (${ask.queueId}::text is null or t.queue_id = ${ask.queueId})
      and (${ask.query.trim()} = '' or lower(w.title) like ${like} or lower(r.name) like ${like}
        or r.email like ${like} or lower(c.code || '-' || lpad(w.number::text, 4, '0')) like ${like})
      and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${actor.id})))
        or work_reserved_for(w.id, ${actor.id}))
    order by (t.first_reply_at is not null or w.closed_at is not null), t.opened_at desc, w.id
    limit ${LISTED + 1}
  `;
  return {
    tickets: rows.slice(0, LISTED).map(({ code, number, ...row }) => ({
      ...row,
      ref: formatRef(code, Number(number)),
      openedAt: Number(row.openedAt),
      dueAt: row.dueAt === null ? null : Number(row.dueAt),
    })),
    more: rows.length > LISTED,
  };
}
