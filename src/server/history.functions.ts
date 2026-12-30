import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { merge3 } from "@/domain/vault/merge";
import type { Sql } from "@/lib/db";
import { requireLease } from "@/server/lease";
import { notePurge } from "@/server/purge-audit";
import { allows, readUserProfile } from "@/server/profile";
import { listVersions, readVersion } from "@/server/history";
import { editableTarget, grantedDocOwner } from "@/server/share";
import { TTL_MS as PRESENCE_TTL_MS, touchPresence, touchViewers } from "@/server/presence";
import { redisBeat, redisTouchPresence } from "@/server/redis";
import { putBlob, readBlob } from "@/server/blobs";
import { newFileKey } from "@/server/files";
import { logEvent, since } from "@/server/telemetry";
import { recordFileCopy } from "@/server/signature";
import {
  docSavedAt,
  getDoc,
  listTrash,
  MAX_CONTENT,
  purgeTrash,
  replaceFile,
  restoreTrashItem,
  updateNote,
  StaleNote,
  VaultError,
} from "@/server/vault";

/**
 * Version history, shared editing and trash. Owned notes use the caller as owner; shared edits
 * resolve authorized ownership through editableTarget.
 */

const id = z.string().min(1).max(80);

async function actorFor(sql: Sql, userId: string) {
  const profile = await readUserProfile(sql, userId);
  return { profile, actor: profile.displayName || "Alguien" };
}

/** Authorized document owner, or null. */
async function ownerOf(
  sql: Sql,
  userId: string,
  docId: string,
  shareId?: string,
): Promise<string | null> {
  if (!shareId) return userId;
  return (await editableTarget(sql, userId, shareId, docId))?.ownerId ?? null;
}

const target = z.object({ docId: id, shareId: id.optional() });

/** Personal chronology. Both ends must be live and belong to this session. */
export const documentTimeline = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ docId: id }).strict().parse(input))
  .handler(async ({ context, data }) => {
    const owner = context.userId;
    const sql = await requireLease(owner);
    const profile = await readUserProfile(sql, owner);
    if (!allows(profile, PERMISSION.notesRead)) return null;
    const live =
      await sql`select 1 from vault_doc where user_id=${owner} and id=${data.docId} and not deleted`;
    if (!live.length) return null;
    const family = await sql<{ parent: string; child: string; at: string }>`
    select f.parent,f.child,c.created_at::text as at
    from vault_derivation f
    join vault_doc c on c.user_id=f.user_id and c.id=f.child and not c.deleted
    join vault_doc p on p.user_id=f.user_id and p.id=f.parent and not p.deleted
    where f.user_id=${owner} and (f.child=${data.docId} or f.parent=${data.docId})
    order by c.created_at desc limit 201
   `;
    return {
      versions: await listVersions(sql, owner, data.docId),
      family: family.slice(0, 200),
      limited: family.length > 200,
    };
  });

export const docHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const ownerId = await ownerOf(sql, context.userId, data.docId, data.shareId);
    if (!ownerId) return { ok: false as const, error: "No tienes acceso a esta nota." };
    return { ok: true as const, versions: await listVersions(sql, ownerId, data.docId) };
  });

export const docVersion = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ versionId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const ownerId = await ownerOf(sql, context.userId, data.docId, data.shareId);
    if (!ownerId) return { ok: false as const, error: "No tienes acceso a esta nota." };
    const version = await readVersion(sql, ownerId, data.docId, data.versionId);
    if (!version) return { ok: false as const, error: "Esa versión ya no existe." };
    return {
      ok: true as const,
      version: { title: version.title, content: version.content, fileSize: version.fileSize },
    };
  });

export const restoreDocVersion = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => target.extend({ versionId: id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const { profile, actor } = await actorFor(sql, context.userId);
    if (!allows(profile, PERMISSION.notesEdit))
      return { ok: false as const, error: "Tu rol no puede editar notas." };
    const ownerId = await ownerOf(sql, context.userId, data.docId, data.shareId);
    if (!ownerId) return { ok: false as const, error: "No tienes acceso a esta nota." };
    const version = await readVersion(sql, ownerId, data.docId, data.versionId);
    if (!version) return { ok: false as const, error: "Esa versión ya no existe." };
    try {
      if (version.fileKey) {
        // Copy the object so each version retains its own bytes.
        const bytes = await readBlob(sql, version.fileKey);
        const current = await getDoc(sql, ownerId, data.docId);
        if (!bytes || !current?.file)
          return { ok: false as const, error: "Esa versión ya no existe." };
        const key = newFileKey(ownerId);
        await putBlob(sql, key, bytes, current.file.mime);
        // A restored PDF keeps the signatures stamped on the version it copies.
        await recordFileCopy(sql, {
          ownerId,
          docId: data.docId,
          fileKey: key,
          sourceKey: version.fileKey,
        });
        const doc = await replaceFile(sql, ownerId, data.docId, {
          key,
          size: bytes.byteLength,
          actor,
          actorId: context.userId,
          separateVersion: true,
        });
        return { ok: true as const, updatedAt: doc.updatedAt, title: doc.title, content: "" };
      }
      const doc = await updateNote(sql, ownerId, data.docId, {
        title: version.title,
        content: version.content,
        actor,
        actorId: context.userId,
        separateVersion: true,
      });
      return {
        ok: true as const,
        updatedAt: doc.updatedAt,
        title: doc.title,
        content: doc.content,
      };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });

/**
 * Save an editable shared note. If baseUpdatedAt is stale, merge from baseContent; return the
 * current version rather than overwrite conflicting edits.
 */
export const editSharedDoc = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        docId: id,
        title: z.string().max(200).optional(),
        content: z.string().max(MAX_CONTENT),
        baseUpdatedAt: z.number(),
        baseContent: z.string().max(MAX_CONTENT).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const { profile, actor } = await actorFor(sql, context.userId);
    if (!allows(profile, PERMISSION.notesEdit))
      return { ok: false as const, error: "Tu rol no puede editar notas." };
    const ownerId = await ownerOf(sql, context.userId, data.docId, data.shareId);
    if (!ownerId) return { ok: false as const, error: "Ya no puedes editar esta nota." };
    for (let tries = 0; ; tries += 1) {
      const current = await getDoc(sql, ownerId, data.docId);
      if (!current || current.kind !== "markdown")
        return { ok: false as const, error: "Esta nota ya no existe." };
      let content = data.content;
      let merged = false;
      if (current.updatedAt !== data.baseUpdatedAt) {
        const result =
          data.baseContent === undefined
            ? null
            : merge3(data.baseContent, data.content, current.content);
        if (result?.ok) {
          content = result.text;
          merged = true;
        }
      }
      if (current.updatedAt !== data.baseUpdatedAt && !merged) {
        return {
          ok: false as const,
          conflict: true as const,
          error: "La nota cambió mientras la editabas.",
          current: {
            title: current.title,
            content: current.content,
            updatedAt: current.updatedAt,
            updatedBy: current.updatedBy,
          },
        };
      }
      try {
        const doc = await updateNote(sql, ownerId, data.docId, {
          title: data.title,
          content,
          actor,
          actorId: context.userId,
          expected: current.updatedAt,
        });
        return {
          ok: true as const,
          merged,
          title: doc.title,
          content: doc.content,
          updatedAt: doc.updatedAt,
          updatedBy: doc.updatedBy,
        };
      } catch (error) {
        // Saved by somebody else meanwhile: join with that version too.
        if (error instanceof StaleNote && tries < 8) continue;
        if (error instanceof VaultError) return { ok: false as const, error: error.message };
        throw error;
      }
    }
  });

/**
 * Read the other editors and where they are, publish or withdraw this person's own presence, and
 * hear of a newer version than the one they have; see app/presence.ts.
 */
export const notePresence = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    target
      .extend({
        editing: z.boolean(),
        /** The caret or selection in this person's text. */
        start: z.number().int().min(0).optional(),
        end: z.number().int().min(0).optional(),
        /** When the version they have was saved: a newer one comes back. */
        known: z.number().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const editable = data.shareId
      ? ((await editableTarget(sql, context.userId, data.shareId, data.docId))?.ownerId ?? null)
      : context.userId;
    const ownerId =
      editable ??
      (data.shareId ? await grantedDocOwner(sql, context.userId, data.shareId, data.docId) : null);
    if (!ownerId) return { ok: false as const };
    const { actor } = await actorFor(sql, context.userId);
    const input = {
      ownerId,
      docId: data.docId,
      userId: context.userId,
      name: actor,
      editing: data.editing && editable !== null,
      start: data.start,
      end: data.end,
    };
    // Redis shares presence across replicas; otherwise it is process-local.
    const people =
      (await redisTouchPresence(input, PRESENCE_TTL_MS).catch(() => null)) ?? touchPresence(input);
    let newer: {
      updatedAt: number;
      text: { title: string; content: string; updatedBy: string } | null;
    } | null = null;
    if (data.known !== undefined) {
      const saved = await docSavedAt(sql, ownerId, data.docId);
      if (saved !== null && saved !== data.known) {
        // The owner's own copy comes through the vault's synchronization.
        const doc = data.shareId ? await getDoc(sql, ownerId, data.docId) : null;
        newer = {
          updatedAt: doc?.updatedAt ?? saved,
          text:
            doc?.kind === "markdown"
              ? { title: doc.title, content: doc.content, updatedBy: doc.updatedBy }
              : null,
        };
      }
    }
    return {
      ok: true as const,
      people,
      newer,
      access: editable ? ("edit" as const) : ("read" as const),
    };
  });

/** Say that one has a document of any kind open, or closes it, and read who else does. */
export const docViewers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    target.extend({ editing: z.boolean(), here: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { userId } = context;
    const sql = await requireLease(userId);
    const ownerId = data.shareId
      ? await grantedDocOwner(sql, userId, data.shareId, data.docId)
      : userId;
    if (!ownerId) {
      // Whoever lost the access with it open still leaves: they only take themselves away, and
      // are told nothing of who stays.
      if (!data.here && data.shareId) {
        const [share] = await sql<{ owner_id: string }>`
          select owner_id from share_item where id = ${data.shareId} limit 1`;
        if (share)
          await touchViewers(
            {
              ownerId: share.owner_id,
              docId: data.docId,
              userId,
              name: "",
              editing: false,
              here: false,
            },
            redisBeat,
          );
      }
      return { ok: false as const };
    }
    const { actor } = await actorFor(sql, userId);
    const people = await touchViewers(
      { ownerId, docId: data.docId, userId, name: actor, editing: data.editing, here: data.here },
      redisBeat,
    );
    return { ok: true as const, me: { id: userId, name: actor }, people };
  });

// Trash.

export const trashList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const started = performance.now();
    const sql = await requireLease(context.userId);
    const items = await listTrash(sql, context.userId);
    logEvent("trash.list", { items: items.length, ms: since(started) });
    return items;
  });

export const trashRestore = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const { profile, actor } = await actorFor(sql, context.userId);
    if (!allows(profile, PERMISSION.notesCreate) && !allows(profile, PERMISSION.filesUpload)) {
      return { ok: false as const, error: "Tu rol no puede recuperar documentos." };
    }
    const started = performance.now();
    try {
      const item = await restoreTrashItem(sql, context.userId, data.id, actor);
      logEvent("trash.restore", { kind: item.kind, ms: since(started) });
      return { ok: true as const, id: item.id, kind: item.kind };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });

export const trashPurge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ids: z.array(id).max(2000).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, PERMISSION.notesDelete) && !allows(profile, PERMISSION.filesDelete)) {
      return { ok: false as const, error: "Tu rol no puede borrar." };
    }
    const started = performance.now();
    const gone = await purgeTrash(sql, context.userId, data.ids);
    await notePurge(sql, {
      actorId: context.userId,
      ownerId: context.userId,
      all: !data.ids,
      gone,
    });
    logEvent("trash.purge", { items: data.ids?.length ?? -1, ms: since(started) });
    return { ok: true as const };
  });
