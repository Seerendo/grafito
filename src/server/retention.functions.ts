import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { parseRetention, RETENTION_UNITS } from "@/domain/retention";
import { authMiddleware } from "@/lib/auth/middleware";
import { logActivity } from "@/server/audit";
import { requireLease } from "@/server/lease";
import { allows, readUserProfile } from "@/server/profile";
import {
  previewRetention,
  readRetention,
  sweepRetention,
  writeRetention,
} from "@/server/retention";

/** File retention administration requires security.manage. */

const policy = z.object({
  amount: z.number().int().min(0).max(100_000),
  unit: z.enum(RETENTION_UNITS),
  scope: z.enum(["files", "all"]),
});

async function manager(userId: string) {
  const sql = await requireLease(userId);
  const profile = await readUserProfile(sql, userId);
  return { sql, profile, allowed: allows(profile, "security.manage") };
}

export const retentionState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, allowed } = await manager(context.userId);
    if (!allowed) return { ok: false as const };
    return { ok: true as const, policy: await readRetention(sql) };
  });

/** What a policy would delete right now, before saving it. */
export const retentionPreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => policy.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, allowed } = await manager(context.userId);
    const parsed = parseRetention(data);
    if (!allowed || !parsed) return { ok: false as const, documents: 0, bytes: 0 };
    return { ok: true as const, ...(await previewRetention(sql, parsed)) };
  });

export const saveRetention = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => policy.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, profile, allowed } = await manager(context.userId);
    if (!allowed) return { ok: false as const, error: "Sin permiso." };
    const parsed = parseRetention(data);
    if (!parsed) return { ok: false as const, error: "Indica un periodo válido." };
    await writeRetention(sql, parsed);
    await logActivity(sql, {
      actorId: context.userId,
      actorName: profile.loginName || profile.displayName,
      area: "Seguridad",
      message:
        parsed.unit === "never"
          ? "Desactiva la limpieza de archivos"
          : `Limpieza de archivos: tras ${parsed.amount} ${parsed.unit} sin cambios (${parsed.scope === "all" ? "notas y archivos" : "archivos"})`,
    });
    // The first pass runs now.
    const deleted = await sweepRetention(sql, true);
    return { ok: true as const, policy: parsed, deleted };
  });
