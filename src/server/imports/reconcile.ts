import type { Note } from "@/domain/imports/items";
import type { Field } from "@/domain/projects/fields";
import type { Sql } from "@/lib/db";
import { ProjectError, type Actor, type Change } from "../projects/access.ts";
import { readFields } from "../projects/forms.ts";
import { namesOf } from "../projects/projects.ts";
import { applyChange, holdPackage, type Held, type PackagePatch } from "../projects/packages.ts";
import { writable } from "./engine.ts";
import { asItem, digestOf, readImport } from "./store.ts";

/**
 * What was brought before and has changed in the other tool since. Nothing is written over by
 * itself: a person looks at each difference, chooses what to take, and it is a change like any
 * other, theirs, in the history of the package.
 */

export type Difference = {
  n: number;
  title: string;
  version: number;
  /** Somebody has changed it here after it was brought. */
  touched: boolean;
  fields: { field: string; label?: string; here: Change["from"]; there: Change["to"] }[];
  /** What it says there and is not written from here: its state follows its flow. */
  notes: Note[];
};

const COLUMN: Record<string, string> = {
  title: "title",
  description: "description",
  priorityId: "priority_id",
  severityId: "severity_id",
  assigneeId: "assignee_id",
  responsibleId: "responsible_id",
  labels: "labels",
  startDate: "start_date",
  endDate: "end_date",
  deadline: "deadline",
  estimatedMinutes: "estimated_minutes",
  targetVersionId: "target_version_id",
};

const plain = (value: unknown): string =>
  JSON.stringify(value === "" || (Array.isArray(value) && !value.length) ? null : (value ?? null));

async function differs(sql: Sql, actor: Actor, id: string, n: number) {
  const row = await readImport(sql, actor, id);
  const [one] = await sql<{ data: unknown; state: string; package_id: string | null }>`
    select data, state, package_id from work_import_row
    where import_id = ${id} and n = ${n}::integer and kind = 'package'
  `;
  if (!one || one.state !== "differs" || !one.package_id)
    throw new ProjectError("Esa diferencia ya no está pendiente.", "missing");
  return { row, item: asItem(row, one.data), packageId: one.package_id };
}

/** What changes in the package that is held if what the other tool says is taken. */
async function compare(tx: Sql, actor: Actor, id: string, n: number) {
  const { row, item, packageId } = await differs(tx, actor, id, n);
  const held: Held = await holdPackage(tx, actor, packageId);
  const all = (await readFields(tx)) as Field[];
  // Only looking makes no version: one that is not here is told, and made when it is brought.
  const made = await writable(
    tx,
    actor,
    { ...row, settings: { ...row.settings, versions: false } },
    all,
    item,
  );
  const patch: Record<string, unknown> = { title: made.title, ...made.patch };
  delete patch.fields;
  const fields: Difference["fields"] = [];
  for (const [field, there] of Object.entries(patch)) {
    const here = held[COLUMN[field]!];
    // What is empty there was perhaps never told: it takes nothing away.
    if (plain(there) !== "null" && plain(here) !== plain(there))
      fields.push({ field, here: here as Change["from"], there: there as Change["to"] });
  }
  for (const [key, there] of Object.entries(made.patch.fields))
    if (plain(held.fields[key]) !== plain(there))
      fields.push({
        field: `fields.${key}`,
        label: all.find((one) => one.id === key)?.name,
        here: held.fields[key] ?? null,
        there: there as Change["to"],
      });
  const notes = [...made.notes];
  if (made.statusId && made.statusId !== held.status_id)
    notes.push({
      message: "Allí está en «{value}»: aquí lo mueve quien lo lleva.",
      vars: { value: item.status },
    });
  const [came] = await tx<{ version: number }>`
    select version from work_import_item where project_id = ${row.project_id}
      and origin = ${row.origin} and kind = 'package' and package_id = ${packageId}
  `;
  return {
    row,
    item,
    held,
    fields,
    notes,
    touched: Number(came?.version) !== Number(held.version),
  };
}

export function readDifference(sql: Sql, actor: Actor, id: string, n: number): Promise<Difference> {
  return sql.transaction(async (tx) => {
    const { held, fields, notes, touched } = await compare(tx, actor, id, n);
    // With names: what an id is says nothing to who chooses.
    const [named] = await namesOf(tx, actor, [
      {
        id: 0,
        at: 0,
        actorName: "",
        kind: "",
        changes: fields.map(({ field, here, there }) => ({ field, from: here, to: there })),
      },
    ]);
    const shown = fields.map((one, index) => ({
      ...one,
      here: named!.changes[index]!.from,
      there: named!.changes[index]!.to,
    }));
    return { n, title: held.title, version: Number(held.version), touched, fields: shown, notes };
  });
}

/** Take the fields that were chosen, maybe none; from then on, what it says there is what is known. */
export function takeDifference(
  sql: Sql,
  actor: Actor,
  ask: { id: string; n: number; version: number; fields: string[] },
): Promise<{ projectId: string; packageId: string }> {
  return sql.transaction(async (tx) => {
    const { row, item, held, fields } = await compare(tx, actor, ask.id, ask.n);
    const chosen = fields.filter((one) => ask.fields.includes(one.field));
    const patch: Record<string, unknown> = {};
    const own: Record<string, unknown> = {};
    for (const { field, there } of chosen)
      if (field.startsWith("fields.")) own[field.slice(7)] = there;
      else patch[field] = there;
    if (Object.keys(own).length) patch.fields = own;
    if (chosen.length)
      await applyChange(tx, { ...actor, via: "import" }, held, ask.version, patch as PackagePatch);
    await tx`
      update work_import_item set digest = ${digestOf(item)} where project_id = ${row.project_id}
        and origin = ${row.origin} and kind = 'package' and package_id = ${held.id}
    `;
    await tx`
      update work_import_row set state = 'same' where import_id = ${ask.id} and n = ${ask.n}::integer
    `;
    return { projectId: row.project_id, packageId: held.id };
  });
}
