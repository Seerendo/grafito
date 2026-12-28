import { CellError, translate, type Item, type Note } from "@/domain/imports/items";
import type { Field } from "@/domain/projects/fields";
import type { Sql } from "@/lib/db";
import { extensionActive } from "../extensions.ts";
import { claimJob } from "../jobs.ts";
import { ProjectError, type Actor } from "../projects/access.ts";
import { readFields } from "../projects/forms.ts";
import { trashPackage } from "../projects/package-moves.ts";
import { applyChange, createPackage, holdPackage } from "../projects/packages.ts";
import { bringLink } from "../projects/planning.ts";
import { addRelation } from "../projects/package-parts.ts";
import { writeVersion } from "../projects/versions.ts";
import { bringDetail, bringTime, readMore, type LinkData, type TimeData } from "./openproject.ts";
import {
  asItem,
  digestOf,
  externalOf,
  readImport,
  guessImport,
  type ImportRow,
  type RowState,
} from "./store.ts";
import { hereOf, importActor, Later, Paused, settle, Stopped, type Row } from "./write.ts";

/**
 * What writes the imports: a row in each transaction, so that being cut anywhere leaves nothing
 * half done and going on is doing what is left. First every package, and then what ties each one to
 * others. Nothing here is heard by the rules nor told to anybody.
 */

const TURN_MS = 4_000;
const LEASE_MS = 120_000;
const KEPT_MS = 30 * 86_400_000;

export async function tendImports(sql: Sql): Promise<void> {
  if (!(await extensionActive(sql, "proyectos"))) return;
  if (await claimJob(sql, "work-imports", 3_600_000)) await forget(sql);
  const until = Date.now() + TURN_MS;
  while (Date.now() < until) {
    const [row] = await sql<ImportRow>`
      update work_import set lease_until = ${Date.now() + LEASE_MS}::bigint where id = (
        select id from work_import where state in ('reading', 'running', 'undoing')
          and lease_until < ${Date.now()}::bigint
        order by lease_until, created_at limit 1 for update skip locked)
      returning *
    `;
    if (!row) return;
    await turn(sql, row, until);
  }
}

/** What was read is kept a month; a draft nobody goes on with, too, with its key. */
async function forget(sql: Sql): Promise<void> {
  const old = Date.now() - KEPT_MS;
  await sql`
    update work_import set state = 'failed', secret = null, finished_at = ${Date.now()}::bigint,
      problem = 'Nadie siguió con ella en un mes.'
    where state in ('draft', 'paused') and created_at < ${old}::bigint
  `;
  await sql`
    delete from work_import_row where import_id in (
      select id from work_import where finished_at < ${old}::bigint)
  `;
}

async function turn(sql: Sql, claimed: ImportRow, until: number): Promise<void> {
  const { id } = claimed;
  let wait = 0;
  try {
    if (!claimed.created_by) throw new Stopped("Quien la empezó ya no tiene cuenta.");
    const actor = importActor(claimed.created_by, claimed.created_name);
    const row = await readImport(sql, actor, id);
    if (row.state === "reading") {
      while (Date.now() < until)
        if (!(await readMore(sql, actor, row))) {
          await guessImport(sql, actor, id);
          break;
        }
    } else {
      const fields = (await readFields(sql)) as Field[];
      while (Date.now() < until) {
        const page = await due(sql, row);
        if (!page.length) {
          await finish(sql, row);
          break;
        }
        for (const one of page) {
          if (Date.now() >= until) break;
          if (row.state === "undoing") await takeAway(sql, actor, row, one);
          else await bring(sql, actor, row, fields, one);
        }
      }
    }
  } catch (error) {
    if (error instanceof Paused) return;
    if (error instanceof Later) {
      wait = error.waitMs;
      await sql`update work_import set problem = ${error.message} where id = ${id}`;
    } else if (error instanceof Stopped || error instanceof ProjectError) {
      // Their access is gone, the project was archived, or the other server does not want to.
      await sql`
        update work_import set state = case when state = 'reading' then 'failed' else 'paused' end,
          problem = ${error.message} where id = ${id} and state in ('reading', 'running', 'undoing')
      `;
    } else {
      console.error("[imports]", (error as Error).message);
      wait = 60_000;
    }
  } finally {
    await sql`
      update work_import set lease_until = ${wait ? Date.now() + wait : 0}::bigint where id = ${id}
    `;
  }
}

/** What is next: all the packages, then what ties them, then what hangs from them. */
async function due(sql: Sql, row: ImportRow): Promise<Row[]> {
  const states: [string, string][] =
    row.state === "undoing"
      ? [["package", "undo"]]
      : [
          ["package", "waiting"],
          ["package", "made"],
          ["link", "waiting"],
          ["detail", "waiting"],
          ["time", "waiting"],
        ];
  for (const [kind, state] of states) {
    const page = await sql<Row>`
      select n, kind, external_id, data, state from work_import_row
      where import_id = ${row.id} and state = ${state} and kind = ${kind} order by n limit 100
    `;
    if (page.length) return page;
  }
  return [];
}

async function finish(sql: Sql, row: ImportRow): Promise<void> {
  await sql`
    update work_import set state = ${row.state === "undoing" ? "undone" : "done"}, secret = null,
      problem = '', finished_at = ${Date.now()}::bigint
    where id = ${row.id} and state = ${row.state}
  `;
}

/** For a person. One that nobody expected is written down, and does not hold the others. */
function whyNot(error: unknown): Note {
  if (error instanceof CellError) return { message: error.message, vars: error.vars };
  if (error instanceof ProjectError) {
    // With its fields, the sentence only says to look at them.
    const [first] = error.fields;
    if (!first) return { message: error.message };
    const vars = Object.entries(first.vars ?? {}).map(([name, value]) => [name, String(value)]);
    return { message: first.message, vars: Object.fromEntries(vars) };
  }
  console.error("[imports]", (error as Error).message);
  return { message: "No se pudo traer por un fallo inesperado." };
}

/** Whole or nothing, and unheard. What does not fit is told in its row, and the rest goes on. */
async function alone(
  sql: Sql,
  row: ImportRow,
  n: number,
  work: (tx: Sql) => Promise<void>,
  failed: RowState = "failed",
): Promise<void> {
  try {
    await sql.transaction(async (tx) => {
      await tx`select set_config('grafito.quiet_import', 'on', true)`;
      await work(tx);
    });
  } catch (error) {
    if (error instanceof Paused || error instanceof Later || error instanceof Stopped) throw error;
    // Without access nothing else will go either: it stops instead of failing one by one.
    await readImport(sql, importActor(row.created_by!, row.created_name), row.id);
    await settle(sql, row, n, failed, [whyNot(error)]);
  }
}

async function bring(sql: Sql, actor: Actor, row: ImportRow, fields: Field[], one: Row) {
  if (one.kind === "detail") return bringDetail(sql, actor, row, one);
  await alone(
    sql,
    row,
    one.n,
    async (tx) => {
      if (one.kind === "time") return bringTime(tx, row, one.n, one.data as TimeData);
      if (one.kind === "link") return tie(tx, actor, row, one.n, one.data as LinkData);
      return one.state === "waiting"
        ? make(tx, actor, row, fields, one)
        : place(tx, actor, row, one);
    },
    // Its package is there: what failed is only what ties it.
    one.state === "made" ? "done" : "failed",
  );
}

const versions = async (tx: Sql, actor: Actor, row: ImportRow, name: string) => {
  const [found] = await tx<{ id: string; state: string }>`
    select id, state from project_version
    where project_id = ${row.project_id} and lower(name) = lower(${name.trim()})
  `;
  if (found) return found.state === "closed" ? null : found.id;
  if (!row.settings.versions) return null;
  return (
    await writeVersion(tx, actor, {
      projectId: row.project_id,
      name,
      state: "open",
      dueDate: null,
    })
  ).id;
};

const LONG = 50_000;

/** What an item is here, ready to be written; its version is found, or made. */
export async function writable(
  tx: Sql,
  actor: Actor,
  row: ImportRow,
  fields: readonly Field[],
  item: Item,
) {
  const made = translate(item, row.settings, fields);
  let targetVersionId: string | null = null;
  if (item.version) {
    targetVersionId = await versions(tx, actor, row, item.version);
    if (!targetVersionId)
      made.notes.push({
        message: "Su versión no está o está cerrada: {value}",
        vars: { value: item.version },
      });
  }
  if (item.description.length > LONG)
    made.notes.push({ message: "Su descripción era demasiado larga y va cortada." });
  if (item.title.length > 300)
    made.notes.push({ message: "Su título era demasiado largo y va cortado." });
  return { ...made, patch: { ...made.patch, targetVersionId } };
}

async function make(tx: Sql, actor: Actor, row: ImportRow, fields: Field[], one: Row) {
  const item = asItem(row, one.data);
  const external = externalOf(item, one.n);
  await tx`
    update work_import_row set external_id = ${external}
    where import_id = ${row.id} and n = ${one.n}::integer
  `;
  if (!item.title) throw new ProjectError("No tiene título.");
  const digest = digestOf(item);
  const [before] = await tx<{
    package_id: string;
    digest: string;
    import_id: string | null;
    trashed: boolean;
  }>`
    select i.package_id, i.digest, i.import_id, w.deleted_at is not null as trashed
    from work_import_item i join work_package w on w.id = i.package_id
    where i.project_id = ${row.project_id} and i.origin = ${row.origin} and i.kind = 'package'
      and i.external_id = ${external}
  `;
  if (before) {
    if (before.import_id === row.id)
      throw new ProjectError("Ese identificador está repetido en lo que se trae.");
    const trashed = [{ message: "Ya se trajo, y está en la papelera." }];
    return settle(
      tx,
      row,
      one.n,
      before.digest === digest || before.trashed ? "same" : "differs",
      before.trashed ? trashed : [],
      before.package_id,
    );
  }
  const { title, typeId, statusId, progress, notes, patch } = await writable(
    tx,
    actor,
    row,
    fields,
    item,
  );
  const { id } = await createPackage(tx, actor, {
    projectId: row.project_id,
    typeId,
    title,
    ...patch,
    lacking: true,
    imported: {
      statusId,
      author: item.author.slice(0, 200),
      createdAt: item.createdAt,
      closedAt: item.closedAt,
      progress,
    },
  });
  await tx`
    insert into work_import_item (project_id, origin, kind, external_id, import_id, package_id, digest,
      version, at)
    values (${row.project_id}, ${row.origin}, 'package', ${external}, ${row.id}, ${id}, ${digest}, 1,
      ${Date.now()}::bigint)
  `;
  await settle(tx, row, one.n, "made", notes, id);
}

/** Inside of whom, and after which: everything is here already. */
async function place(tx: Sql, actor: Actor, row: ImportRow, one: Row): Promise<void> {
  const item = asItem(row, one.data);
  const mine = await hereOf(tx, row, externalOf(item, one.n));
  const notes: Note[] = [];
  if (!mine) return settle(tx, row, one.n, "done");
  if (item.parent) {
    const above = await hereOf(tx, row, item.parent);
    if (!above)
      notes.push({
        message: "Lo que tenía encima no ha venido: {value}",
        vars: { value: item.parent },
      });
    else {
      const held = await holdPackage(tx, actor, mine.id, undefined, { tree: true });
      // Moved by somebody since: theirs stands.
      if (!held.parent_id) {
        const done = await applyChange(tx, actor, held, Number(held.version), {
          parentId: above.id,
        });
        await left(tx, row, mine.id, Number(held.version), done.version);
      }
    }
  }
  for (const external of item.follows) {
    const first = await hereOf(tx, row, external);
    if (first)
      await bringLink(tx, actor, row.project_id, {
        from: first.id,
        to: mine.id,
        type: "FS",
        lag: 0,
        lagUnit: "working",
      });
    else
      notes.push({ message: "Lo que va antes no ha venido: {value}", vars: { value: external } });
  }
  await settle(tx, row, one.n, "done", notes);
}

/** The version it is left in, unless somebody had touched it: undoing looks at that. */
const left = (tx: Sql, row: ImportRow, packageId: string, was: number, is: number) => tx`
  update work_import_item set version = ${is}::integer
  where package_id = ${packageId} and import_id = ${row.id} and kind = 'package'
    and version = ${was}::integer
`;

async function tie(tx: Sql, actor: Actor, row: ImportRow, n: number, data: LinkData) {
  const [from, to] = [await hereOf(tx, row, data.from), await hereOf(tx, row, data.to)];
  if (!from || !to)
    return settle(tx, row, n, "failed", [
      {
        message: "Une con algo que no ha venido: {value}",
        vars: { value: from ? data.to : data.from },
      },
    ]);
  if (data.kind === "follows")
    await bringLink(tx, actor, row.project_id, {
      from: from.id,
      to: to.id,
      type: "FS",
      lag: data.lag,
      lagUnit: "working",
    });
  else await addRelation(tx, actor, from.id, { kind: data.kind, back: false, otherId: to.id });
  await settle(tx, row, n, "done");
}

/** One that nobody has touched, to the trash; what others put inside it goes up. */
async function takeAway(sql: Sql, actor: Actor, row: ImportRow, one: Row): Promise<void> {
  await alone(
    sql,
    row,
    one.n,
    async (tx) => {
      const [item] = await tx<{ package_id: string }>`
        select package_id from work_import_item where project_id = ${row.project_id}
          and origin = ${row.origin} and kind = 'package' and external_id = ${one.external_id}
      `;
      if (item) {
        await trashPackage(tx, actor, item.package_id, "up");
        // So that it can be brought again.
        await tx`delete from work_import_item where package_id = ${item.package_id}`;
      }
      await settle(tx, row, one.n, "undone");
    },
    "kept",
  );
}
