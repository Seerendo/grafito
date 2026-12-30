import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { allows, profileAt, readUserProfile } from "@/server/profile";
import { editableTarget, grantedDocOwner } from "@/server/share";
import type { Viewer } from "@/server/table-refs";

/**
 * Who may read or change a table (or an application on tables), as with notes. To change it their
 * role also needs `key`; without it, or with its module off, it is read.
 */
export async function tableAccess(
  userId: string,
  input: { docId: string; shareId?: string },
  write: boolean,
  key: PermissionKey = PERMISSION.tablesUse,
) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const actor = profile.displayName || profile.loginName;
  if (!allows(profile, PERMISSION.notesRead)) return null;
  const edits = allows(profile, PERMISSION.notesEdit);
  const viewer: Viewer = { userId, calendar: allows(profile, PERMISSION.calendarUse) };
  const { docId, shareId } = input;
  let editable = edits;
  let ownerId: string | null = userId;
  if (shareId) {
    // Another table its relations point to: only what this person can open through the same share.
    viewer.reads = async (tableId: string) =>
      tableId === docId || (await grantedDocOwner(sql, userId, shareId, tableId)) !== null;
    const target = edits ? await editableTarget(sql, userId, shareId, docId) : null;
    editable = Boolean(target);
    ownerId = target?.ownerId ?? (await grantedDocOwner(sql, userId, shareId, docId));
  }
  if (!ownerId) return null;
  /** Whether their role has what it takes where it is, whatever this document lets them. */
  const may = allows(await profileAt(sql, profile, ownerId), key);
  const canEdit = editable && may;
  return write && !canEdit ? null : { sql, ownerId, canEdit, actor, viewer, may };
}
