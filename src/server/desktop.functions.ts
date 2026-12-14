import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  MAX_CELL,
  MAX_LAYOUT_ICONS,
  MAX_PLACE,
  parseWallpaper,
  wallpaperValue,
} from "@/domain/vault/desktop-layout";
import { requireLease } from "@/server/lease";
import { readDesktop, writeLayout, writeWallpaper } from "@/server/desktop";

/** The desktop view's layouts and background, for the signed-in person only. */
export const desktopState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await requireLease(context.userId);
    return readDesktop(sql, context.userId);
  });

const cell = z.object({
  col: z.number().int().min(0).max(MAX_CELL),
  row: z.number().int().min(0).max(MAX_CELL),
});

export const saveDesktopLayout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        place: z.string().min(1).max(MAX_PLACE),
        layout: z
          .record(z.string().min(1).max(MAX_PLACE), cell)
          .refine((layout) => Object.keys(layout).length <= MAX_LAYOUT_ICONS)
          .nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    await writeLayout(sql, context.userId, data.place, data.layout);
    return { ok: true as const };
  });

export const saveDesktopWallpaper = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ wallpaper: z.string().max(220) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await requireLease(context.userId);
    // Only the known forms are stored; anything else becomes no background.
    await writeWallpaper(sql, context.userId, wallpaperValue(parseWallpaper(data.wallpaper)));
    return { ok: true as const };
  });
