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

/** One recorded stamp: the PDF it was applied to and the PDF it produced. */
export type Stamp = { before: string | null; after: string };

/**
 * Copies of a PDF under another key (a restored version, a reverted stamp): copy key -> source
 * key. Following them leads back to the key a stamp recorded.
 */
export type FileCopies = ReadonlyMap<string, string>;

/** The key a copy chain leads to (the key itself when it is no copy). */
export function originalKey(key: string, copies: FileCopies): string {
  let current = key;
  const seen = new Set<string>();
  while (copies.has(current) && !seen.has(current)) {
    seen.add(current);
    current = copies.get(current) ?? current;
  }
  return current;
}

/**
 * Every PDF key the current file descends from: its copy chain, then the stamp that produced it
 * and the file under that stamp, and so on. A stamp is part of the current PDF exactly when its
 * result is in this set, whatever was restored or reverted in between.
 */
export function stampLineage(currentKey: string, stamps: Stamp[], copies: FileCopies): Set<string> {
  const lineage = new Set<string>();
  let key: string | null = currentKey;
  while (key && !lineage.has(key)) {
    lineage.add(key);
    const original = originalKey(key, copies);
    if (original !== key) {
      key = original;
      continue;
    }
    const stamp = stamps.find((item) => item.after === key);
    key = stamp?.before ?? null;
  }
  return lineage;
}

/** Whether a stamp is still part of the current PDF. */
export function stampPresent(
  stampKey: string,
  currentKey: string,
  stamps: Stamp[],
  copies: FileCopies,
): boolean {
  return stampLineage(currentKey, stamps, copies).has(stampKey);
}

/**
 * A signed request whose stamp is no longer part of the current PDF. With a recorded stamp this
 * is decided per request from the lineage; requests signed before stamps were recorded fall back
 * to the document-wide last stamped file (head).
 */
export function signatureStale(input: {
  status: string;
  stampKey: string | null;
  currentKey: string;
  head: string;
  stamps: Stamp[];
  copies: FileCopies;
}): boolean {
  if (input.status !== "signed") return false;
  if (input.stampKey)
    return !stampPresent(input.stampKey, input.currentKey, input.stamps, input.copies);
  return input.head !== "" && input.head !== input.currentKey;
}

/**
 * What rejecting a signed request does to the file.
 * - revert: the current PDF is this stamp's result (or a copy of it) and the file before it is
 *   known: put that file back as a new version, which takes the stamp out.
 * - later: another stamp sits on top of this one in the current PDF's lineage; reverting would
 *   erase it too, so that signature must be rejected first.
 * - reopen: the current PDF does not contain this stamp (restored, reverted, or a request from
 *   before stamps were tracked): leave the file as it is and only reopen the request. A retry
 *   after a reversal that went through also lands here, so retrying is safe.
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
  /** Every recorded stamp of the document, this one included. */
  stamps: Stamp[];
  copies: FileCopies;
}): RejectPlan {
  if (input.status !== "signed" || !input.stampKey) return "reopen";
  if (originalKey(input.currentKey, input.copies) === input.stampKey)
    return input.beforeKey ? "revert" : "reopen";
  if (stampPresent(input.stampKey, input.currentKey, input.stamps, input.copies)) return "later";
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
