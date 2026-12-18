import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { grantedDocOwner, shareForUser } from "@/server/share";
import { subtree } from "@/server/space";
import { workspaceByOwner, workspaceGrants } from "@/server/workspace";

/**
 * What the shared tree does not carry about one of its items: its size and when it was created.
 * Only what the caller can read counts, as in the tree.
 */

const id = z.string().min(1).max(80);

export const sharedProperties = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ shareId: id, kind: z.enum(["document", "portfolio"]), id }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, PERMISSION.notesRead)) return null;
    if (data.kind === "document") {
      const ownerId = await grantedDocOwner(sql, context.userId, data.shareId, data.id);
      if (!ownerId) return null;
      const rows = await sql<{ bytes: unknown; created_at: unknown }>`
        select case when kind = 'file' then file_size else octet_length(content) end as bytes,
          created_at
        from vault_doc where user_id = ${ownerId} and id = ${data.id} and not deleted
      `;
      const row = rows[0];
      if (!row) return null;
      return {
        bytes: row.bytes == null ? null : Number(row.bytes),
        createdAt: Number(row.created_at),
      };
    }
    const share = await shareForUser(sql, context.userId, data.shareId);
    if (!share || share.kind !== "portfolio") return null;
    if (!(await subtree(sql, share.ownerId, share.targetId)).includes(data.id)) return null;
    let folders = await subtree(sql, share.ownerId, data.id);
    if (share.access === "read" && (await workspaceByOwner(sql, share.ownerId))) {
      const seen = new Set(
        (await workspaceGrants(sql, share.ownerId, context.userId)).map(([folder]) => folder),
      );
      folders = folders.filter((folder) => seen.has(folder));
    }
    const rows = await sql<{ bytes: unknown }>`
      select coalesce(sum(case when kind = 'file' then file_size else octet_length(content) end), 0)
        as bytes
      from vault_doc
      where user_id = ${share.ownerId} and not deleted
        and portfolio_id = any(string_to_array(${folders.join("\n")}, E'\\n'))
    `;
    return { bytes: Number(rows[0]?.bytes ?? 0), createdAt: null };
  });
