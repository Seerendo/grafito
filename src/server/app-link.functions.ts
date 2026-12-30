import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { allows, profileAt, readUserProfile } from "@/server/profile";
import { personName } from "@/server/access-trace";
import { appDocument } from "@/server/app";
import {
  appLinkActivity,
  appLinkState,
  publicApp,
  publicAppRows,
  publishApp,
  unpublishApp,
} from "@/server/app-link";
import { NOT_YOURS, sharerFor } from "@/server/share-access";

/** Publishing an application, and what its link gives without an account; see app-link.ts. */

const id = z.string().min(1).max(80);
const where = z.object({ docId: id, shareId: id.optional() });
const token = z.string().min(16).max(64);

const TOO_MANY = "Demasiadas consultas seguidas. Espera un minuto y vuelve a intentarlo.";

async function allowed(): Promise<boolean> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { allowPublicApp, clientAddress } = await import("@/server/form-limit");
  const request = getRequest();
  return allowPublicApp(request ? clientAddress(request.headers) : "desconocida");
}

export const publicAppOpen = createServerFn({ method: "GET" })
  .validator((input: unknown) => z.object({ token }).parse(input))
  .handler(async ({ data }) => {
    if (!(await allowed())) return { ok: false as const, error: TOO_MANY };
    const { getSql } = await import("@/lib/db");
    return publicApp(await getSql(), data.token);
  });

export const publicAppTable = createServerFn({ method: "GET" })
  .validator((input: unknown) => z.object({ token, tableId: id }).parse(input))
  .handler(async ({ data }) => {
    if (!(await allowed())) return { ok: false as const, error: TOO_MANY };
    const { getSql } = await import("@/lib/db");
    return publicAppRows(await getSql(), data.token, data.tableId);
  });

/** Whoever may share it may publish it: its owner, or who runs its workspace. */
async function publisher(userId: string, input: z.infer<typeof where>) {
  const owner = await sharerFor(userId, input.shareId, {
    kind: "document",
    targetId: input.docId,
  });
  if (!owner) return { error: NOT_YOURS };
  if (!owner.canShare) return { error: "Tu rol no permite compartir." };
  if (!(await appDocument(owner.sql, owner.ownerId, input.docId)))
    return { error: "Eso ya no está." };
  return owner;
}

export const appLink = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await publisher(context.userId, data);
    if ("error" in owner) return { ok: false as const, error: owner.error };
    const { sql, ownerId } = owner;
    return {
      ok: true as const,
      ...(await appLinkState(sql, ownerId, data.docId)),
      trail: await appLinkActivity(sql, ownerId, data.docId),
    };
  });

export const appPublish = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    where.extend({ expiresAt: z.number().int().positive().nullable().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const owner = await publisher(context.userId, data);
    if ("error" in owner) return { ok: false as const, error: owner.error };
    const profile = await readUserProfile(owner.sql, context.userId);
    if (!allows(await profileAt(owner.sql, profile, owner.ownerId), PERMISSION.appsUse))
      return { ok: false as const, error: "Tu rol no permite crear aplicaciones." };
    return publishApp(owner.sql, owner.ownerId, data.docId, data.expiresAt);
  });

export const appUnpublish = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => where.parse(input))
  .handler(async ({ context, data }) => {
    const owner = await publisher(context.userId, data);
    if ("error" in owner) return { ok: false as const, error: owner.error };
    const { sql, ownerId } = owner;
    const done = await unpublishApp(
      sql,
      ownerId,
      data.docId,
      await personName(sql, context.userId),
    );
    return done
      ? { ok: true as const }
      : { ok: false as const, error: "No hay un enlace que revocar." };
  });
