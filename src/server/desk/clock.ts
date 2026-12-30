import { count, withoutPauses, type Clock, type SlaEvent, type Step } from "@/domain/desk/clock";
import type { Sql } from "@/lib/db";
import { claimJob } from "@/server/jobs";
import { holdProject, writeChange } from "@/server/projects/access";
import { hoursOfProject } from "@/server/projects/calendars";
import { tellWork } from "@/server/projects/package-news";

/**
 * The clocks of the tickets. The database says which ones changed (migration 0126) and each one
 * says when it changes by itself, so that nothing goes through all of them. What to do when one
 * runs out is of the rules of the project, which have an event for it.
 */

const HOUR = 3_600_000;
const AT_ONCE = 500;
const TOLD = { id: null, name: "Service Desk", via: "desk" as const };

export async function tendClocks(sql: Sql, now = Date.now()): Promise<void> {
  if (!(await claimJob(sql, "desk-clocks", 30_000, now))) return;
  const due = await sql<{ package_id: string; project_id: string }>`
    select distinct c.package_id, w.project_id from (
      select k.package_id from desk_clock k join work_package t on t.id = k.package_id
      join project p on p.id = t.project_id and module_open_org('mesa', p.org_id)
      where k.look_at <= ${now}::bigint order by k.look_at limit ${AT_ONCE}) c
    join work_package w on w.id = c.package_id
  `;
  for (const one of due) await lookAt(sql, one.package_id, one.project_id, now);
}

type ClockRow = {
  kind: Clock;
  ended: boolean;
  warned_at: number | null;
  breached_at: number | null;
};

/** Work out the clocks of a ticket again, and tell what ran out, once. */
async function lookAt(sql: Sql, id: string, projectId: string, now: number): Promise<void> {
  const told = await sql.transaction(async (tx) => {
    const { archived } = await holdProject(tx, projectId);
    const [ticket] = await tx<{
      queue_id: string;
      pauses: string[];
      priority_id: string | null;
      first_reply_at: number | null;
      closed_at: number | null;
      deleted: boolean;
    }>`
      select t.queue_id, q.sla_pauses as pauses, w.priority_id, t.first_reply_at, w.closed_at,
        w.deleted_at is not null as deleted
      from work_package w join desk_ticket t on t.package_id = w.id
      join desk_queue q on q.id = t.queue_id
      where w.id = ${id} and w.project_id = ${projectId} for update of w
    `;
    if (!ticket) return false;
    const clocks = await tx<ClockRow>`
      select kind, ended, warned_at, breached_at from desk_clock
      where package_id = ${id} and look_at <= ${now}::bigint
    `;
    // What is in the trash waits for nobody; coming back wakes its clocks.
    if (ticket.deleted) {
      await tx`update desk_clock set look_at = null where package_id = ${id}`;
      return false;
    }
    if (archived) {
      await tx`update desk_clock set look_at = ${now + 6 * HOUR}::bigint
        where package_id = ${id} and look_at <= ${now}::bigint`;
      return false;
    }
    const [policy] = await tx<{ first: number | null; solve: number | null }>`
      select first_minutes as first, solve_minutes as solve from desk_sla
      where queue_id = ${ticket.queue_id}
        and (priority_id is null or priority_id = ${ticket.priority_id})
      order by priority_id nulls last limit 1
    `;
    const off = await tx<{ from_at: number; to_at: number | null }>`
      select from_at, to_at from desk_pause order by from_at
    `;
    const states = (
      await tx<{ at: number; status_id: string; closed: boolean }>`
        select at, status_id, closed from desk_state where package_id = ${id} order by id
      `
    ).map((one): Step => ({ at: Number(one.at), statusId: one.status_id, closed: one.closed }));
    const steps = withoutPauses(
      states,
      off.map((one) => ({
        from: Number(one.from_at),
        to: one.to_at === null ? null : Number(one.to_at),
      })),
    );
    const hours = await hoursOfProject(tx, projectId);
    const pauses = new Set(ticket.pauses);
    const events: SlaEvent[] = [];
    for (const clock of clocks) {
      const target = policy?.[clock.kind] ?? null;
      const closedAt = ticket.closed_at === null ? null : Number(ticket.closed_at);
      // Closed without an answer, the first one is not waited for any more.
      const answeredAt = ticket.first_reply_at === null ? closedAt : Number(ticket.first_reply_at);
      const endedAt = clock.kind === "first" ? answeredAt : closedAt;
      const found = target === null ? null : count(hours, steps, pauses, { target, now, endedAt });
      const blind = target !== null && !found;
      const warns = Boolean(found?.warned && !found.breached && clock.warned_at === null);
      const breaches = Boolean(found?.breached && clock.breached_at === null);
      if (warns && endedAt === null) events.push(`${clock.kind}-warned`);
      if (breaches) events.push(`${clock.kind}-breached`);
      // A calendar may change: what runs is looked at now and then all the same.
      const lookAt = found?.running
        ? Math.min(found.nextAt ?? Infinity, now + 6 * HOUR)
        : blind && endedAt === null
          ? now + HOUR
          : null;
      await tx`
        update desk_clock set target = ${target}, used = ${found?.used ?? 0}, at = ${now}::bigint,
          due_at = ${found?.dueAt ?? null}::bigint, running = ${found?.running ?? false},
          ended = ${endedAt !== null}, blind = ${blind},
          warned_at = coalesce(warned_at, ${warns ? now : null}::bigint),
          breached_at = coalesce(breached_at, ${breaches ? now : null}::bigint),
          look_at = ${lookAt}::bigint
        where package_id = ${id} and kind = ${clock.kind}
      `;
    }
    for (const event of events) {
      await writeChange(tx, projectId, TOLD, `sla-${event}`, [], { packageId: id });
      await tx`
        insert into work_event (project_id, package_id, kind, fields, key, at, run_after)
        select ${projectId}, ${id}, 'sla', array[${event}::text], ${`sla:${id}:${event}`},
          ${now}::bigint, ${now}::bigint
        where exists (select 1 from work_rule r
          join work_rule_version v on v.rule_id = r.id and v.number = r.number
          where r.project_id = ${projectId} and r.state = 'on'
            and v.definition -> 'trigger' ->> 'on' = 'sla')
      `;
    }
    return true;
  });
  if (told) tellWork(projectId, id);
}
