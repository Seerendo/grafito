import { clearAccountProfile } from "@/app/account-profile";
import { forgetAlerts } from "@/app/calendar/alerts";
import { stopChat } from "@/app/chat/live";
import { clearPermissions } from "@/app/permissions";
import { clearMyShares } from "@/app/shares";
import { useSharedView } from "@/app/shared-view";
import { useTrashView } from "@/app/trash-view";
import { clearHeldAdmin } from "@/app/vault-hold";
import { pendingDeletes } from "@/app/vault/pending-deletes";
import { forgetVault, useVault } from "@/app/vault/store";
import { forgetSync, syncStatus, syncVault } from "@/app/vault/sync";
import { signOut } from "@/lib/auth/client";
import { revokeOwnLease } from "@/server/session.functions";

/**
 * Send what is left and tell whether this browser's copy of the vault can go. Not while the
 * server lacks something: an edit, a deletion or a conflict to settle.
 */
async function sentEverything(userId: string): Promise<boolean> {
  await syncVault(userId);
  const pending = pendingDeletes(userId);
  return (
    syncStatus() === "idle" &&
    Object.keys(useVault.getState().conflicts).length === 0 &&
    Object.keys(pending.docs).length + Object.keys(pending.portfolios).length === 0
  );
}

/**
 * Sign out. With the person's id in `forget`, also remove their vault from this browser; false,
 * and nothing is closed, while the server lacks something of it.
 */
export async function leaveApp(forget?: string): Promise<boolean> {
  if (forget) {
    useVault.getState().openVaultFor(forget);
    if (!(await sentEverything(forget))) return false;
  }
  try {
    await revokeOwnLease();
  } catch {
    /* The session was already absent. */
  }
  useVault.getState().closeVault();
  if (forget) {
    forgetVault(forget);
    forgetSync(forget);
    forgetAlerts(forget);
  }
  stopChat();
  clearPermissions();
  clearMyShares();
  useSharedView.getState().closeShared();
  useTrashView.getState().setOpen(false);
  clearHeldAdmin();
  clearAccountProfile();
  try {
    await signOut("/");
  } catch {
    window.location.replace("/");
  }
  return true;
}
