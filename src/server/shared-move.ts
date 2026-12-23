import type { Sql } from "@/lib/db";
import { classesOf, refuseLowering, reindexOwner } from "./classification";
import { downloadRules } from "./workspace-download";
import { mayWriteBranch, mayWriteDocument, mayWriteInPortfolio, type ShareAccess } from "./share";
import { checkMove, portfolioLineage, subtree } from "./space";
import { nextRevision, VaultError } from "./vault";

/**
 * Move documents and folders inside a shared folder or a workspace. Whoever moves something needs
 * to edit it (a folder, with everything in it) and to edit the folder it goes into, and nothing
 * leaves what is shared. What a folder gives to its subfolders reaches the ones that arrive
 * (migration 0067), and a document follows its new folder unless it has an access of its own.
 */

export type MoveItem = { kind: "document" | "portfolio"; id: string };

type Share = { ownerId: string; targetId: string; access: ShareAccess };

const lines = (ids: readonly string[]) => ids.join("\n");

/** Returns the names that stayed because the destination already has them. */
export async function moveInShare(
  sql: Sql,
  input: {
    userId: string;
    actor: string;
    share: Share;
    items: readonly MoveItem[];
    /** Null: the shared folder itself. */
    targetId: string | null;
  },
): Promise<string[]> {
  const { share, userId } = input;
  const { ownerId } = share;
  const target = input.targetId ?? share.targetId;
  const inside = new Set(await subtree(sql, ownerId, share.targetId));
  if (!inside.has(target)) throw new VaultError("Ese portafolio no es parte de lo compartido.");
  if (!(await mayWriteInPortfolio(sql, share, userId, target)))
    throw new VaultError("No puedes añadir nada a ese portafolio.", 403);

  const wanted = (kind: MoveItem["kind"]) =>
    lines([...new Set(input.items.filter((item) => item.kind === kind).map((item) => item.id))]);
  const rows = await sql<{ id: string; name: string; parent_id: string | null }>`
    select id, name, parent_id from vault_portfolio
    where user_id = ${ownerId} and not deleted
      and id = any(string_to_array(${wanted("portfolio")}, E'\\n'))
  `;
  const branches = new Map<string, string[]>();
  for (const row of rows) {
    if (row.id === share.targetId || !inside.has(row.id))
      throw new VaultError("Ese portafolio no se puede mover.", 403);
    branches.set(row.id, await subtree(sql, ownerId, row.id));
  }
  // What is in a folder that moves goes with it.
  const carried = (place: string | null) =>
    [...branches.values()].some((branch) => place !== null && branch.includes(place));
  const folders = rows.filter((row) => row.parent_id !== target && !carried(row.parent_id));
  for (const folder of folders) {
    const branch = branches.get(folder.id)!;
    if (branch.includes(target))
      throw new VaultError("Un portafolio no puede ir dentro de sí mismo.", 409);
    if (!(await mayWriteBranch(sql, share, userId, branch)))
      throw new VaultError(`No puedes mover «${folder.name}».`, 403);
  }
  const documents = (
    await sql<{ id: string; title: string; portfolio_id: string | null }>`
      select id, title, portfolio_id from vault_doc
      where user_id = ${ownerId} and not deleted
        and id = any(string_to_array(${wanted("document")}, E'\\n'))
    `
  ).filter((row) => row.portfolio_id !== target && !carried(row.portfolio_id));
  for (const document of documents) {
    if (!document.portfolio_id || !inside.has(document.portfolio_id))
      throw new VaultError("Ese documento no es parte de lo compartido.", 403);
    if (!(await mayWriteDocument(sql, share, userId, document.id)))
      throw new VaultError(`No puedes mover «${document.title}».`, 403);
  }

  // Nothing is written over: what has the name of something there stays where it is.
  const same = (name: string) => name.trim().toLowerCase();
  const taken = {
    folders: new Set(
      (
        await sql<{ name: string }>`
          select name from vault_portfolio
          where user_id = ${ownerId} and parent_id = ${target} and not deleted
        `
      ).map((row) => same(row.name)),
    ),
    documents: new Set(
      (
        await sql<{ title: string }>`
          select title from vault_doc
          where user_id = ${ownerId} and portfolio_id = ${target} and not deleted
        `
      ).map((row) => same(row.title)),
    ),
  };
  const skipped: string[] = [];
  const free = (names: Set<string>, name: string) => {
    if (names.has(same(name))) {
      skipped.push(name);
      return false;
    }
    names.add(same(name));
    return true;
  };
  const movingFolders = folders.filter((row) => free(taken.folders, row.name));
  const movingDocs = documents.filter((row) => free(taken.documents, row.title));
  if (movingFolders.length + movingDocs.length === 0) return skipped;

  const origins = [
    ...new Set([
      ...movingFolders.map((row) => row.parent_id!),
      ...movingDocs.map((row) => row.portfolio_id!),
    ]),
  ];
  if (share.access !== "admin")
    for (const from of origins) await refuseLowering(sql, ownerId, from, target);
  // Nor is it a way of downloading what the folder it is in does not let out.
  if (share.access === "read") {
    const rules = await downloadRules(sql, ownerId, userId);
    if (rules.allows(target) && origins.some((from) => !rules.allows(from)))
      throw new VaultError("Desde esa carpeta no se puede descargar, y ahí sí se podría.", 403);
  }

  const above = await Promise.all(origins.map((id) => portfolioLineage(sql, ownerId, id)));
  const entered = (await portfolioLineage(sql, ownerId, target)).filter(
    (id) => !above.every((lineage) => lineage.includes(id)),
  );
  const movedFolderIds = lines(movingFolders.flatMap((row) => branches.get(row.id)!));
  const movedDocIds = lines(movingDocs.map((row) => row.id));
  const sizes = await sql<{ uploader: string; bytes: unknown }>`
    select coalesce(uploaded_by, user_id) as uploader, coalesce(sum(file_size), 0)::bigint as bytes
    from vault_doc
    where user_id = ${ownerId} and kind = 'file'
      and (portfolio_id = any(string_to_array(${movedFolderIds}, E'\\n'))
        or id = any(string_to_array(${movedDocIds}, E'\\n')))
    group by 1
  `;
  const full = await checkMove(sql, {
    ownerId,
    entered,
    moved: sizes.map((row) => ({ uploader: row.uploader, bytes: Number(row.bytes) })),
  });
  if (full) throw new VaultError(full, 409);

  await sql.transaction(async (tx) => {
    const rev = await nextRevision(tx, ownerId);
    await tx`
      update vault_portfolio set parent_id = ${target}, rev = ${rev}
      where user_id = ${ownerId} and not deleted
        and id = any(string_to_array(${lines(movingFolders.map((row) => row.id))}, E'\\n'))
    `;
    await tx`
      update vault_doc set portfolio_id = ${target}, rev = ${rev}, updated_by = ${input.actor},
        updated_at = greatest(${Date.now()}::bigint, updated_at + 1)
      where user_id = ${ownerId} and not deleted
        and id = any(string_to_array(${movedDocIds}, E'\\n'))
    `;
  });
  // What is inside a folder that moved may have another level now, without having changed.
  if (movingFolders.length > 0 && (await classesOf(sql, ownerId)).any)
    await reindexOwner(sql, ownerId);
  return skipped;
}
