import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  cleanDesign,
  columnsShown,
  packRows,
  tablesOf,
  type AppPage,
  type AppSource,
  type PackedRows,
} from "@/domain/vault/app";
import { computeFormulas } from "@/domain/vault/formula";
import {
  cellRefs,
  isRefType,
  isVaultRef,
  refKey,
  type CellValue,
  type TableField,
  type TableRow,
  type VaultRef,
} from "@/domain/vault/table";
import { endAppLink, noteAccess, readTrail, retireExpired } from "./access-trace";
import { appDocument, readColumns, readDesign } from "./app";
import { BLOCKED, classesOf, docAllows } from "./classification";
import { tableDocument } from "./table";
import { readFields } from "./table-fields";
import { moduleOnFor } from "@/server/switches";

/**
 * Applications anyone opens with a link, without an account. What they give is what the pages
 * show and nothing else: the columns in use and no other; of a formula, its result; of a row,
 * a person or a document, the name the cell shows and never its id; of a calendar event, nothing.
 * The pages are those there were on publishing: whoever can edit the application without being
 * able to share it publishes nothing by changing it.
 */

type Row = {
  owner_id: string;
  doc_id: string;
  title: string;
  public_token: string;
  design: string;
  opened_at: unknown;
  published_at: unknown;
  expires_at: unknown;
};

const SHARED_TABLES =
  "Muestra tablas que te comparten: solo se publica con las tuyas. Quítalas de las páginas para publicarla.";
const GONE = "Este enlace no existe o dejó de ser público.";

const pagesFrom = (design: string): AppPage[] => {
  try {
    return cleanDesign(JSON.parse(design)).pages;
  } catch {
    return [];
  }
};

/** The tables of these pages a public link may show, with every column they have. */
async function openTables(
  sql: Sql,
  ownerId: string,
  pages: readonly AppPage[],
  /** The tables of the design, when somebody is about to publish it. */
  sources: readonly AppSource[] = [],
) {
  const tables = new Map<string, { title: string; fields: TableField[] }>();
  const closed: string[] = [];
  let foreign = 0;
  for (const tableId of tablesOf(pages)) {
    const found = await tableDocument(sql, ownerId, tableId);
    if (!found) {
      // Of another vault: whoever shared it did not say anyone could see it.
      if (sources.some((source) => source.tableId === tableId && source.ownerId)) foreign += 1;
      continue;
    }
    if (await docAllows(sql, ownerId, tableId, "publicLink"))
      tables.set(tableId, {
        title: found.title,
        fields: await readFields(sql, ownerId, tableId),
      });
    else closed.push(found.title);
  }
  const fieldsOf = (id: string) => tables.get(id)?.fields;
  /** The columns some page shows, in the order of the table. */
  const shown = (tableId: string): TableField[] => {
    const ids = new Set(pages.flatMap((page) => columnsShown(page, tableId, fieldsOf)));
    return (fieldsOf(tableId) ?? []).filter((field) => ids.has(field.id));
  };
  return { tables, closed, foreign, shown };
}

/** What names something else is given as text: it is chosen and grouped by like an option. */
const isNamed = (field: TableField) =>
  isRefType(field.type) || field.type === "link" || field.type === "file";

const publicField = (field: TableField, choices?: string[]): TableField => ({
  id: field.id,
  name: field.name,
  type: isNamed(field) ? "select" : field.type,
  position: field.position,
  ...(isNamed(field) ? { choices: choices ?? [], multiple: true } : {}),
  ...(field.type === "select" ? { choices: field.choices, multiple: field.multiple } : {}),
});

async function linkRow(sql: Sql, ownerId: string, docId: string): Promise<Row | null> {
  await retireExpired(sql);
  const rows = await sql<Row>`
    select l.*, d.title from app_link l
    join vault_doc d on d.user_id = l.owner_id and d.id = l.doc_id and not d.deleted
    where l.owner_id = ${ownerId} and l.doc_id = ${docId} limit 1
  `;
  return rows[0] ?? null;
}

export const isPublished = async (sql: Sql, ownerId: string, docId: string): Promise<boolean> =>
  (await linkRow(sql, ownerId, docId)) !== null;

async function byToken(sql: Sql, token: string): Promise<Row | null> {
  await retireExpired(sql);
  const rows = await sql<Row>`
    select l.*, d.title from app_link l
    join vault_doc d on d.user_id = l.owner_id and d.id = l.doc_id and not d.deleted
    where l.public_token = ${token} and (l.expires_at is null or l.expires_at > ${Date.now()})
    limit 1
  `;
  const row = rows[0];
  // Classified after the link was given.
  return row &&
    (await docAllows(sql, row.owner_id, row.doc_id, "publicLink")) &&
    (await moduleOnFor(sql, "aplicaciones", row.owner_id))
    ? row
    : null;
}

export async function publicApp(sql: Sql, token: string) {
  const link = await byToken(sql, token);
  if (!link) return { ok: false as const, error: GONE };
  const { owner_id: ownerId, doc_id: docId } = link;
  await noteAccess(sql, {
    ownerId,
    formDocId: docId,
    channel: "public",
    actorId: "",
    actorName: "Enlace público",
  }).catch(() => undefined);
  const pages = pagesFrom(link.design);
  const { tables, shown } = await openTables(sql, ownerId, pages);
  return {
    ok: true as const,
    title: link.title,
    canPrint: await docAllows(sql, ownerId, docId, "download"),
    pages,
    tables: Object.fromEntries(
      tablesOf(pages).map((id) => [
        id,
        tables.has(id) ? { title: "", fields: shown(id).map((field) => publicField(field)) } : null,
      ]),
    ),
  };
}

export type PublicRows = { title: string; fields: TableField[]; packed: PackedRows; at: number };

/** A table read a moment ago is given again: many people open the same link at once. */
const FRESH_MS = 60_000;
const MOST_KEPT = 16;
const kept = new Map<string, { until: number; rows: Promise<PublicRows> }>();

export async function publicAppRows(sql: Sql, token: string, tableId: string) {
  const link = await byToken(sql, token);
  if (!link) return { ok: false as const, error: GONE };
  const pages = pagesFrom(link.design);
  const { tables, shown } = await openTables(sql, link.owner_id, pages);
  const table = tables.get(tableId);
  if (!table) return { ok: false as const, error: "No puedes ver esta tabla." };
  const fields = shown(tableId);
  const key = JSON.stringify([token, tableId, String(link.published_at), fields]);
  const now = Date.now();
  for (const [other, { until }] of kept) if (until < now) kept.delete(other);
  let found = kept.get(key);
  if (!found) {
    // The oldest goes.
    if (kept.size >= MOST_KEPT) kept.delete(kept.keys().next().value!);
    found = {
      until: now + FRESH_MS,
      rows: readPublic(sql, link.owner_id, tableId, fields).then((read) => ({
        ...read,
        // Only where a page has nothing else to call it by.
        title: untitled(pages, tableId) ? table.title : "",
      })),
    };
    kept.set(key, found);
    found.rows.catch(() => kept.delete(key));
  }
  return { ok: true as const, events: null, ...(await found.rows) };
}

const untitled = (pages: readonly AppPage[], tableId: string) =>
  pages.some((page) =>
    page.items.some((item) => item.type === "list" && item.tableId === tableId && !item.title),
  );

async function readPublic(
  sql: Sql,
  ownerId: string,
  tableId: string,
  shown: TableField[],
): Promise<Omit<PublicRows, "title">> {
  const classes = await classesOf(sql, ownerId);
  const formulas = shown.some((field) => field.type === "formula");
  const { fields, rows, labels, at } = await readColumns(
    sql,
    ownerId,
    tableId,
    formulas ? null : shown.map((field) => field.id),
    {
      userId: ownerId,
      calendar: false,
      reads: (id) => docAllows(sql, ownerId, id, "publicLink"),
    },
  );
  const titles = await titlesOf(sql, ownerId, shown, rows, (folder) =>
    classes.allows(folder, "publicLink"),
  );
  const named = new Map(shown.filter(isNamed).map((field) => [field.id, new Set<string>()]));
  const clean = rows.map((row, index): TableRow => {
    const values = formulas ? computeFormulas(fields, row.cells).values : {};
    const cells: Record<string, CellValue> = {};
    for (const field of shown) {
      const value = row.cells[field.id] ?? null;
      if (field.type === "formula") cells[field.id] = values[field.id] ?? null;
      else if (isNamed(field)) {
        const names = isRefType(field.type)
          ? cellRefs(value).map((ref) => labels[refKey(field.id, ref)])
          : vaultRefs(value).map((ref) => titles.get(`${ref.kind}:${ref.id}`));
        const said = [...new Set(names.filter((name): name is string => Boolean(name)))];
        for (const name of said) named.get(field.id)!.add(name);
        cells[field.id] = said.length ? (said as unknown as CellValue) : null;
      } else cells[field.id] = value;
    }
    return { id: String(index), position: index, cells, updatedAt: 0, updatedBy: "" };
  });
  const order = new Intl.Collator("es", { numeric: true });
  return {
    at,
    fields: shown.map((field) =>
      publicField(field, [...(named.get(field.id) ?? [])].sort(order.compare)),
    ),
    packed: packRows(
      clean,
      shown.map((field) => field.id),
    ),
  };
}

const vaultRefs = (value: CellValue): VaultRef[] =>
  Array.isArray(value) ? (value as unknown[]).filter(isVaultRef) : [];

/** What the documents and folders in these cells are called, but for those a link may not show. */
async function titlesOf(
  sql: Sql,
  ownerId: string,
  fields: readonly TableField[],
  rows: readonly TableRow[],
  open: (folder: string | null) => boolean,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const refs = fields
    .filter((field) => field.type === "link" || field.type === "file")
    .flatMap((field) => rows.flatMap((row) => vaultRefs(row.cells[field.id] ?? null)));
  if (!refs.length) return titles;
  const ids = [...new Set(refs.map((ref) => ref.id))].join("\n");
  const documents = await sql<{ id: string; title: string; portfolio_id: string | null }>`
    select id, title, portfolio_id from vault_doc
    where user_id = ${ownerId} and not deleted and id = any(string_to_array(${ids}, ${"\n"}))
  `;
  for (const one of documents)
    if (open(one.portfolio_id)) titles.set(`document:${one.id}`, one.title);
  const folders = await sql<{ id: string; name: string }>`
    select id, name from vault_portfolio
    where user_id = ${ownerId} and not deleted and id = any(string_to_array(${ids}, ${"\n"}))
  `;
  for (const one of folders) if (open(one.id)) titles.set(`portfolio:${one.id}`, one.name);
  return titles;
}

export type AppLinkState = {
  link: {
    token: string;
    publishedAt: number;
    expiresAt: number | null;
    /** The application was changed after publishing it. */
    changed: boolean;
  } | null;
  /** What publishing it as it is now would show. */
  shows: { title: string; columns: string[] }[];
  /** Tables whose classification forbids it. */
  closed: string[];
  /** How many of its tables are of somebody else, who shares them: those are not published. */
  foreign: number;
};

const numberOf = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export async function appLinkState(
  sql: Sql,
  ownerId: string,
  docId: string,
): Promise<AppLinkState> {
  const link = await linkRow(sql, ownerId, docId);
  const { pages, tables: sources } = await readDesign(sql, ownerId, docId);
  const { tables, closed, foreign, shown } = await openTables(sql, ownerId, pages, sources);
  return {
    link: link && {
      token: link.public_token,
      publishedAt: Number(link.published_at),
      expiresAt: numberOf(link.expires_at),
      changed: JSON.stringify(pagesFrom(link.design)) !== JSON.stringify(pages),
    },
    shows: [...tables].map(([id, { title }]) => ({
      title,
      columns: shown(id).map((field) => field.name),
    })),
    closed,
    foreign,
  };
}

export async function appLinkActivity(sql: Sql, ownerId: string, docId: string) {
  const link = await linkRow(sql, ownerId, docId);
  const trail = await readTrail(sql, ownerId, "app", docId);
  const open = link && {
    subjectKind: "link" as const,
    subjectId: "",
    subjectName: link.title,
    grantedAt: Number(link.opened_at),
    expiresAt: numberOf(link.expires_at),
    endedAt: null,
    endKind: "" as const,
  };
  return { periods: open ? [open, ...trail.periods] : trail.periods, events: trail.events };
}

/** Publish the application as it is now. The link stays the same while it is published. */
export async function publishApp(
  sql: Sql,
  ownerId: string,
  docId: string,
  /** Undefined leaves the one there is; null, none. */
  expiresAt?: number | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(await appDocument(sql, ownerId, docId))) return { ok: false, error: "Eso ya no está." };
  if (!(await docAllows(sql, ownerId, docId, "publicLink")))
    return { ok: false, error: BLOCKED.publicLink };
  const { pages, tables: sources } = await readDesign(sql, ownerId, docId);
  if (!pages.length) return { ok: false, error: "Esta aplicación todavía no tiene páginas." };
  const { closed, foreign } = await openTables(sql, ownerId, pages, sources);
  if (foreign) return { ok: false, error: SHARED_TABLES };
  if (closed[0])
    return {
      ok: false,
      error: `La clasificación de «${closed[0]}» no permite enlaces públicos: quítala de las páginas para publicarla.`,
    };
  const before = await linkRow(sql, ownerId, docId);
  const now = Date.now();
  const until = expiresAt === undefined ? numberOf(before?.expires_at) : expiresAt;
  if (until && until <= now) return { ok: false, error: "Elige un día que esté por llegar." };
  await sql`
    insert into app_link (owner_id, doc_id, public_token, design, opened_at, published_at, expires_at)
    values (${ownerId}, ${docId}, ${randomBytes(24).toString("base64url")}, ${JSON.stringify({ pages })},
      ${now}, ${now}, ${until})
    on conflict (owner_id, doc_id) do update set
      design = excluded.design, published_at = excluded.published_at, expires_at = excluded.expires_at
  `;
  return { ok: true };
}

/** The link stops working at once, and another one will be needed. */
export async function unpublishApp(
  sql: Sql,
  ownerId: string,
  docId: string,
  endedBy: string,
): Promise<boolean> {
  const link = await linkRow(sql, ownerId, docId);
  if (!link) return false;
  await endAppLink(sql, {
    ownerId,
    docId,
    title: link.title,
    grantedAt: Number(link.opened_at),
    expiresAt: numberOf(link.expires_at),
    endedBy,
  });
  await sql`delete from app_link where owner_id = ${ownerId} and doc_id = ${docId}`;
  return true;
}
