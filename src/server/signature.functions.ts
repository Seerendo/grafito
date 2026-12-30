import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { recordAudit } from "@/server/audit";
import { allows, inRole, profileAt, readUserProfile } from "@/server/profile";
import {
  canRequestSignatures,
  decideSignature,
  listSignatures,
  pendingSignatures,
  placeSignatureBox,
  rejectSignatureBox,
  removeSignatureBox,
  requestSignatures,
  signPdfBox,
  signatureCandidates,
  signatureOwner,
} from "@/server/signature";
import { signingCopyOf, signingShare } from "@/server/signature-copy";

/**
 * Readers see signature tracking; editors request signatures; only requested recipients may
 * sign or decline. The file owner may remove any rectangle and reject a given signature.
 */

const id = z.string().min(1).max(80);
const target = z.object({ docId: id, shareId: id.optional() });

async function context(userId: string, docId: string, shareId?: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  const ownerId = allows(profile, PERMISSION.notesRead)
    ? await signatureOwner(sql, userId, docId, shareId)
    : null;
  const there = ownerId ? await profileAt(sql, profile, ownerId) : profile;
  const canRequest =
    ownerId && allows(there, PERMISSION.signaturesUse)
      ? await canRequestSignatures(sql, userId, ownerId, docId, shareId)
      : false;
  return {
    sql,
    profile,
    ownerId,
    canRequest,
    off: Boolean(there.off?.includes(PERMISSION.signaturesUse)),
  };
}

export const signatureState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, off, ownerId, canRequest } = await context(auth.userId, data.docId, data.shareId);
    // Off, the PDF is seen as it is, with what was stamped in it.
    if (!ownerId || off)
      return { ok: false as const, canRequest: false, isOwner: false, rows: [], copy: null };
    const rows = await listSignatures(sql, ownerId, data.docId);
    // The original says where its signatures are, to whoever can open that copy.
    const made = await signingCopyOf(sql, ownerId, data.docId);
    const through = made ? await signingShare(sql, ownerId, data.shareId, made.docId) : undefined;
    const copy =
      made && (await signatureOwner(sql, auth.userId, made.docId, through)) === ownerId
        ? { docId: made.docId, title: made.title, shareId: through ?? null }
        : null;
    return {
      ok: true as const,
      canRequest,
      isOwner: ownerId === auth.userId,
      rows: rows.map((row) => ({ ...row, mine: row.signerId === auth.userId })),
      copy,
    };
  });

/** Eligible recipients already have document access, including its owner; never list all users. */
export const signaturePeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, ownerId, canRequest } = await context(auth.userId, data.docId, data.shareId);
    if (!ownerId || !canRequest) return [];
    return signatureCandidates(sql, ownerId, data.docId, auth.userId);
  });

export const askSignatures = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    target.extend({ userIds: z.array(id).min(1).max(50) }).parse(input),
  )
  .handler(async ({ context: auth, data }) => {
    const { sql, profile, ownerId, canRequest } = await context(
      auth.userId,
      data.docId,
      data.shareId,
    );
    if (!ownerId || !canRequest)
      return { ok: false as const, error: "No puedes pedir firmas en este documento." };
    const { blocked } = await requestSignatures(sql, {
      ownerId,
      docId: data.docId,
      requesterId: auth.userId,
      requesterName: profile.displayName || profile.loginName || "Alguien",
      userIds: data.userIds,
    });
    return { ok: true as const, blocked };
  });

export const answerSignature = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id,
        status: z.enum(["signed", "declined"]),
        note: z.string().trim().max(500).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context: auth, data }) => {
    const sql = await requireLease(auth.userId);
    // Saying no is always possible.
    if (
      data.status === "signed" &&
      !inRole(await readUserProfile(sql, auth.userId), PERMISSION.signaturesUse)
    )
      return { ok: false as const, error: "Tu rol no puede firmar." };
    return decideSignature(sql, {
      userId: auth.userId,
      id: data.id,
      status: data.status,
      note: data.note ?? "",
    });
  });

const box = z.object({
  page: z.number().int().min(1).max(500),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});

/** Owner or PDF editor places a recipient's rectangle; the answer says on which document. */
export const placeSignature = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ userId: id, box }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, profile, ownerId, canRequest } = await context(
      auth.userId,
      data.docId,
      data.shareId,
    );
    if (!ownerId || !canRequest)
      return { ok: false as const, error: "No puedes pedir firmas en este documento." };
    const result = await placeSignatureBox(sql, {
      ownerId,
      docId: data.docId,
      requesterId: auth.userId,
      requesterName: profile.displayName || profile.loginName || "Alguien",
      signerId: data.userId,
      box: data.box,
    });
    if (!result.ok) return result;
    const shareId = await signingShare(sql, ownerId, data.shareId, result.docId);
    return { ok: true as const, docId: result.docId, shareId: shareId ?? null };
  });

/**
 * Remove a rectangle: editors remove pending ones, the file owner any (a signed one loses its
 * stamp first when the PDF still is that stamp's result).
 */
export const removeSignature = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ signatureId: id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, profile, ownerId, canRequest } = await context(
      auth.userId,
      data.docId,
      data.shareId,
    );
    // Removing a signed rectangle can revert its stamp, an edit of the file: owners need notesEdit.
    const isOwner = ownerId === auth.userId && allows(profile, PERMISSION.notesEdit);
    if (!ownerId || (!canRequest && !isOwner))
      return { ok: false as const, error: "No puedes pedir firmas en este documento." };
    return removeSignatureBox(sql, {
      ownerId,
      docId: data.docId,
      id: data.signatureId,
      isOwner,
      canRequest,
      actor: profile.displayName || profile.loginName || "Alguien",
      actorId: auth.userId,
    });
  });

/**
 * The file owner rejects a signature: the stamp comes out of the PDF when possible and the
 * rectangle is pending again. Owner only, audited either way.
 */
export const rejectSignature = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ signatureId: id }).parse(input))
  .handler(async ({ context: auth, data }) => {
    const { sql, profile, ownerId } = await context(auth.userId, data.docId, data.shareId);
    const actor = profile.displayName || profile.loginName || "Alguien";
    // Best effort: a failed audit write must not report a committed rejection as failed.
    const audit = (outcome: "ok" | "denied" | "error", detail: string) =>
      recordAudit(sql, {
        actorId: auth.userId,
        actorName: actor,
        action: "signature.reject",
        outcome,
        area: "signatures",
        target: `${data.docId}:${data.signatureId}`,
        detail,
      }).catch((error: unknown) => console.error("[signature] audit write failed", error));
    if (!ownerId || ownerId !== auth.userId || !allows(profile, PERMISSION.notesEdit)) {
      await audit("denied", "not the file owner");
      return { ok: false as const, error: "Solo el dueño del archivo puede rechazar firmas." };
    }
    let result: Awaited<ReturnType<typeof rejectSignatureBox>>;
    try {
      result = await rejectSignatureBox(sql, {
        ownerId,
        docId: data.docId,
        id: data.signatureId,
        actor,
        actorId: auth.userId,
      });
    } catch (error) {
      await audit("error", error instanceof Error ? error.message : "unexpected failure");
      throw error;
    }
    if (!result.ok) {
      await audit("error", result.error);
      return result;
    }
    await audit(
      "ok",
      `${result.previous} signature of ${result.signerName} reopened${result.reverted ? ", stamp removed from the PDF" : ""}`,
    );
    return { ok: true as const, reverted: result.reverted };
  });

/** Each recipient signs once using an image or .p12. Do not retain image, certificate or password. */
export const signPdf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id,
        shareId: id.optional(),
        image: z.string().min(32).max(700_000).optional(),
        p12: z.string().min(32).max(4_000_000).optional(),
        password: z.string().max(500).optional(),
      })
      .refine((value) => Boolean(value.image) !== Boolean(value.p12))
      .parse(input),
  )
  .handler(async ({ context: auth, data }) => {
    const sql = await requireLease(auth.userId);
    const profile = await readUserProfile(sql, auth.userId);
    if (!allows(profile, PERMISSION.notesRead))
      return { ok: false as const, error: "Ya no tienes acceso a este documento." };
    if (!inRole(profile, PERMISSION.signaturesUse))
      return { ok: false as const, error: "Tu rol no puede firmar." };
    const result = await signPdfBox(sql, {
      userId: auth.userId,
      userName: profile.displayName || profile.loginName || "Alguien",
      id: data.id,
      image: data.image,
      p12: data.p12,
      password: data.password,
    });
    if (!result.ok) return result;
    const shareId = await signingShare(sql, result.ownerId, data.shareId, result.docId);
    return { ok: true as const, docId: result.docId, shareId: shareId ?? null };
  });

export const myPendingSignatures = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context: auth }) => {
    const sql = await requireLease(auth.userId);
    const profile = await readUserProfile(sql, auth.userId);
    if (!allows(profile, PERMISSION.notesRead) || !inRole(profile, PERMISSION.signaturesUse))
      return [];
    return pendingSignatures(sql, auth.userId);
  });
