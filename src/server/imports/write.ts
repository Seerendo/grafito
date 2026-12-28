import type { Note } from "@/domain/imports/items";
import type { Sql } from "@/lib/db";
import type { Actor } from "../projects/access.ts";
import type { ImportRow, NewRow, RowState } from "./store.ts";

/** What everything that writes an import shares (engine.ts, openproject.ts). */

export type Row = {
  n: number;
  kind: NewRow["kind"];
  external_id: string;
  data: unknown;
  state: RowState;
};
/** The other server, or this one, asks to wait. */
export class Later extends Error {
  readonly waitMs: number;
  constructor(waitMs: number, message = "") {
    super(message);
    this.waitMs = waitMs;
  }
}
/** The whole of it cannot go on: what a person has to be told. */
export class Stopped extends Error {}
/** Somebody paused it while a row was being written. */
export class Paused extends Error {}

export const importActor = (id: string, name: string): Actor => ({
  id,
  name,
  loginName: "",
  passes: false,
  creates: false,
  configures: false,
  seesLoad: false,
  keepsCalendars: false,
  via: "import",
});

/** Say what became of a row, with what is written of it. */
export async function settle(
  tx: Sql,
  row: ImportRow,
  n: number,
  state: RowState,
  notes: readonly Note[] = [],
  packageId?: string,
): Promise<void> {
  const [still] = await tx<{ state: string }>`
    select state from work_import where id = ${row.id} for share
  `;
  if (still?.state !== row.state) throw new Paused();
  await tx`
    update work_import_row set state = ${state}, notes = notes || ${JSON.stringify(notes)}::jsonb,
      package_id = coalesce(${packageId ?? null}, package_id)
    where import_id = ${row.id} and n = ${n}::integer
  `;
}

/** The package that something of the other tool is here. */
export async function hereOf(
  tx: Sql,
  row: ImportRow,
  external: string,
): Promise<{ id: string; version: number } | null> {
  const [found] = await tx<{ id: string; version: number }>`
    select w.id, w.version from work_import_item i join work_package w on w.id = i.package_id
    where i.project_id = ${row.project_id} and i.origin = ${row.origin} and i.kind = 'package'
      and i.external_id = ${external} and w.deleted_at is null and w.project_id = ${row.project_id}
  `;
  return found ? { id: found.id, version: Number(found.version) } : null;
}
