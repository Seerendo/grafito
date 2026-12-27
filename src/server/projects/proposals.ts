import { createHash, randomUUID } from "node:crypto";
import {
  packagesNamed,
  proposalItems,
  proposalProblem,
  renamed,
  type ProposalItem,
} from "@/domain/projects/proposal";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "./access.ts";
import type { Context } from "./door.ts";
import { tellPeople, tellPlanned, tellWork } from "./package-news.ts";
import {
  changePackage,
  createPackage,
  holdLinks,
  holdTree,
  missingPackage,
  packageId,
  packagesById,
  requirePerson,
  type PackagePatch,
} from "./packages.ts";
import { changePlan, type Place, type PlanAsk, type PlanPreview } from "./planning.ts";

/**
 * Plans that somebody's assistant proposes. Keeping one changes nothing. Whoever applies it does so
 * as themselves: what they see before is the change itself, made and undone, and it is only written
 * if it still says the same.
 */

/** How many may wait in a project. */
const OPEN = 30;

const wrong = (message: string) => new ProjectError(message);

export async function propose(
  sql: Sql,
  actor: Actor,
  projectId: string,
  ask: { title: string; reason: string; items: unknown },
  /** Fails for a package that whoever asks may not name: an assistant, what it may not read. */
  check: (id: string) => Promise<unknown>,
): Promise<{ id: string }> {
  await requireLevel(sql, actor.id, projectId, LEVEL.work);
  const read = proposalItems.safeParse(ask.items);
  const refused = (field: string, message: string) =>
    new ProjectError("Revisa los campos marcados.", "invalid", [{ field, message }]);
  // Counted from 1, as whoever reads it counts them.
  if (!read.success) {
    const [at, ...rest] = read.error.issues[0]!.path;
    throw refused(
      ["items", ...(typeof at === "number" ? [at + 1] : []), ...rest].join("."),
      "No es válido.",
    );
  }
  const problem = proposalProblem(read.data);
  if (problem) throw refused(`items.${problem.at + 1}`, problem.message);
  const title = ask.title.replaceAll("\0", "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) throw wrong("Escribe un título.");
  const by = new Map<string, string>();
  for (const name of packagesNamed(read.data)) {
    const id = await packageId(sql, name);
    await check(id);
    const one = (await packagesById(sql, actor.id, [id])).get(id);
    if (one?.projectId !== projectId) throw missingPackage();
    by.set(name, id);
  }
  for (const item of read.data) {
    if (item.do === "link") continue;
    for (const who of [item.assignee, item.responsible])
      if (who) await requirePerson(sql, projectId, who);
    // Its id from now, so that what is seen before and what is written are the same.
    if (item.do === "create") by.set(item.key, randomUUID());
  }
  const id = randomUUID();
  await sql.transaction(async (tx) => {
    await holdOpenProject(tx, projectId);
    await requireLevel(tx, actor.id, projectId, LEVEL.work);
    const [open] = await tx<{ n: number }>`
      select count(*)::int as n from work_proposal where project_id = ${projectId} and state = 'open'
    `;
    if (Number(open!.n) >= OPEN)
      throw wrong("El proyecto tiene demasiadas propuestas sin mirar: decide antes sobre alguna.");
    await tx`
      insert into work_proposal (id, project_id, title, reason, items, author_id, author_name, created_at)
      values (${id}, ${projectId}, ${title}, ${ask.reason.replaceAll("\0", "").trim().slice(0, 5000)},
        ${JSON.stringify(renamed(read.data, by))}::jsonb, ${actor.id}, ${actor.name},
        ${Date.now()}::bigint)
    `;
  });
  tellWork(projectId, null);
  return { id };
}

export type Proposal = {
  id: string;
  title: string;
  reason: string;
  by: string;
  at: number;
  state: "open" | "applied" | "discarded";
  decidedBy: string;
  decidedAt: number | null;
  size: number;
};
/** Of these packages, those that are there and this person may not see: nor what is proposed for them. */
async function hiddenFor(sql: Sql, actor: Actor, ids: readonly string[]): Promise<Set<string>> {
  const there = await sql<{ id: string }>`
    select id from work_package where deleted_at is null
      and id = any(string_to_array(${[...new Set(ids)].join("\n")}, E'\\n'))
  `;
  const all = there.map((row) => row.id);
  const seen = await packagesById(sql, actor.id, all);
  return new Set(all.filter((id) => !seen.has(id)));
}

/** Those that wait and the last ones decided, for who works in the project. */
export async function readProposals(
  sql: Sql,
  actor: Actor,
  projectId: string,
): Promise<Proposal[]> {
  await requireLevel(sql, actor.id, projectId, LEVEL.work);
  const rows = await sql<Proposal & { items: ProposalItem[] }>`
    select id, title, items, reason, author_name as by, created_at as at, state, decided_name as "decidedBy",
      decided_at as "decidedAt", jsonb_array_length(items) as size
    from work_proposal where project_id = ${projectId}
    order by state <> 'open', created_at desc limit ${OPEN + 20}
  `;
  const hidden = await hiddenFor(
    sql,
    actor,
    rows.flatMap((row) => packagesNamed(row.items)),
  );
  const seen = rows.filter((row) => !packagesNamed(row.items).some((id) => hidden.has(id)));
  return seen.map(({ items: _, ...row }) => ({
    ...row,
    at: Number(row.at),
    decidedAt: row.decidedAt === null ? null : Number(row.decidedAt),
    size: Number(row.size),
  }));
}

export type Shown = {
  do: ProposalItem["do"];
  /** The package it is about, or the one that waits; null if who looks may not see it. */
  title: string | null;
  ref: string;
  /** Of a link: the one it waits for. */
  other?: { title: string | null; ref: string };
  /** What it is left with, by field. */
  sets: { field: string; value: string }[];
};
export type ProposalEffects = {
  items: Shown[];
  /** What the plan moves besides. */
  moves: PlanPreview | null;
  /** Why it cannot be applied as it is, and at which item. */
  problem: { at: number | null; message: string } | null;
  fingerprint: string;
};

class Undone extends Error {}

const DATES: PlanAsk = {
  items: [],
  link: [],
  unlink: [],
  from: null,
  free: false,
  replan: false,
  accept: null,
  simulate: false,
};

/** Where a package that is there is left: with the plan placing it, it is not a date to be written. */
const placeOf = (item: Extract<ProposalItem, { do: "change" }>): Place | undefined =>
  item.start || item.end
    ? { ...(item.start && { start: item.start }), ...(item.end && { finish: item.end }) }
    : undefined;

/** Dates, duration and effort: what the plan has to be asked for. */
function planPart(item: Exclude<ProposalItem, { do: "link" }>): PackagePatch {
  return {
    ...(item.start !== undefined && { startDate: item.start }),
    ...(item.end !== undefined && { endDate: item.end }),
    ...(item.deadline !== undefined && { deadline: item.deadline }),
    ...(item.hours !== undefined && { estimatedMinutes: Math.round(item.hours * 60) }),
    ...(item.days !== undefined && {
      scheduleMode: "auto" as const,
      durationFrom: "fixed" as const,
      durationDays: item.days,
    }),
  };
}
function ownPart(item: Exclude<ProposalItem, { do: "link" }>): PackagePatch {
  return {
    ...(item.assignee !== undefined && { assigneeId: item.assignee }),
    ...(item.responsible !== undefined && { responsibleId: item.responsible }),
    ...(item.parent !== undefined && { parentId: item.parent }),
  };
}

type Done = { made: string[]; changed: string[]; moved: string[] };
type Run = Done & { moves: PlanPreview | null; at: number | null };

/** All of it, inside a transaction. With no `accept`, what the plan answers is only looked at. */
async function run(
  tx: Sql,
  actor: Actor,
  projectId: string,
  items: readonly ProposalItem[],
  accept: string | null,
  /** Where it is, for what goes wrong. */
  where: { at: number | null },
): Promise<Run> {
  // Everything it may hold, in the order of all.
  if (items.some((item) => item.do === "link" || item.parent !== undefined)) await holdLinks(tx);
  await holdTree(tx, projectId);
  const [made, changed]: [string[], string[]] = [[], []];
  const versions = new Map<string, number>();
  const dated: PlanAsk["items"] = [];
  for (const [index, item] of items.entries()) {
    where.at = index;
    if (item.do === "create") {
      await createPackage(tx, actor, {
        projectId,
        id: item.key,
        typeId: item.type,
        title: item.title,
        description: item.description,
        ...ownPart(item),
        ...planPart(item),
      });
      made.push(item.key);
    }
    if (item.do !== "change") continue;
    const [now] = await tx<{ version: number }>`
      select version from work_package where id = ${item.package} and project_id = ${projectId}
    `;
    if (!now) throw missingPackage();
    versions.set(item.package, now.version);
    const own = ownPart(item);
    if (Object.keys(own).length) {
      const done = await changePackage(tx, actor, item.package, now.version, own);
      versions.set(item.package, done.version);
      if (done.changes.length) changed.push(item.package);
    }
    const place = placeOf(item);
    const plan = planPart({
      ...item,
      start: item.start ? undefined : item.start,
      end: item.end ? undefined : item.end,
    });
    if (place || Object.keys(plan).length)
      dated.push({ id: item.package, version: versions.get(item.package)!, patch: plan, place });
  }
  where.at = null;
  const link = items.flatMap((item) =>
    item.do === "link"
      ? [
          {
            from: item.from,
            to: item.to,
            type: "FS" as const,
            lag: item.lag,
            lagUnit: "working" as const,
          },
        ]
      : [],
  );
  const plans =
    link.length || dated.length || items.some((item) => item.do === "create" && item.days);
  if (!plans) return { made, changed, moved: [], moves: null, at: null };
  // Two of the same package are one change.
  const once = new Map<string, PlanAsk["items"][number]>();
  for (const one of dated) {
    const before = once.get(one.id);
    once.set(
      one.id,
      before
        ? {
            ...one,
            patch: { ...before.patch, ...one.patch },
            place: before.place || one.place ? { ...before.place, ...one.place } : undefined,
          }
        : one,
    );
  }
  const planned = await changePlan(tx, actor, projectId, {
    ...DATES,
    items: [...once.values()],
    link,
    accept,
  });
  if (planned.state === "preview")
    return { made, changed, moved: [], moves: planned.preview, at: null };
  return {
    made,
    changed: [...changed, ...planned.changed],
    moved: planned.moved,
    moves: null,
    at: null,
  };
}

async function proposalFor(sql: Sql, actor: Actor, id: string, hold = false) {
  const [row] = await sql.query<{
    project_id: string;
    title: string;
    items: ProposalItem[];
    state: Proposal["state"];
    author_id: string | null;
  }>(
    `select project_id, title, items, state, author_id from work_proposal where id = $1 ${hold ? "for update" : ""}`,
    [id],
  );
  const gone = new ProjectError("Esa propuesta ya no está.", "missing");
  if (!row) throw gone;
  try {
    await requireLevel(sql, actor.id, row.project_id, LEVEL.work);
  } catch {
    throw gone;
  }
  if ((await hiddenFor(sql, actor, packagesNamed(row.items))).size) throw gone;
  return row;
}

/** The items, and how the packages they name are now. */
async function asItIs(sql: Sql, items: readonly ProposalItem[]): Promise<string> {
  const rows = await sql<{ id: string; version: number }>`
    select id, version from work_package where id = any(string_to_array(
      ${packagesNamed(items).join("\n")}, E'\\n')) order by id
  `;
  return JSON.stringify([items, rows.map((row) => [row.id, Number(row.version)])]);
}
/** What was seen: that, and what the plan moves. */
const print = (was: string, moves: PlanPreview | null) =>
  createHash("sha256")
    .update(JSON.stringify([was, moves?.fingerprint ?? null]))
    .digest("hex")
    .slice(0, 32);

/** What applying it would do now, for who looks: it is done, looked at and undone. */
export async function lookAtProposal(sql: Sql, actor: Actor, id: string): Promise<ProposalEffects> {
  const { project_id: projectId, items } = await proposalFor(sql, actor, id);
  const where: { at: number | null } = { at: null };
  let moves: PlanPreview | null = null;
  let problem: ProposalEffects["problem"] = null;
  let was = "";
  try {
    await sql.transaction(async (tx) => {
      await holdOpenProject(tx, projectId);
      was = await asItIs(tx, items);
      moves = (await run(tx, actor, projectId, items, null, where)).moves;
      throw new Undone();
    });
  } catch (error) {
    if (error instanceof ProjectError)
      problem = { at: where.at, message: error.fields[0]?.message ?? error.message };
    else if (!(error instanceof Undone)) throw error;
  }
  return {
    items: await shown(sql, actor, items),
    moves,
    problem,
    fingerprint: print(was, moves),
  };
}

/** Each item in words, with the names of what who looks may see. */
async function shown(sql: Sql, actor: Actor, items: readonly ProposalItem[]): Promise<Shown[]> {
  const there = await packagesById(sql, actor.id, packagesNamed(items));
  const made = new Map(
    items.flatMap((item) => (item.do === "create" ? [[item.key, item.title] as const] : [])),
  );
  const people = items.flatMap((item) =>
    item.do === "link" ? [] : [item.assignee, item.responsible],
  );
  const names = new Map(
    (
      await sql<{ id: string; name: string }>`
        select id, name from "user" where id = any(string_to_array(
          ${people.filter(Boolean).join("\n")}, E'\\n'))
      `
    ).map((row) => [row.id, row.name]),
  );
  const types = new Map(
    (await sql<{ id: string; name: string }>`select id, name from work_type`).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const called = (id: string) => {
    const one = there.get(id);
    return one ? { title: one.title, ref: one.ref } : { title: made.get(id) ?? null, ref: "" };
  };
  return items.map((item): Shown => {
    if (item.do === "link")
      return {
        do: "link",
        ...called(item.to),
        other: called(item.from),
        sets: item.lag ? [{ field: "lag", value: String(item.lag) }] : [],
      };
    const sets: Shown["sets"] = [];
    const set = (field: string, value: string | number | null | undefined) =>
      value === undefined ? null : sets.push({ field, value: value === null ? "" : String(value) });
    if (item.do === "create") set("typeId", types.get(item.type) ?? item.type);
    const parent = item.parent ? called(item.parent) : null;
    set(
      "parentId",
      item.parent === undefined ? undefined : parent ? parent.ref || parent.title || "—" : null,
    );
    set("assigneeId", item.assignee && (names.get(item.assignee) ?? "—"));
    set("responsibleId", item.responsible && (names.get(item.responsible) ?? "—"));
    set("startDate", item.start);
    set("endDate", item.end);
    set("deadline", item.deadline);
    set("durationDays", item.days);
    set("estimatedMinutes", item.hours);
    return {
      do: item.do,
      ...(item.do === "create" ? { title: item.title, ref: "" } : called(item.package)),
      sets,
    };
  });
}

/** All of it or nothing, as whoever applies it and only if it is still what they saw. */
export async function applyProposal(
  context: Context,
  id: string,
  accept: string,
): Promise<{ made: number; changed: number; moved: number }> {
  const { sql, actor } = context;
  const seen = await lookAtProposal(sql, actor, id);
  if (seen.problem) throw wrong(seen.problem.message);
  if (seen.fingerprint !== accept)
    throw new ProjectError("Algo cambió mientras lo mirabas: míralo otra vez.", "conflict");
  if (seen.moves && !seen.moves.may)
    throw new ProjectError(
      "Esto mueve paquetes de otros: lo acepta quien dirige el proyecto.",
      "forbidden",
    );
  const { done, projectId, given } = await sql.transaction(async (tx) => {
    const [place] = await tx<{ project_id: string }>`
      select project_id from work_proposal where id = ${id}
    `;
    if (place) await holdOpenProject(tx, place.project_id);
    const { project_id: projectId, items, state, title } = await proposalFor(tx, actor, id, true);
    if (state !== "open")
      throw new ProjectError("Alguien ya decidió sobre esta propuesta.", "conflict");
    // With the project held nobody changes them from here on.
    if (print(await asItIs(tx, items), seen.moves) !== accept)
      throw new ProjectError("Algo cambió mientras lo mirabas: míralo otra vez.", "conflict");
    const done = await run(tx, actor, projectId, items, seen.moves?.fingerprint ?? null, {
      at: null,
    });
    if (done.moves)
      throw new ProjectError("Algo cambió mientras lo mirabas: míralo otra vez.", "conflict");
    await decide(tx, actor, id, "applied");
    await writeChange(tx, projectId, actor, "proposal-applied", [{ field: "name", to: title }]);
    // Only who is given something in it.
    const given = items.flatMap((item) =>
      item.do === "link"
        ? []
        : [
            {
              id: item.do === "create" ? item.key : item.package,
              people: [item.assignee ?? null, item.responsible ?? null],
            },
          ],
    );
    return { done, projectId, given };
  });
  tellWork(projectId, null);
  for (const { id: packageId, people } of given)
    if (people.some(Boolean)) await tellPeople(context, packageId, "assigned", people);
  await tellPlanned(context, projectId, done.moved);
  return {
    made: done.made.length,
    changed: new Set(done.changed).size,
    moved: done.moved.length,
  };
}

const decide = (tx: Sql, actor: Actor, id: string, state: "applied" | "discarded") => tx`
  update work_proposal set state = ${state}, decided_by = ${actor.id}, decided_name = ${actor.name},
    decided_at = ${Date.now()}::bigint where id = ${id} and state = 'open' returning id
`;

/** Whoever made it, or who manages the project. */
export async function discardProposal(sql: Sql, actor: Actor, id: string): Promise<void> {
  const row = await proposalFor(sql, actor, id);
  if (row.author_id !== actor.id) await requireLevel(sql, actor.id, row.project_id, LEVEL.manage);
  if (!(await decide(sql, actor, id, "discarded"))[0])
    throw new ProjectError("Alguien ya decidió sobre esta propuesta.", "conflict");
  tellWork(row.project_id, null);
}
