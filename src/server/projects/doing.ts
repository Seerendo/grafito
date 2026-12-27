import type { Sql } from "@/lib/db";
import { LEVEL, ProjectError, type Actor } from "./access.ts";
import { votersOf } from "./approvals.ts";
import { audit, type Context } from "./door.ts";
import { tellFreed, tellPeople, tellWork } from "./package-news.ts";
import {
  changePackage,
  createPackage,
  holdPackage,
  stepsFor,
  transition,
  type Changed,
  type Moved,
  type NewPackage,
  type PackagePatch,
} from "./packages.ts";
import { countWork, type Reader } from "./query.ts";
import { readViews } from "./views.ts";

/**
 * What is done to a package and who is told of it, together: the interface, several at once, a
 * board and REST all do it here.
 */

export async function makeWork(context: Context, input: NewPackage) {
  const made = await createPackage(context.sql, context.actor, input);
  // Sent again with its id: it was told the first time.
  if (made.again) return made;
  tellWork(input.projectId, made.id, 1);
  await tellPeople(context, made.id, "assigned", [input.assigneeId, input.responsibleId]);
  return made;
}

export async function updateWork(
  context: Context,
  id: string,
  version: number,
  patch: PackagePatch,
): Promise<Changed> {
  const done = await changePackage(context.sql, context.actor, id, version, patch);
  await updated(context, done);
  return done;
}

const DATES = new Set(["startDate", "endDate", "deadline"]);
/** Who has it to do. */
async function holdersOf(sql: Sql, id: string): Promise<(string | null)[]> {
  const [row] = await sql<{ assignee_id: string | null; responsible_id: string | null }>`
    select assignee_id, responsible_id from work_package where id = ${id}
  `;
  return row ? [row.assignee_id, row.responsible_id] : [];
}

async function updated(context: Context, done: Changed): Promise<void> {
  if (done.changes.length) tellWork(done.projectId, done.id, done.version);
  await tellPeople(
    context,
    done.id,
    "assigned",
    done.changes
      .filter(({ field }) => field === "assigneeId" || field === "responsibleId")
      .map(({ to }) => to as string | null),
  );
  if (done.changes.some(({ field }) => DATES.has(field)))
    await tellPeople(context, done.id, "dates", await holdersOf(context.sql, done.id));
  if (done.changes.some(({ field }) => field === "classification"))
    await audit(context, done.id, "Cambia la clasificación de un paquete");
  const reserved = done.changes.find(({ field }) => field === "reserved");
  if (reserved)
    await audit(context, done.id, reserved.to ? "Reserva un paquete" : "Abre un paquete reservado");
}

export type StepAsk = {
  transition: string;
  version: number;
  comment: string;
  patch: PackagePatch;
};
export async function stepWork(context: Context, id: string, ask: StepAsk): Promise<Moved> {
  const done = await transition(context.sql, context.actor, id, ask);
  await stepped(context, done);
  return done;
}

/** Of a step that was made; or, if it waits, those who can approve it. */
export async function stepped(context: Context, done: Moved): Promise<void> {
  tellWork(done.projectId, done.id, done.version);
  if (done.waiting)
    await tellPeople(context, done.id, "approval", await votersOf(context.sql, done.id));
  else {
    await tellPeople(context, done.id, "state");
    await tellFreed(context, done.id);
  }
}

// ── Several at once ──────────────────────────────────────────────────────────

export type Item = { id: string; version: number };
export type Refused = { id: string; error: string; code: string };
/** Each one is asked for and written on its own: what cannot be done says why, and the rest is done. */
export async function changeMany(
  context: Context,
  items: readonly Item[],
  what: { patch: PackagePatch } | { status: string },
): Promise<{ done: number; refused: Refused[] }> {
  const refused: Refused[] = [];
  let done = 0;
  for (const { id, version } of new Map(items.map((item) => [item.id, item])).values())
    try {
      if ("patch" in what) await updateWork(context, id, version, what.patch);
      else {
        const step = await stepTo(context, id, what.status);
        if (step)
          await stepWork(context, id, { transition: step, version, comment: "", patch: {} });
      }
      done += 1;
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      const [first] = error.fields;
      refused.push({ id, error: first?.message ?? error.message, code: error.code });
    }
  return { done, refused };
}

/** The transition that takes a package to a state; none when it is there already. */
async function stepTo({ sql, actor }: Context, id: string, status: string): Promise<string | null> {
  const { row, steps } = await possible(sql, actor, id);
  if (row.status_id === status) return null;
  const step = steps.find((item) => item.to.id === status);
  if (!step) throw new ProjectError("Desde su estado no puedes llevarlo a ese.", "forbidden");
  return step.id;
}

/** What somebody may do with a package from where it is: what a board asks before moving it. */
export function possible(sql: Sql, actor: Actor, id: string) {
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id);
    return { row, steps: await stepsFor(tx, actor, row) };
  });
}

// ── A board ──────────────────────────────────────────────────────────────────

/**
 * Put a package between two others of its project. Its place is no part of the package: it leaves
 * no history and does not change its version.
 */
export function placePackage(
  sql: Sql,
  actor: Actor,
  id: string,
  near: { after: string | null; before: string | null },
): Promise<void> {
  if (!near.after && !near.before) return Promise.resolve();
  return sql.transaction(async (tx) => {
    const row = await holdPackage(tx, actor, id, LEVEL.work, { tree: true });
    const placeOf = async (other: string | null) => {
      if (!other) return null;
      const [found] = await tx<{ position: number }>`
        select position from work_package where id = ${other} and project_id = ${row.project_id}
      `;
      if (!found) throw new ProjectError("Eso ya no está ahí: mira otra vez.", "conflict");
      return Number(found.position);
    };
    const between = async () => {
      const [from, to] = [await placeOf(near.after), await placeOf(near.before)];
      if (from === null) return to! - 1;
      if (to === null) return from + 1;
      const middle = from + (to - from) / 2;
      return middle > from && middle < to ? middle : null;
    };
    let place = await between();
    if (place === null) {
      // No room left between them: all of them a whole number apart, as they are now.
      await tx`
        update work_package w set position = n.place from (
          select id, row_number() over (order by position, number) as place
          from work_package where project_id = ${row.project_id}) n
        where w.id = n.id
      `;
      place = await between();
      if (place === null) throw new ProjectError("Eso ya no está ahí: mira otra vez.", "conflict");
    }
    await tx`update work_package set position = ${place}::double precision where id = ${id}`;
  });
}

/** Whether one more fits in a column of a saved board, when its limit is one that is kept. */
export async function requireRoom(
  reader: Reader & { actor: Actor },
  ask: { viewId: string; projectId: string; key: string },
): Promise<void> {
  const view = (await readViews(reader.sql, reader.actor, ask.projectId)).find(
    (item) => item.id === ask.viewId,
  );
  const limit = view?.layout.limits[ask.key];
  if (!view?.layout.group || !limit?.hard) return;
  const count = await countWork(reader, {
    ...view.query,
    where: [...view.query.where, { field: view.layout.group, op: "is", value: ask.key }],
  });
  if (count >= limit.most)
    throw new ProjectError("Esa columna está llena: saca algo antes.", "conflict");
}
