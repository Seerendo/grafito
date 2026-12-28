import { createHash, randomUUID } from "node:crypto";
import {
  CellError,
  emptySettings,
  guessColumns,
  guessWords,
  itemOf,
  translate,
  WORDS,
  wordsOf,
  type Item,
  type Note,
  type Settings,
  type Word,
} from "@/domain/imports/items";
import { readDelimited, readXlsx, SheetError, type SheetValue } from "@/domain/imports/sheet";
import type { Field } from "@/domain/projects/fields";
import { formatRef } from "@/domain/projects/refs";
import type { Sql } from "@/lib/db";
import {
  holdOpenProject,
  LEVEL,
  ProjectError,
  requireLevel,
  writeChange,
  type Actor,
} from "../projects/access.ts";
import { readFields } from "../projects/forms.ts";
import { openZip, ZipError } from "./zip.ts";

/**
 * What comes from other tools (docs/PROJECTS-ENGINE.md, 6.13): what was read, what a person says
 * that it means, and what became of it. Writing it is of engine.ts. Only who manages the project.
 */

export type ImportState =
  "reading" | "draft" | "running" | "done" | "paused" | "failed" | "undoing" | "undone";
export type RowState =
  "waiting" | "made" | "done" | "same" | "differs" | "failed" | "undo" | "undone" | "kept";
export type Facts = {
  /** Of a table. */
  headers?: string[];
  sheet?: string;
  /** Of another server: its fields by their name there, and what it did not let read. */
  fields?: string[];
  missed?: string[];
};
export type ImportRow = {
  id: string;
  project_id: string;
  source: "table" | "openproject";
  origin: string;
  label: string;
  state: ImportState;
  settings: Settings;
  facts: Facts;
  secret: string | null;
  cursor: unknown;
  failures: number;
  problem: string;
  created_by: string | null;
  created_name: string;
  created_at: number;
  finished_at: number | null;
};

const MOST_IMPORTS = 200;
export const FILE_BYTES = 20 * 1024 * 1024;

const gone = () => new ProjectError("Esa importación ya no existe.", "missing");

export async function readImport(sql: Sql, actor: Actor, id: string): Promise<ImportRow> {
  const [row] = await sql<ImportRow>`select * from work_import where id = ${id}`;
  if (!row) throw gone();
  await requireLevel(sql, actor.id, row.project_id, LEVEL.manage);
  return { ...row, settings: { ...emptySettings(), ...row.settings } };
}

/** The same, held to change it, in an open project. */
async function holdImport(tx: Sql, actor: Actor, id: string): Promise<ImportRow> {
  const at = await readImport(tx, actor, id);
  await holdOpenProject(tx, at.project_id);
  await tx`select 1 from work_import where id = ${id} for update`;
  return readImport(tx, actor, id);
}

/** What ours are called: what the words of the other tool may mean in this project. */
export async function meaningsOf(sql: Sql, projectId: string) {
  const [types, choices, people, fields] = await Promise.all([
    sql<{ id: string; name: string }>`
      select t.id, t.name from project_type u join work_type t on t.id = u.type_id and not t.archived
      where u.project_id = ${projectId} order by t.position, t.id
    `,
    sql<{ id: string; name: string; kind: string }>`
      select c.id, c.name, c.kind from work_choice c
      where not c.archived and (c.kind in ('priority', 'severity') or (c.kind = 'status' and exists (
        select 1 from project_type u
        join work_flow_version f on f.flow_id = u.flow_id and f.number = u.flow_number
        where u.project_id = ${projectId} and f.definition -> 'statuses' ? c.id)))
      order by c.position, c.id
    `,
    sql<{ id: string; name: string; email: string }>`
      select u.id, u.name, u.email from "user" u
      where exists (select 1 from project_access(u.id, false) a where a.project_id = ${projectId})
      order by lower(u.name) limit 500
    `,
    readFields(sql),
  ]);
  const of = (kind: string) =>
    choices.filter((one) => one.kind === kind).map(({ id, name }) => ({ id, name }));
  return {
    type: types,
    status: of("status"),
    priority: of("priority"),
    severity: of("severity"),
    person: people,
    fields: fields.filter((one) => !one.archived) as Field[],
  };
}

const nameOfFile = (name: string) => name.trim().slice(0, 200) || "tabla";

/** Read a table whole: its rows stay here, and the file is not kept. */
export async function takeTable(
  sql: Sql,
  actor: Actor,
  projectId: string,
  file: { name: string; bytes: Uint8Array; sheet?: string },
): Promise<{ id: string }> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  if (file.bytes.byteLength > FILE_BYTES)
    throw new ProjectError("El archivo pasa de 20 MB: pártelo en varios.");
  let rows: SheetValue[][];
  let sheet: string | undefined;
  try {
    if (file.bytes[0] === 0x50 && file.bytes[1] === 0x4b) {
      const read = readXlsx(openZip(file.bytes), { sheet: file.sheet });
      rows = read.rows.filter((row) => row.some((cell) => cell !== null && cell !== ""));
      sheet = read.name;
    } else rows = readDelimited(file.bytes);
  } catch (error) {
    if (error instanceof SheetError || error instanceof ZipError)
      throw new ProjectError(error.message);
    throw error;
  }
  const [first, ...rest] = rows;
  if (!first || !rest.length)
    throw new ProjectError("No hay nada que traer: hace falta una fila de títulos y alguna más.");
  const headers = Array.from(first, (cell) =>
    String(cell ?? "")
      .trim()
      .slice(0, 200),
  );
  const ours = await meaningsOf(sql, projectId);
  const settings = {
    ...emptySettings(),
    columns: guessColumns(headers, ours.fields),
    typeId: ours.type[0]?.id ?? "",
  };
  const label = nameOfFile(file.name);
  return sql.transaction(async (tx) => {
    const id = await begin(tx, actor, projectId, {
      source: "table",
      origin: `table:${label.toLowerCase()}`,
      label,
      state: "draft",
      settings,
      facts: { headers, sheet },
    });
    await putRows(
      tx,
      id,
      0,
      rest.map((cells) => ({ kind: "package", external: "", data: cells })),
    );
    return { id };
  });
}

export async function begin(
  tx: Sql,
  actor: Actor,
  projectId: string,
  made: Pick<ImportRow, "source" | "origin" | "label" | "state" | "settings" | "facts"> & {
    secret?: string;
  },
): Promise<string> {
  await holdOpenProject(tx, projectId);
  await requireLevel(tx, actor.id, projectId, LEVEL.manage);
  const [many] = await tx<{ n: number }>`
    select count(*)::int as n from work_import where project_id = ${projectId}
  `;
  if (Number(many!.n) >= MOST_IMPORTS)
    throw new ProjectError("Este proyecto tiene demasiadas importaciones.");
  const id = randomUUID();
  await tx`
    insert into work_import (id, project_id, source, origin, label, state, settings, facts, secret,
      created_by, created_name, created_at)
    values (${id}, ${projectId}, ${made.source}, ${made.origin}, ${made.label}, ${made.state},
      ${JSON.stringify(made.settings)}::jsonb, ${JSON.stringify(made.facts)}::jsonb,
      ${made.secret ?? null}, ${actor.id}, ${actor.name}, ${Date.now()}::bigint)
  `;
  return id;
}

export type NewRow = {
  kind: "package" | "link" | "time" | "detail";
  external: string;
  data: unknown;
};

/** Rows from `from` on, five hundred at a time. */
export async function putRows(
  tx: Sql,
  id: string,
  from: number,
  rows: readonly NewRow[],
): Promise<void> {
  for (let at = 0; at < rows.length; at += 500)
    await tx`
      insert into work_import_row (import_id, n, kind, external_id, data)
      select ${id}, ${from + at}::integer + (one.i)::integer, one.r ->> 'kind',
        left(one.r ->> 'external', 300), one.r -> 'data'
      from jsonb_array_elements(${JSON.stringify(rows.slice(at, at + 500))}::jsonb)
        with ordinality as one(r, i)
      on conflict (import_id, n) do nothing
    `;
}

/** A row as an item: of a table, with what each column is said to be. */
export const asItem = (row: ImportRow, data: unknown): Item =>
  row.source === "table" ? itemOf(data as SheetValue[], row.settings) : (data as Item);

/** What it said, to know another day whether it has changed there. */
export const digestOf = (item: Item): string =>
  createHash("sha256").update(JSON.stringify(item)).digest("hex");

/** Without a column that says which one it is, its place in the table does. */
export const externalOf = (item: Item, n: number): string => (item.id || `fila ${n}`).slice(0, 300);

// ── What a person says ───────────────────────────────────────────────────────

export async function saveSettings(
  sql: Sql,
  actor: Actor,
  id: string,
  settings: Settings,
): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdImport(tx, actor, id);
    if (row.state !== "draft") throw new ProjectError("Ya ha empezado: no se cambia.", "conflict");
    await keepSettings(tx, row, settings);
  });
}

async function keepSettings(tx: Sql, row: ImportRow, settings: Settings): Promise<void> {
  const used = settings.columns.filter(Boolean);
  if (new Set(used).size !== used.length)
    throw new ProjectError("Dos columnas van al mismo sitio: deja una.");
  await tx`
    update work_import set settings = ${JSON.stringify(settings)}::jsonb where id = ${row.id}
  `;
}

export type Checked = {
  total: number;
  fresh: number;
  /** Brought before: as it was there, and with changes there. */
  same: number;
  differs: number;
  wrong: number;
  /** The first ones that cannot come, and the first things without a place. */
  problems: { n: number; title: string; notes: Note[] }[];
  notes: { note: Note; times: number }[];
  /** What the words of the other tool are, and how many times each one. */
  words: Record<Word, { word: string; times: number }[]>;
  sample: { external: string; title: string; type: string; status: string; days: string }[];
};

const CHECK_PAGE = 1000;

/** Everything as it would be brought, without writing anything. */
export async function checkImport(sql: Sql, actor: Actor, id: string): Promise<Checked> {
  const row = await readImport(sql, actor, id);
  const ours = await meaningsOf(sql, row.project_id);
  const typeName = new Map(ours.type.map((one) => [one.id, one.name]));
  const statusName = new Map(ours.status.map((one) => [one.id, one.name]));
  const before = new Map(
    (
      await sql<{ external_id: string; digest: string }>`
        select external_id, digest from work_import_item
        where project_id = ${row.project_id} and origin = ${row.origin} and kind = 'package'
      `
    ).map((one) => [one.external_id, one.digest]),
  );
  const words = Object.fromEntries(WORDS.map((one) => [one, new Map<string, number>()])) as Record<
    Word,
    Map<string, number>
  >;
  const notes = new Map<string, { note: Note; times: number }>();
  const seen = new Set<string>();
  const found: Checked = {
    total: 0,
    fresh: 0,
    same: 0,
    differs: 0,
    wrong: 0,
    problems: [],
    notes: [],
    words: { type: [], status: [], priority: [], severity: [], person: [] },
    sample: [],
  };
  const wrong = (n: number, title: string, note: Note) => {
    found.wrong += 1;
    if (found.problems.length < 50) found.problems.push({ n, title, notes: [note] });
  };
  for (let after = -1; ;) {
    const page = await sql<{ n: number; data: unknown }>`
      select n, data from work_import_row where import_id = ${id} and kind = 'package' and n > ${after}
      order by n limit ${CHECK_PAGE}
    `;
    for (const { n, data } of page) {
      found.total += 1;
      let item: Item;
      try {
        item = asItem(row, data);
      } catch (error) {
        if (!(error instanceof CellError)) throw error;
        wrong(n, "", { message: error.message, vars: error.vars });
        continue;
      }
      for (const [kind, list] of Object.entries(wordsOf(item)))
        for (const word of list)
          if (word) words[kind as Word].set(word, (words[kind as Word].get(word) ?? 0) + 1);
      const external = externalOf(item, n);
      if (!item.title) {
        wrong(n, external, { message: "No tiene título." });
        continue;
      }
      if (seen.has(external)) {
        wrong(n, item.title, {
          message: "Ese identificador está repetido: {value}",
          vars: { value: external },
        });
        continue;
      }
      seen.add(external);
      const digest = before.get(external);
      if (digest === undefined) found.fresh += 1;
      else if (digest === digestOf(item)) found.same += 1;
      else found.differs += 1;
      const made = translate(item, row.settings, ours.fields);
      for (const note of made.notes) {
        const key = JSON.stringify(note);
        const was = notes.get(key);
        if (was) was.times += 1;
        else if (notes.size < 500) notes.set(key, { note, times: 1 });
      }
      if (found.sample.length < 20)
        found.sample.push({
          external,
          title: made.title,
          type: typeName.get(made.typeId) ?? "",
          status: statusName.get(made.statusId ?? "") ?? "",
          days: [made.patch.startDate, made.patch.endDate].filter(Boolean).join(" – "),
        });
    }
    if (page.length < CHECK_PAGE) break;
    after = Number(page.at(-1)!.n);
  }
  for (const kind of WORDS)
    found.words[kind] = [...words[kind]]
      .map(([word, times]) => ({ word, times }))
      .sort((a, b) => b.times - a.times)
      .slice(0, 300);
  found.notes = [...notes.values()].sort((a, b) => b.times - a.times).slice(0, 100);
  return found;
}

/** What the words seem to mean, for those that nobody has said yet. */
export async function guessImport(sql: Sql, actor: Actor, id: string): Promise<void> {
  const [row, checked] = [await readImport(sql, actor, id), await checkImport(sql, actor, id)];
  if (row.state !== "draft") return;
  const ours = await meaningsOf(sql, row.project_id);
  const people = ours.person.flatMap((one) => [one, { id: one.id, name: one.email }]);
  const settings = structuredClone(row.settings);
  settings.typeId ||= ours.type[0]?.id ?? "";
  for (const kind of WORDS)
    settings.words[kind] = {
      ...guessWords(
        checked.words[kind].map((one) => one.word),
        kind === "person" ? people : ours[kind],
      ),
      ...settings.words[kind],
    };
  for (const name of row.facts.fields ?? []) {
    const twin = guessWords([name], ours.fields)[name];
    if (twin && settings.fields[name] === undefined) settings.fields[name] = twin;
  }
  await saveSettings(sql, actor, id, settings);
}

/** Go: what was checked is what will be written, by the loop, with the access of who starts it. */
export async function startImport(sql: Sql, actor: Actor, id: string): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdImport(tx, actor, id);
    if (row.state === "running") return;
    if (row.state !== "draft" && row.state !== "paused" && row.state !== "failed")
      throw new ProjectError("Esta importación ya terminó.", "conflict");
    // One that failed reading has nothing whole to write.
    if (row.state === "failed" && row.cursor)
      throw new ProjectError("No se leyó entera: empieza otra.", "conflict");
    const { settings } = row;
    if (row.source === "table" && !settings.columns.includes("title"))
      throw new ProjectError("Di qué columna es el título.");
    const ours = await meaningsOf(tx, row.project_id);
    if (!ours.type.some((one) => one.id === settings.typeId))
      throw new ProjectError("Elige un tipo de este proyecto para lo que no traiga ninguno.");
    for (const kind of WORDS)
      for (const meant of Object.values(settings.words[kind]))
        if (meant && !ours[kind].some((one) => one.id === meant))
          throw new ProjectError("Una equivalencia ya no vale: repásalas.");
    const [other] = await tx`
      select 1 from work_import where project_id = ${row.project_id} and id <> ${id}
        and state in ('running', 'undoing') limit 1
    `;
    if (other) throw new ProjectError("Hay otra importación en marcha: espera a que termine.");
    await tx`
      update work_import set state = 'running', problem = '', created_by = ${actor.id},
        created_name = ${actor.name}, lease_until = 0 where id = ${id}
    `;
    if (row.state === "draft")
      await writeChange(tx, row.project_id, { ...actor, via: "import" }, "import-started", [
        { field: "import", to: row.label },
      ]);
  });
}

export async function pauseImport(sql: Sql, actor: Actor, id: string): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdImport(tx, actor, id);
    if (row.state !== "running")
      throw new ProjectError("Esta importación no está en marcha.", "conflict");
    await tx`update work_import set state = 'paused' where id = ${id}`;
  });
}

/** A draft, or one that could not be read: there is nothing of it in the project. */
export async function dropImport(sql: Sql, actor: Actor, id: string): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdImport(tx, actor, id);
    const [made] = await tx`select 1 from work_import_item where import_id = ${id} limit 1`;
    if (made || !["draft", "reading", "failed"].includes(row.state))
      throw new ProjectError("Ya ha traído algo: deshazla en vez de quitarla.", "conflict");
    await tx`delete from work_import where id = ${id}`;
  });
}

/** Take away what it brought and nobody has touched since; the rest stays, and is told. */
export async function undoImport(sql: Sql, actor: Actor, id: string): Promise<void> {
  await sql.transaction(async (tx) => {
    const row = await holdImport(tx, actor, id);
    if (!["done", "paused", "failed"].includes(row.state))
      throw new ProjectError("Primero tiene que terminar, o páusala.", "conflict");
    await tx`
      update work_import_row r set state = case when w.version = i.version then 'undo' else 'kept' end
      from work_import_item i join work_package w on w.id = i.package_id
      where r.import_id = ${id} and r.kind = 'package' and r.package_id = i.package_id
        and i.import_id = ${id} and i.kind = 'package' and w.deleted_at is null
    `;
    await tx`
      update work_import set state = 'undoing', problem = '', secret = null, created_by = ${actor.id},
        created_name = ${actor.name}, lease_until = 0 where id = ${id}
    `;
    await writeChange(tx, row.project_id, { ...actor, via: "import" }, "import-undone", [
      { field: "import", to: row.label },
    ]);
  });
}

// ── What became of it ────────────────────────────────────────────────────────

export type ListedImport = {
  id: string;
  label: string;
  source: ImportRow["source"];
  state: ImportState;
  problem: string;
  by: string;
  at: number;
  finishedAt: number | null;
  counts: Partial<Record<RowState, number>>;
  rest: Partial<Record<RowState, number>>;
};

export async function listImports(
  sql: Sql,
  actor: Actor,
  projectId: string,
): Promise<{ imports: ListedImport[] }> {
  await requireLevel(sql, actor.id, projectId, LEVEL.manage);
  const rows = await sql<Omit<ListedImport, "counts" | "rest">>`
    select id, label, source, state, problem, created_name as by, created_at as at,
      finished_at as "finishedAt"
    from work_import where project_id = ${projectId} order by created_at desc, id limit 50
  `;
  const counts = await sql<{ id: string; own: boolean; state: RowState; n: number }>`
    select r.import_id as id, r.kind = 'package' as own, r.state, count(*)::int as n
    from work_import_row r join work_import i on i.id = r.import_id
    where i.project_id = ${projectId} group by 1, 2, 3
  `;
  const of = (id: string, own: boolean) =>
    Object.fromEntries(
      counts.filter((one) => one.id === id && one.own === own).map((one) => [one.state, one.n]),
    );
  return {
    imports: rows.map((row) => ({
      ...row,
      at: Number(row.at),
      finishedAt: row.finishedAt === null ? null : Number(row.finishedAt),
      counts: of(row.id, true),
      rest: of(row.id, false),
    })),
  };
}

export type ReportRow = {
  n: number;
  kind: NewRow["kind"];
  external: string;
  title: string;
  state: RowState;
  notes: Note[];
  ref: string | null;
};
/** The rows with something to say, those that failed first; `after`, the last one that was read. */
export async function reportImport(
  sql: Sql,
  actor: Actor,
  id: string,
  ask: { state: RowState | "noted"; after: number },
): Promise<{ rows: ReportRow[]; next: number | null; gone: number }> {
  const row = await readImport(sql, actor, id);
  const rows = await sql.query<
    Omit<ReportRow, "ref" | "title"> & {
      title: string | null;
      code: string | null;
      number: number | null;
    }
  >(
    `select r.n, r.kind, r.external_id as external, r.state, r.notes,
       coalesce(w.title, r.data ->> 'title') as title, c.code, w.number
     from work_import_row r
     left join work_package w on w.id = r.package_id
     left join project_code c on c.project_id = w.project_id and c.current
     where r.import_id = $1 and r.n > $2
       and ${ask.state === "noted" ? "r.notes <> '[]'::jsonb and $3 = 'noted'" : "r.state = $3"}
     order by r.n limit 101`,
    [id, ask.after, ask.state],
  );
  // What was brought before and is not in what was read now.
  const [lost] = await sql<{ n: number }>`
    select count(*)::int as n from work_import_item i
    where i.project_id = ${row.project_id} and i.origin = ${row.origin} and i.kind = 'package'
      and i.import_id is distinct from ${id}
      and not exists (select 1 from work_import_row r where r.import_id = ${id}
        and r.kind = 'package' and r.external_id = i.external_id)
  `;
  const page = rows.slice(0, 100);
  return {
    rows: page.map(({ code, number, title, ...one }) => ({
      ...one,
      title: title ?? one.external,
      ref: code && number !== null ? formatRef(code, Number(number)) : null,
    })),
    next: rows.length > 100 ? page.at(-1)!.n : null,
    gone: ["done", "paused"].includes(row.state) ? Number(lost!.n) : 0,
  };
}

/** What a package was in another tool, to say it in its page. */
export async function cameFrom(
  sql: Sql,
  packageId: string,
): Promise<{ label: string; external: string; at: number } | null> {
  const [row] = await sql<{ label: string | null; external: string; at: number }>`
    select m.label, i.external_id as external, i.at from work_import_item i
    left join work_import m on m.id = i.import_id
    where i.package_id = ${packageId} and i.kind = 'package' limit 1
  `;
  return row ? { label: row.label ?? "", external: row.external, at: Number(row.at) } : null;
}
