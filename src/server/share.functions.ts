import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { OFFERS_AT_ONCE } from "@/domain/federation/offers";
import { PERMISSION } from "@/domain/permissions";
import { personName } from "@/server/access-trace";
import { BLOCKED, linkAllowed } from "@/server/classification";
import { requireLease } from "@/server/lease";
import { deliverNotice } from "@/server/notify";
import { inRole, isSystemAdmin, readUserProfile } from "@/server/profile";
import { VaultError } from "@/server/vault";
import {
  administeredOrgs,
  orgShareMembers,
  orgShares,
  publicFoldersAbove,
  publishBranch,
  setOrgShareDefault,
  setOrgShareMember,
  setPublicExclusion,
} from "@/server/share-admin";
import { PAGE, peopleBelow, peopleNames } from "@/server/people";
import { isTextAnchor } from "@/domain/vault/anchor";
import type { ManualLink } from "@/domain/vault/types";
import { NOT_YOURS, sharer, sharerFor } from "@/server/share-access";
import {
  dateOffers,
  offerPlaces,
  offersRefused,
  arrivedBy,
  offersWait,
  sendOffers,
  shownOffers,
  withdrawOffer,
} from "@/server/federation/offers";
import { changeSharedLink } from "@/server/shared-link";
import {
  ownerShares,
  opensOutside,
  ownsTarget,
  revokeShareLink,
  revokeShareSubject,
  shareActivity,
  peopleQuery,
  shareCandidates,
  shareOrgCandidates,
  sharedDocText,
  sharedWith,
  NO_OUTSIDE,
  writePublished,
  writeShare,
} from "@/server/share";
import { closedAt } from "@/server/switches";

/** Sharing server functions; see server/share.ts. */

const id = z.string().min(1).max(80);

/** About 1.5 MB per data-URL file, allowing headroom over the legacy upload limit. */
const MAX_FILE_DATA = 1_500_000;

const publishedDoc = z.object({
  id,
  title: z.string().max(200),
  kind: z.enum(["markdown", "file"]),
  portfolioId: id.nullable(),
  content: z.string().max(400_000),
  file: z
    .object({
      name: z.string().max(200),
      mime: z.string().max(120),
      dataUrl: z.string().max(MAX_FILE_DATA).optional(),
    })
    .nullable(),
  updatedBy: z.string().max(80),
  updatedAt: z.string().max(40),
});

const publishedPortfolio = z.object({ id, name: z.string().max(120), parentId: id.nullable() });

/** User-owned shares and their recipients; with `via`, those of the workspace they run. */
export const myShares = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ via: id.optional() }).parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via);
    if (!owner) return [];
    return ownerShares(owner.sql, owner.ownerId);
  });

/** Available user recipients. */
export const shareUsers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => peopleQuery.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, canShare, outside } = await sharer(context.userId);
    if (!canShare) return [];
    return shareCandidates(sql, context.userId, data.query, data.keep, outside);
  });

/** Available organization recipients. */
export const shareOrgs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, canShare } = await sharer(context.userId);
    if (!canShare) return [];
    return shareOrgCandidates(sql, context.userId);
  });

/** Change visibility of an owned note or portfolio. */
export const setShare = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["document", "portfolio"]),
        targetId: id,
        title: z.string().max(200),
        visibility: z.enum(["private", "shared", "public"]),
        access: z.enum(["read", "edit", "admin"]).default("read"),
        userIds: z.array(id).max(200),
        orgIds: z.array(id).max(200).default([]),
        /** Somebody of another instance who has never been here, by the user they have there. */
        offers: z
          .array(z.object({ instanceId: z.uuid(), login: z.string().max(100) }))
          .max(OFFERS_AT_ONCE)
          .default([]),
        /** Whom the dialog knew to have it: somebody who came in meanwhile is not taken out. */
        known: z.array(id).max(500).optional(),
        expiresAt: z.number().int().nullable().optional(),
        linkExpiresAt: z.number().int().nullable().optional(),
        /** A public folder: give everything inside it a public link of its own too. */
        replicate: z.boolean().default(false),
        via: id.optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner) return { ok: false as const, error: NOT_YOURS };
    const { sql, canShare, ownerId } = owner;
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    if (ownerId !== context.userId && !(await ownsTarget(sql, ownerId, data)))
      return { ok: false as const, error: "Eso ya no está." };
    const offers = data.visibility === "shared" ? data.offers : [];
    const before =
      data.visibility === "shared"
        ? (await ownerShares(sql, ownerId)).find(
            (share) => share.kind === data.kind && share.targetId === data.targetId,
          )
        : undefined;
    if (before && data.known) {
      const seen = new Set([...data.known, ...data.userIds]);
      data.userIds.push(...(await arrivedBy(sql, before.id)).filter((one) => !seen.has(one)));
    }
    if (
      data.visibility === "shared" &&
      ![data.userIds, data.orgIds, offers].some((to) => to.length)
    ) {
      if (!before || !(await offersWait(sql, before.id)))
        return { ok: false as const, error: "Elige al menos un usuario u organización." };
    }
    if (offers.length) {
      const refused = !owner.outside
        ? NO_OUTSIDE
        : !(await opensOutside(sql, ownerId, data))
          ? BLOCKED.outside
          : await offersRefused(sql, context.userId, offers);
      if (refused) return { ok: false as const, error: refused };
    }
    if (
      data.visibility === "public" &&
      !(await linkAllowed(sql, ownerId, data.kind, data.targetId))
    )
      return { ok: false as const, error: BLOCKED.publicLink };
    const written = await writeShare(sql, ownerId, { ...data, outside: owner.outside }).catch(
      (error: unknown) => {
        if (error instanceof VaultError) return error.message;
        throw error;
      },
    );
    if (typeof written === "string") return { ok: false as const, error: written };
    if (written.shareId && data.visibility === "shared") {
      if (data.expiresAt !== undefined) await dateOffers(sql, written.shareId, data.expiresAt);
      if (offers.length)
        await sendOffers(sql, {
          shareId: written.shareId,
          sender: { id: context.userId, name: await personName(sql, context.userId) },
          offers,
          expiresAt: data.expiresAt ?? null,
        });
    }
    const branch =
      data.visibility === "public" && data.replicate && data.kind === "portfolio"
        ? await publishBranch(sql, ownerId, data.targetId, (target) =>
            linkAllowed(sql, ownerId, target.kind, target.targetId),
          )
        : null;
    const notice =
      written.shareId && (written.addedUserIds.length > 0 || written.addedOrgIds.length > 0)
        ? await deliverNotice(sql, {
            actorId: context.userId,
            actorName: await personName(sql, context.userId),
            title: data.title,
            path: `/shared/${written.shareId}`,
            userIds: written.addedUserIds,
            orgIds: written.addedOrgIds,
            kind: "share",
          })
        : { missing: [] as string[], mailed: 0, failed: 0, mailOff: false };
    return { ok: true as const, shares: await ownerShares(sql, ownerId), notice, branch };
  });

const target = z.object({
  kind: z.enum(["document", "portfolio"]),
  targetId: id,
  via: id.optional(),
});

/** To which instances this may be offered, and the offers of it that nobody took. */
export const shareOutside = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner?.canShare) return { places: [], offers: [], arrived: [] };
    const { sql, ownerId } = owner;
    const there = (await ownerShares(sql, ownerId)).find(
      (share) => share.kind === data.kind && share.targetId === data.targetId,
    );
    return {
      places: owner.outside ? await offerPlaces(sql) : [],
      offers: there ? await shownOffers(sql, there.id) : [],
      /** Who took one: whoever has the dialog open may not know of them yet. */
      arrived: there ? await arrivedBy(sql, there.id) : [],
    };
  });

/** Take back an offer that nobody took yet: the permission to share outside is not needed for it. */
export const withdrawShareOffer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ offerId: z.uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner) return { ok: false as const, error: NOT_YOURS };
    const { sql, canShare, ownerId } = owner;
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    const there = (await ownerShares(sql, ownerId)).find(
      (share) => share.kind === data.kind && share.targetId === data.targetId,
    );
    if (!there) return { ok: false as const, error: "Eso ya no está." };
    const done = await withdrawOffer(
      sql,
      there.id,
      data.offerId,
      await personName(sql, context.userId),
    );
    return done.ok ? { ok: true as const, offers: await shownOffers(sql, there.id) } : done;
  });

/** Remove a recipient and archive its grant interval. */
export const revokeShareGrant = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    target.extend({ subjectKind: z.enum(["user", "org"]), subjectId: id }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner) return { ok: false as const, error: NOT_YOURS };
    const { sql, canShare, ownerId } = owner;
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    const done = await revokeShareSubject(sql, ownerId, data);
    if (!done) return { ok: false as const, error: "Ese permiso ya no está." };
    return { ok: true as const, shares: await ownerShares(sql, ownerId) };
  });

/** Revoke the public link; access requires creating a new one. */
export const revokePublicShare = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner) return { ok: false as const, error: NOT_YOURS };
    const { sql, canShare, ownerId } = owner;
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    const done = await revokeShareLink(sql, ownerId, data);
    if (!done) return { ok: false as const, error: "No hay un enlace que revocar." };
    return { ok: true as const, shares: await ownerShares(sql, ownerId) };
  });

/** Grant periods and recent openings for an owned share. */
export const shareTrail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner?.canShare) return { periods: [], events: [] };
    return shareActivity(owner.sql, owner.ownerId, data);
  });

/** The published folders whose public link shows an item, and whether it was taken out. */
export const publicPlaces = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner?.canShare) return [];
    return publicFoldersAbove(owner.sql, owner.ownerId, data);
  });

/**
 * Take an item out of the public links of the folders above it (making it private: its own
 * public links go too), or put it back in them.
 */
export const setPublicExcluded = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ excluded: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const owner = await sharerFor(context.userId, data.via, data);
    if (!owner) return { ok: false as const, error: NOT_YOURS };
    const { sql, canShare, ownerId } = owner;
    if (!canShare) return { ok: false as const, error: "Tu rol no permite compartir." };
    if (!(await ownsTarget(sql, ownerId, data)))
      return { ok: false as const, error: "Eso ya no está." };
    const done = await setPublicExclusion(sql, ownerId, data, data.excluded);
    for (const item of done.unpublish)
      await writeShare(sql, ownerId, {
        ...item,
        title: "",
        visibility: "private",
        access: "read",
        userIds: [],
        orgIds: [],
      });
    return {
      ok: true as const,
      shares: await ownerShares(sql, ownerId),
      places: await publicFoldersAbove(sql, ownerId, data),
    };
  });

/** Publish the owner's read-only shared-content backup. */
export const publishShared = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        documentIds: z.array(id).max(5000),
        portfolios: z.array(publishedPortfolio).max(2000),
        documents: z.array(publishedDoc).max(500),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await writePublished(sql, context.userId, data);
    return { ok: true as const, shares: await ownerShares(sql, context.userId) };
  });

/** Items shared with the current user. */
export const sharedWithMe = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    // Owner IDs are needed server-side by the MCP tools, not by the browser.
    const shares = await sharedWith(sql, context.userId);
    return Promise.all(
      shares.map(async (item) => ({
        id: item.id,
        kind: item.kind,
        title: item.title,
        ownerName: item.ownerName,
        access: item.access,
        workspace: item.workspace,
        /** What makes documents and is off where it is. */
        closed: (await closedAt(sql, item.ownerId)).closed,
      })),
    );
  });

/** Fetch shared document text on opening; tree payloads omit it. */
export const sharedDocContent = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ shareId: id, docId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    return sharedDocText(sql, { userId: context.userId, shareId: data.shareId }, data.docId);
  });

const sharedAnchor = z.object({
  page: z.number().int().min(1).max(10000),
  exact: z.string().min(1).max(300),
  prefix: z.string().max(80),
  suffix: z.string().max(80),
});

const sharedLink = z.object({
  targetId: id,
  kind: z.enum(["referencia", "llama"]),
  target: z.literal("portfolio").optional(),
  anchor: sharedAnchor.optional(),
});

/** Add/remove links on workspace or shared-portfolio documents. */
export const setSharedLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        docId: id,
        add: sharedLink.optional(),
        remove: z.object({ targetId: id, anchor: sharedAnchor.optional() }).optional(),
      })
      .refine((value) => Boolean(value.add) !== Boolean(value.remove))
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    const add: ManualLink | undefined = data.add
      ? {
          targetId: data.add.targetId,
          kind: data.add.kind,
          ...(data.add.target ? { target: data.add.target } : {}),
          ...(data.add.anchor && isTextAnchor(data.add.anchor) ? { anchor: data.add.anchor } : {}),
        }
      : undefined;
    return changeSharedLink(sql, {
      userId: context.userId,
      actor: profile.displayName || profile.loginName || "Alguien",
      canLink: inRole(profile, PERMISSION.linksManage),
      shareId: data.shareId,
      docId: data.docId,
      add,
      remove: data.remove,
    });
  });

/** Equivalent public-link access without a session. */
export const publicDocContent = createServerFn({ method: "GET" })
  .validator((input: unknown) =>
    z.object({ token: z.string().min(16).max(64), docId: id }).parse(input),
  )
  .handler(async ({ data }) => {
    const { getSql } = await import("@/lib/db");
    return sharedDocText(await getSql(), { token: data.token }, data.docId);
  });

/** The organizations whose administrator the caller is. */
async function orgAdmin(userId: string) {
  const sql = await requireLease(userId);
  return { sql, orgIds: await administeredOrgs(sql, userId, await isSystemAdmin(sql, userId)) };
}

/** What was shared with the organizations the caller administers. */
export const orgSharesToManage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, orgIds } = await orgAdmin(context.userId);
    return orgShares(sql, orgIds);
  });

const orgGrant = z.object({ shareId: id, orgId: id });
const memberAccess = z.enum(["none", "read", "edit", "admin"]).nullable();

/** A page of the people a share given to an organization reaches, and what each gets. */
export const orgShareMemberList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    orgGrant.extend({ query: z.string().max(120).default("") }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, orgIds } = await orgAdmin(context.userId);
    if (!orgIds.includes(data.orgId)) return null;
    const [grant] = await orgShares(sql, [data.orgId], data);
    if (!grant) return null;
    const ids = await peopleBelow(sql, data.orgId, data.query, []);
    const names = new Map((await peopleNames(sql, ids)).map((person) => [person.id, person]));
    const levels = await orgShareMembers(sql, grant, ids);
    return {
      grant,
      more: ids.length >= PAGE,
      people: levels.map((level) => ({
        ...level,
        name: names.get(level.userId)?.name || names.get(level.userId)?.loginName || "",
        loginName: names.get(level.userId)?.loginName ?? "",
      })),
    };
  });

/** What one person of the organization gets, or (null) what the organization's people get. */
export const setOrgShareAccess = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    orgGrant.extend({ userId: id.nullable(), access: memberAccess }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { sql, orgIds } = await orgAdmin(context.userId);
    if (!orgIds.includes(data.orgId))
      return { ok: false as const, error: "Solo quien administra la organización reparte esto." };
    return data.userId === null
      ? setOrgShareDefault(sql, { ...data })
      : setOrgShareMember(sql, { ...data, userId: data.userId });
  });
