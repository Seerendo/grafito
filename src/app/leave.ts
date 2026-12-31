import { clearAccountProfile } from "@/app/account-profile";
import { forgetAlerts } from "@/app/calendar/alerts";
import { stopLive } from "@/app/live";
import { clearPermissions } from "@/app/permissions";
import { clearMyShares } from "@/app/shares";
import { useSharedView } from "@/app/shared-view";
import { useTrashView } from "@/app/trash-view";
import { clearHeldAdmin } from "@/app/vault-hold";
import { isLarge } from "@/app/vault/large-copy";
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
    await useVault.getState().openVaultFor(forget);
    if (!(await sentEverything(forget))) return false;
  }
  // A big vault's copy goes on every sign-out, as it did when it could not be kept at all,
  // unless the server lacks something of it.
  const owner = useVault.getState().owner;
  const big = !forget && owner && isLarge(owner) && (await sentEverything(owner)) ? owner : null;
  try {
    await revokeOwnLease();
  } catch {
    /* The session was already absent. */
  }
  useVault.getState().closeVault();
  if (big) {
    await forgetVault(big);
    forgetSync(big);
  }
  if (forget) {
    await forgetVault(forget);
    forgetSync(forget);
    forgetAlerts(forget);
  }
  stopLive();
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
