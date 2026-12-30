import { PERMISSION, type PermissionKey } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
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
  /** Whether their role has what it takes, whatever this document lets them. */
  const may = allows(profile, key);
  const mayRead = allows(profile, PERMISSION.notesRead);
  const mayEdit = allows(profile, PERMISSION.notesEdit) && may;
  if (!mayRead || (write && !mayEdit)) return null;
  const viewer: Viewer = { userId, calendar: allows(profile, PERMISSION.calendarUse) };
  if (!input.shareId) return { sql, ownerId: userId, canEdit: mayEdit, actor, viewer, may };
  const { shareId } = input;
  // Another table its relations point to: only what this person can open through the same share.
  viewer.reads = async (tableId: string) =>
    tableId === input.docId || (await grantedDocOwner(sql, userId, shareId, tableId)) !== null;
  const editable = mayEdit ? await editableTarget(sql, userId, input.shareId, input.docId) : null;
  if (write)
    return editable ? { sql, ownerId: editable.ownerId, canEdit: true, actor, viewer, may } : null;
  const ownerId =
    editable?.ownerId ?? (await grantedDocOwner(sql, userId, input.shareId, input.docId));
  return ownerId ? { sql, ownerId, canEdit: Boolean(editable), actor, viewer, may } : null;
}
