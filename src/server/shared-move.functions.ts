import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { PERMISSION } from "@/domain/permissions";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import { shareForUser } from "@/server/share";
import { moveInShare } from "@/server/shared-move";
import { VaultError } from "@/server/vault";

const id = z.string().min(1).max(80);

/** Move what is in a shared folder or a workspace to another of its folders. */
export const moveShared = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        shareId: id,
        targetId: id.nullable(),
        items: z
          .array(z.object({ kind: z.enum(["document", "portfolio"]), id }))
          .min(1)
          .max(2000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    const profile = await readUserProfile(sql, context.userId);
    if (!allows(profile, PERMISSION.portfoliosManage))
      return { ok: false as const, error: "Tu rol no puede mover elementos." };
    const share = await shareForUser(sql, context.userId, data.shareId);
    if (!share || share.kind !== "portfolio")
      return { ok: false as const, error: "No puedes mover nada aquí." };
    try {
      const skipped = await moveInShare(sql, {
        userId: context.userId,
        actor: profile.displayName || profile.loginName,
        share,
        items: data.items,
        targetId: data.targetId,
      });
      return { ok: true as const, skipped };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false as const, error: error.message };
      throw error;
    }
  });
