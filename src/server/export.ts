import type { Sql } from "@/lib/db";
import { getBlob } from "./blobs";
import { BLOCKED, classesOf } from "./classification";
import { decodeDataUrl } from "./files";
import { safeName, uniqueName, ZIP_LIMIT, ZIP_MAX_ENTRIES, type ZipEntry } from "./zip";
import { sharedTreeForUser, shareForUser } from "./share";
import { VaultError } from "./vault";
import { unpackTree } from "@/domain/share-pack";

/**
 * Build ZIP entries for a portfolio subtree or ALL vault content. Portfolios become folders,
 * notes become Markdown and files retain bytes; see zip.ts.
 */

export const ALL = "all";

type Row = {
  id: string;
  title: string;
  kind: "markdown" | "file";
  portfolio_id: string | null;
  content: string;
  file_name: string | null;
  file_data: string | null;
  file_key: string | null;
  file_size: unknown;
  updated_at: unknown;
};

export type ExportPlan = { name: string; entries: ZipEntry[]; total: number };

type Folder = { id: string; name: string; parentId: string | null };

/** The entries of these documents, each in the folders between it and where the .zip starts. */
function entriesOf(
  sql: Sql,
  folders: readonly Folder[],
  docs: readonly Row[],
  /** Where the .zip starts: the path of the folders in it, "" for what goes at the top. */
  start: ReadonlyMap<string | null, string>,
  open: (doc: Row) => boolean,
): { entries: ZipEntry[]; total: number } {
  const byId = new Map(folders.map((row) => [row.id, row]));
  const paths = new Map(start);
  const names = new Map<string, Set<string>>();
  const taken = (folder: string) => {
    let set = names.get(folder);
    if (!set) names.set(folder, (set = new Set()));
    return set;
  };
  // What starts beside the rest is taken before anything is named there.
  for (const path of start.values()) if (path) taken("").add(path.slice(0, -1).toLowerCase());
  const folderOf = (id: string | null, seen = new Set<string>()): string | null => {
    if (paths.has(id)) return paths.get(id)!;
    if (id === null) return null;
    const row = byId.get(id);
    if (!row || seen.has(id)) return null;
    seen.add(id);
    const parent = folderOf(row.parentId, seen);
    if (parent === null) return null;
    const folder = `${parent}${uniqueName(safeName(row.name, "Portafolio"), taken(parent))}/`;
    paths.set(id, folder);
    return folder;
  };
  // Allocate folder names in sorted order for stable duplicate handling.
  for (const row of [...folders].sort((a, b) => a.name.localeCompare(b.name))) folderOf(row.id);
  const entries: ZipEntry[] = [];
  let total = 0;
  for (const doc of docs) {
    const folder = folderOf(doc.portfolio_id);
    if (folder === null || !open(doc)) continue;
    const modified = Number(doc.updated_at);
    if (doc.kind === "markdown") {
      const bytes = new TextEncoder().encode(doc.content);
      total += bytes.length;
      entries.push({
        path: folder + uniqueName(`${safeName(doc.title, "Nota")}.md`, taken(folder)),
        modified,
        read: async () => bytes,
      });
      continue;
    }
    if (!doc.file_name) continue;
    const key = doc.file_key;
    const dataUrl = doc.file_data;
    total += Number(doc.file_size ?? 0);
    entries.push({
      path: folder + uniqueName(safeName(doc.file_name, "archivo"), taken(folder)),
      modified,
      read: async () => {
        if (key) return (await getBlob(sql, key))?.body ?? null;
        const decoded = dataUrl ? decodeDataUrl(dataUrl) : null;
        return decoded ? new Uint8Array(decoded.bytes) : null;
      },
    });
  }
  if (entries.length > ZIP_MAX_ENTRIES || total > ZIP_LIMIT * 0.98) {
    throw new VaultError(
      "Es demasiado grande para un solo .zip (más de 4 GB o de 65.535 documentos).",
      413,
    );
  }
  return { entries, total };
}

export type SharedItems = { portfolios: readonly string[]; documents: readonly string[] };

/**
 * What a person chose of a share, or of a workspace, as a .zip: only what they see of it and may
 * download, which is what the tree they are shown says (server/share.ts). A folder on its own
 * gives what is in it; several things go beside each other.
 */
export async function planShared(
  sql: Sql,
  userId: string,
  shareId: string,
  items: SharedItems,
  allow: { notes: boolean; files: boolean },
): Promise<ExportPlan> {
  const response = await sharedTreeForUser(sql, userId, shareId, allow.files, true);
  if (!response) throw new VaultError("Ya no está compartido contigo.", 404);
  const share = (await shareForUser(sql, userId, shareId))!;
  const tree = unpackTree({ share: response.share, body: response.body() });
  const byId = new Map(tree.portfolios.map((folder) => [folder.id, folder]));
  const asked = new Set(items.portfolios.filter((id) => byId.has(id)));
  // A folder chosen together with the one it is in goes inside it.
  const inside = (from: string | null) => {
    const seen = new Set<string>();
    for (let at = from; at && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
      if (asked.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const chosen = new Set(items.documents);
  const shown = new Map(
    tree.documents
      .filter((doc) => (doc.kind === "file" ? doc.file?.downloadUrl : allow.notes && !doc.kept))
      .filter((doc) => chosen.has(doc.id) || inside(doc.portfolioId))
      .map((doc) => [doc.id, doc]),
  );
  const rows = await sql<Row>`
    select id, title, kind, portfolio_id, content, file_name, file_data, file_key, file_size, updated_at
    from vault_doc
    where user_id = ${share.ownerId} and not deleted
      and id = any(string_to_array(${[...shown.keys()].join("\n")}, E'\\n'))
    order by title
  `;
  const start = new Map<string | null, string>([[null, ""]]);
  const tops = [...asked].filter((id) => !inside(byId.get(id)!.parentId));
  const alone = tops.length === 1 && chosen.size === 0;
  const names = new Set<string>();
  for (const id of tops)
    start.set(id, alone ? "" : `${uniqueName(safeName(byId.get(id)!.name, "Portafolio"), names)}/`);
  // Where the reader sees each one: a folder they do not see is not told to them here either.
  const placed = rows.map((row) => {
    const place = shown.get(row.id)!.portfolioId;
    return { ...row, portfolio_id: inside(place) ? place : null };
  });
  const made = entriesOf(
    sql,
    tree.portfolios.filter((one) => inside(one.id)),
    placed,
    start,
    () => true,
  );
  const name = alone ? byId.get(tops[0]!)!.name : tree.share.title;
  return { name: safeName(name, "Portafolio"), ...made };
}

export async function planExport(
  sql: Sql,
  userId: string,
  portfolioId: string,
  allow: { notes: boolean; files: boolean },
): Promise<ExportPlan> {
  const portfolios = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from vault_portfolio where user_id = ${userId} and not deleted
  `;
  const byId = new Map(portfolios.map((row) => [row.id, row]));
  const whole = portfolioId === ALL;
  const root = whole ? null : byId.get(portfolioId);
  if (!whole && !root) throw new VaultError("Ese portafolio no existe.", 404);
  const classes = await classesOf(sql, userId);
  if (root && !classes.allows(root.id, "download")) throw new VaultError(BLOCKED.download, 403);

  const docs = await sql<Row>`
    select id, title, kind, portfolio_id, content, file_name, file_data, file_key, file_size, updated_at
    from vault_doc where user_id = ${userId} and not deleted
    order by title
  `;
  const made = entriesOf(
    sql,
    portfolios.map((row) => ({ ...row, parentId: row.parent_id })),
    docs,
    new Map([[whole ? null : portfolioId, ""]]),
    (doc) =>
      (doc.kind === "markdown" ? allow.notes : allow.files) &&
      classes.allows(doc.portfolio_id, "download"),
  );
  return { name: whole ? "Grafito" : safeName(root!.name, "Portafolio"), ...made };
}
