import type { Sql } from "@/lib/db";
import { TABLE_EXTENSION } from "@/domain/vault/table";
import { grantedDocOwner, mayTakeDocument, readableShared, sharedWith } from "./share";
import { tableDocument } from "./table";
import type { tableAccess } from "./table-access";
import type { Viewer } from "./table-refs";

/**
 * The tables an application shows, for whoever opens it. Most are beside it: in the same vault, or
 * in the same share. Others are of somebody who shared them, or of a workspace: the design says
 * whose they are, and each person sees the ones they could open by themselves. Being in the
 * application gives nobody access to a table.
 */

export type AppAccess = NonNullable<Awaited<ReturnType<typeof tableAccess>>>;

export type FoundTable = {
  title: string;
  ownerId: string;
  viewer: Viewer;
  /** Whether what it shows may leave Grafito, on paper for one. */
  taken: boolean;
};

/** Finds tables for one person; what is shared with them is asked for once, if at all. */
export function appTables(ctx: AppAccess) {
  const { sql, viewer } = ctx;
  const { userId } = viewer;
  let shares: ReturnType<typeof sharedWith> | undefined;
  return async (tableId: string, owner?: string): Promise<FoundTable | null> => {
    const ownerId = owner ?? ctx.ownerId;
    const found = async (rest: Pick<FoundTable, "viewer" | "taken">) => {
      const table = await tableDocument(sql, ownerId, tableId);
      return table && { title: table.title, ownerId, ...rest };
    };
    if (ownerId === ctx.ownerId && (!viewer.reads || (await viewer.reads(tableId))))
      return found({ viewer, taken: true });
    const plain: Viewer = { userId, calendar: viewer.calendar };
    if (ownerId === userId) return found({ viewer: plain, taken: true });
    for (const share of await (shares ??= sharedWith(sql, userId))) {
      if (share.ownerId !== ownerId) continue;
      const reads = async (id: string) =>
        (await grantedDocOwner(sql, userId, share.id, id)) === ownerId;
      if (await reads(tableId))
        return found({
          viewer: { ...plain, reads },
          taken: await mayTakeDocument(sql, userId, share.id, tableId),
        });
    }
    return null;
  };
}

/** A table shared with somebody, to choose it for an application of their own. */
export type SharedTable = { id: string; ownerId: string; title: string; place: string };

const MOST = 500;

export async function sharedTables(sql: Sql, userId: string): Promise<SharedTable[]> {
  const shares = new Map((await sharedWith(sql, userId)).map((share) => [share.id, share]));
  const list: SharedTable[] = [];
  for (const [ownerId, readable] of await readableShared(sql, userId)) {
    const rows = await sql<{ id: string; title: string }>`
      select id, title from vault_doc
      where user_id = ${ownerId} and not deleted and lower(file_name) like ${`%${TABLE_EXTENSION}`}
      order by title
    `;
    for (const { id, title } of rows) {
      const share = shares.get(readable(id) ?? "");
      if (!share) continue;
      const place = share.kind === "document" ? share.ownerName : share.title;
      list.push({ id, ownerId, title, place });
    }
  }
  return list.sort((a, b) => a.title.localeCompare(b.title, "es")).slice(0, MOST);
}
