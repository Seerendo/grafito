import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { WindowView } from "@/domain/vault/windows";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireLease } from "@/server/lease";
import { clearNotices, listNotices, readNotices, targetOf } from "@/server/notices";

/** The last ones, which are read by looking at them. */
export const noticeList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    const notices = await listNotices(sql, context.userId);
    await readNotices(sql, context.userId);
    return { notices };
  });

/** What a notice opens for this person now, or null if they may no longer open it. */
export const noticeOpen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }): Promise<{ view: WindowView | null; href: string | null }> => {
    const sql = await requireLease(context.userId);
    const target = await targetOf(sql, context.userId, data.id);
    await readNotices(sql, context.userId, { id: data.id });
    if (!target) return { view: null, href: null };
    if ("href" in target) return { view: null, href: target.href };
    if ("view" in target) return { view: target.view, href: null };
    const { viewItems } = await import("@/server/chat-items");
    const [found] = await viewItems(sql, context.userId, [target.item]);
    return { view: found?.view ?? null, href: found?.href ?? null };
  });

export const noticeClear = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await clearNotices(await requireLease(context.userId), context.userId);
    return { ok: true as const };
  });
