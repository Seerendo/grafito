import { checkTransition, countVotes, mayVote } from "@/domain/projects/flow";
import { roleIn, type PersonRole } from "@/domain/projects/package";
import type { Sql } from "@/lib/db";
import { viewItems } from "../chat-items.ts";
import { LEVEL, levelIn, ProjectError, writeChange, type Actor } from "./access.ts";
import {
  applyChange,
  arrival,
  factsFor,
  flowActor,
  flowOf,
  holdPackage,
  longText,
  beenAs,
  placed,
  rolesIn,
  type Held,
} from "./packages.ts";

/**
 * Transitions that others have to approve. The package waits in its state, and any change of it
 * makes the approval void (`voidApproval` in packages.ts). The last vote needed makes the
 * transition, asking for everything again.
 */

type Waiting = {
  id: string;
  transition_id: string;
  flow_id: string;
  flow_number: number;
  package_version: number;
  asked_by: string | null;
  asked_name: string;
  asked_at: number;
};
type Vote = { userId: string; userName: string; approves: boolean; note: string; at: number };

const waitingOf = async (sql: Sql, packageId: string) =>
  (
    await sql<Waiting>`
      select a.id, a.transition_id, a.flow_id, a.flow_number, a.package_version, a.asked_by,
        a.asked_name, a.asked_at
      from work_approval a join work_package w on w.id = a.package_id and w.version = a.package_version
      where a.package_id = ${packageId} and a.state = 'waiting'
    `
  )[0];

const votesOf = (sql: Sql, approvalId: string) => sql<Vote>`
  select user_id as "userId", user_name as "userName", approves, note, at from work_approval_vote
  where approval_id = ${approvalId} order by at, user_id
`;

/** The step it waits for, if the flow in force still has it. */
const stepOf = (row: Held, waiting: Waiting) =>
  row.flow_id === waiting.flow_id && row.flow_number === waiting.flow_number
    ? flowOf(row.flow).transitions.find((item) => item.id === waiting.transition_id)
    : undefined;

/** What waits in a package, as whoever reads it sees it. */
export async function approvalOf(sql: Sql, actor: Actor, row: Held) {
  const waiting = await waitingOf(sql, row.id);
  const step = waiting && stepOf(row, waiting);
  if (!step?.approval) return null;
  const [votes, me] = await Promise.all([votesOf(sql, waiting.id), flowActor(sql, actor, row)]);
  const mine = waiting.asked_by === actor.id;
  return {
    id: waiting.id,
    step: step.name,
    askedBy: waiting.asked_name,
    askedAt: Number(waiting.asked_at),
    needs: step.approval.votes,
    votes: votes.map(({ userName, approves, note, at }) => ({
      name: userName,
      approves,
      note,
      at: Number(at),
    })),
    mayVote: !mine && mayVote(step, me) && !votes.some((vote) => vote.userId === actor.id),
    mayWithdraw: row.mine >= LEVEL.work && (mine || row.mine >= LEVEL.manage),
  };
}

/** Whoever approves has to be able to look at what is given as proof, and it has to be that. */
async function requireEvidence(sql: Sql, actor: Actor, packageId: string): Promise<void> {
  const rows = await sql<{
    kind: "document" | "portfolio";
    owner_id: string;
    doc_id: string;
    changed: boolean;
  }>`
    select kind, owner_id, doc_id,
      stamp <> '' and stamp is distinct from work_stamp(owner_id, doc_id) as changed
    from work_document where package_id = ${packageId} and purpose = 'evidence'
  `;
  if (!rows.length) return;
  const items = rows.map((row) => ({ kind: row.kind, ownerId: row.owner_id, id: row.doc_id }));
  if ((await viewItems(sql, actor.id, items)).includes(null))
    throw new ProjectError(
      "Hay un documento de evidencia que no puedes abrir: pide que lo compartan contigo.",
      "forbidden",
    );
  if (rows.some((row) => row.changed))
    throw new ProjectError(
      "Una evidencia ha cambiado desde que se dio: hay que quitarla y darla otra vez.",
      "conflict",
    );
}

/** Who asked for the last one that ended. */
export async function askerOf(sql: Sql, packageId: string): Promise<string | null> {
  const [row] = await sql<{ asked_by: string | null }>`
    select asked_by from work_approval where package_id = ${packageId} and state <> 'waiting'
    order by ended_at desc nulls last limit 1
  `;
  return row?.asked_by ?? null;
}

export type Voted = {
  projectId: string;
  version: number; /** `void`: with the votes given, it could no longer be done. */
  ended: "approved" | "rejected" | "void" | null;
};

export function vote(
  sql: Sql,
  actor: Actor,
  packageId: string,
  ask: { approvalId: string; approves: boolean; note: string },
): Promise<Voted> {
  const note = longText(ask.note);
  if (!ask.approves && !note) throw new ProjectError("Di por qué lo rechazas.");
  return sql.transaction(async (tx) => {
    // The last vote makes the step, which is part of the plan.
    const row = await holdPackage(tx, actor, packageId, LEVEL.work, { tree: true, right: "sees" });
    const waiting = await waitingOf(tx, packageId);
    const step = waiting && stepOf(row, waiting);
    if (!step?.approval || waiting.id !== ask.approvalId)
      throw new ProjectError("Eso ya no espera aprobación: mira cómo está ahora.", "conflict");
    if (waiting.asked_by === actor.id)
      throw new ProjectError("Quien pide una aprobación no la da.", "forbidden");
    if (!mayVote(step, await flowActor(tx, actor, row)))
      throw new ProjectError("No puedes aprobar esto.", "forbidden");
    if (ask.approves) await requireEvidence(tx, actor, packageId);
    const now = Date.now();
    const written = await tx`
      insert into work_approval_vote (approval_id, user_id, user_name, approves, note, at)
      values (${waiting.id}, ${actor.id}, ${actor.name}, ${ask.approves}, ${note}, ${now}::bigint)
      on conflict do nothing returning user_id
    `;
    if (!written[0]) throw new ProjectError("Ya votaste.", "conflict");
    const { state } = countVotes(step.approval, await votesOf(tx, waiting.id));
    const ended = state === "waiting" ? null : state;
    const tell = (kind: string) =>
      writeChange(
        tx,
        row.project_id,
        actor,
        kind,
        [{ field: "transition", to: step.name }, ...(note ? [{ field: "note", to: note }] : [])],
        { packageId },
      );
    await tell(ask.approves ? "approval-yes" : "approval-no");
    if (!ended) return { projectId: row.project_id, version: row.version, ended };
    const end = (state: string) => tx`
      update work_approval set state = ${state}, ended_at = ${now}::bigint where id = ${waiting.id}
    `;
    if (ended === "rejected") {
      await end(ended);
      return { projectId: row.project_id, version: row.version, ended };
    }
    // Everything again: whoever asked for it may have lost the role since, or a subtask reopened.
    const asker = { id: waiting.asked_by ?? "" };
    const level = await levelIn(tx, asker.id, row.project_id);
    const outcome = checkTransition(
      flowOf(row.flow),
      step.id,
      row.status_id,
      await flowActor(tx, asker, { ...row, mine: level }),
      // The comment it asks for was written when it was asked.
      await factsFor(tx, row, {}, "."),
    );
    if (outcome.kind !== "ready") {
      // Left waiting, it would stop every other step for ever.
      await end("void");
      await tell("approval-void");
      return { projectId: row.project_id, version: row.version, ended: "void" };
    }
    await end(ended);
    const { to: place, patch } = await arrival(tx, row, outcome.to, {});
    const done = await applyChange(tx, actor, row, row.version, patch, { id: step.id, to: place });
    return { projectId: row.project_id, version: done.version, ended };
  });
}

/** Stop waiting: whoever asked for it, or who manages the project. */
export function withdraw(
  sql: Sql,
  actor: Actor,
  packageId: string,
  approvalId: string,
): Promise<{ projectId: string }> {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, packageId, LEVEL.work, { right: "sees" });
    const waiting = await waitingOf(tx, packageId);
    if (waiting?.id !== approvalId)
      throw new ProjectError("Eso ya no espera aprobación: mira cómo está ahora.", "conflict");
    if (waiting.asked_by !== actor.id && row.mine < LEVEL.manage)
      throw new ProjectError("Tu papel en el proyecto no lo permite.", "forbidden");
    await tx`
      update work_approval set state = 'void', ended_at = ${Date.now()}::bigint where id = ${approvalId}
    `;
    await writeChange(tx, row.project_id, actor, "approval-withdrawn", [], { packageId });
    return { projectId: row.project_id };
  });
}

/**
 * Who may give a vote: to tell them that something waits. No more than a hundred. If anybody who
 * works in it may, those who run it are told.
 */
export async function votersOf(sql: Sql, packageId: string): Promise<string[]> {
  const [row] = await sql<Held>`
    select w.*, u.flow_id, u.flow_number, f.definition as flow from work_package w
    join project_type u on u.project_id = w.project_id and u.type_id = w.type_id
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where w.id = ${packageId}
  `;
  const waiting = row && (await waitingOf(sql, packageId));
  const step = waiting && stepOf(row, waiting);
  if (!step?.approval) return [];
  const { roles, people: asked } = step.approval;
  const open = !roles.length && !asked.length;
  const people = await sql<{ id: string }>`
    with recursive given as (
      select m.user_id, m.team_id, m.org_id from project_member m join project_role r on r.id = m.role_id
      where m.project_id = ${row.project_id} and case when ${open}::boolean then r.level = 3
        else m.role_id = any(string_to_array(${roles.join("\n")}, E'\\n')) end
    ), under(id) as (
      select org_id from given where org_id is not null
      union
      select o.id from app_org o join under on under.id = o.parent_id
    )
    select x.id from (
      select user_id as id from given where user_id is not null
      union
      select t.user_id from given g join work_team_member t on t.team_id = g.team_id
      union
      select o.user_id from app_org_member o join under on under.id = o.org_id
      union
      select unnest(array[${row.author_id}, ${row.assignee_id}, ${row.responsible_id}]::text[])
      union
      select user_id from work_person where package_id = ${packageId} and role <> 'watcher'
    ) x where x.id is not null and x.id is distinct from ${waiting.asked_by} limit 1000
  `;
  const may: string[] = [];
  for (const { id } of people) {
    if (may.length >= 100) break;
    const [seen] = await sql<{ yes: boolean }>`
      select work_seen(${packageId}, ${id}) as yes
    `;
    if (!seen?.yes) continue;
    const mine = await levelIn(sql, id, row.project_id);
    if (mayVote(step, await flowActor(sql, { id }, { ...row, mine }))) may.push(id);
  }
  return may;
}

/** The packages with something waiting that this person may approve, in all that was given to them. */
export async function approvableBy(sql: Sql, personId: string): Promise<string[]> {
  const rows = await sql<
    Pick<Held, "id" | "project_id" | "author_id" | "assignee_id" | "responsible_id" | "flow"> & {
      level: number;
      transition_id: string;
      parts: PersonRole[];
      been: string[];
    }
  >`
    select w.id, w.project_id, w.author_id, w.assignee_id, w.responsible_id, r.level, a.transition_id,
      f.definition as flow,
      array(select x.role from work_person x where x.package_id = w.id and x.user_id = ${personId}) as parts,
      array(select distinct c.value ->> 'field' from work_change e, jsonb_array_elements(e.changes) c
        where e.package_id = w.id and c.value ->> 'field' in ('assigneeId', 'responsibleId')
          and ${personId} in (c.value ->> 'from', c.value ->> 'to')) as been
    from work_approval a
    join work_package w on w.id = a.package_id and w.version = a.package_version and w.deleted_at is null
    join project_access(${personId}, false) r on r.project_id = w.project_id
    join project p on p.id = w.project_id and p.archived_at is null
    join project_type u on u.project_id = w.project_id and u.type_id = w.type_id
      and u.flow_id = a.flow_id and u.flow_number = a.flow_number
    join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
    where a.state = 'waiting' and a.asked_by is distinct from ${personId}
      and not exists (select 1 from work_approval_vote v
        where v.approval_id = a.id and v.user_id = ${personId})
      and ((not w.reserved and (w.project_id, w.type_id) not in (select project_id, type_id from work_types_shut(${personId})))
        or work_reserved_for(w.id, ${personId}))
    order by a.asked_at limit 1000
  `;
  const roles = new Map(
    await Promise.all(
      [...new Set(rows.map((row) => row.project_id))].map(
        async (id) => [id, await rolesIn(sql, personId, id)] as const,
      ),
    ),
  );
  return rows
    .filter((row) => {
      const step = flowOf(row.flow).transitions.find((item) => item.id === row.transition_id);
      const people = row.parts.map((role) => ({ userId: personId, role }));
      return (
        step?.approval &&
        mayVote(step, {
          level: row.level,
          roles: roles.get(row.project_id) ?? [],
          people: roleIn(placed(row, people), personId),
          been: row.been.map(beenAs),
        })
      );
    })
    .map((row) => row.id);
}
