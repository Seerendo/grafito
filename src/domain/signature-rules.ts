/**
 * Who may do what with a PDF signature rectangle, shared by the server checks and the viewer's
 * buttons. A restored or edited PDF can lose a stamp while its request still reads "signed", so
 * nothing here may leave the file owner without a way to remove, reopen or place a rectangle.
 */

export type SignatureState = "pending" | "signed" | "declined";

/**
 * Deleting a rectangle: editors (canRequest) delete pending ones; the file owner deletes any,
 * signed and declined included, because after a version restore those may no longer match the
 * PDF.
 */
export function canRemoveBox(input: {
  status: string;
  canRequest: boolean;
  isOwner: boolean;
}): boolean {
  if (input.isOwner) return true;
  return input.status === "pending" && input.canRequest;
}

/**
 * Rejecting a signature empties its rectangle and makes it pending again: only the file owner,
 * and only for an answered request (a pending one has nothing to reject; use remove).
 */
export function canRejectSignature(input: { status: string; isOwner: boolean }): boolean {
  return input.isOwner && (input.status === "signed" || input.status === "declined");
}

/**
 * Placing a new rectangle for a signer is refused only while that signer's stamp is still part
 * of the current PDF. A stale signature (the PDF changed after the last stamp, as after
 * restoring an earlier version) no longer blocks a new request.
 */
export function placementBlocked(rows: { status: string; stale: boolean }[]): boolean {
  return rows.some((row) => row.status === "signed" && !row.stale);
}

/**
 * What rejecting a signed request does to the file.
 * - revert: the current PDF is this stamp's result and the file before it is known: put that
 *   file back as a new version, which takes the stamp out.
 * - later: another stamp was made on top of this one; reverting would erase it too, so the
 *   later signatures must be rejected first.
 * - reopen: the current PDF is not this stamp's result (restored, edited, or a request from
 *   before stamps were tracked): leave the file as it is and only reopen the request.
 */
export type RejectPlan = "revert" | "later" | "reopen";

export function rejectPlan(input: {
  status: string;
  /** The document's current file key. */
  currentKey: string;
  /** File key this request's stamp produced, if recorded. */
  stampKey: string | null;
  /** File key before this request's stamp, if known. */
  beforeKey: string | null;
  /** File keys other signed requests of the same document produced. */
  otherStampKeys: string[];
}): RejectPlan {
  if (input.status !== "signed" || !input.stampKey) return "reopen";
  if (input.currentKey === input.stampKey) return input.beforeKey ? "revert" : "reopen";
  if (input.otherStampKeys.includes(input.currentKey)) return "later";
  return "reopen";
}

export type BoxActions = { sign: boolean; decline: boolean; remove: boolean; reject: boolean };

/** Buttons drawn on one rectangle for the viewer. */
export function boxActions(
  box: { status: string; mine: boolean },
  viewer: { canPlace: boolean; isOwner: boolean },
): BoxActions {
  const pending = box.status === "pending";
  return {
    sign: pending && box.mine,
    decline: pending && box.mine,
    remove: canRemoveBox({
      status: box.status,
      canRequest: viewer.canPlace,
      isOwner: viewer.isOwner,
    }),
    reject: canRejectSignature({ status: box.status, isOwner: viewer.isOwner }),
  };
}
