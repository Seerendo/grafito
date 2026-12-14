import type { Sql } from "@/lib/db";
import { parseLayout, type Layout } from "@/domain/vault/desktop-layout";

/**
 * The desktop view's state per person (migrations/0058_desktop_layout.sql): where the icons of
 * each arranged desktop sit, and the background. Only the person reads and writes their own.
 */

/** Rows a person may keep: enough for every folder they would arrange by hand. */
export const MAX_LAYOUTS = 2000;

export type DesktopState = { layouts: Record<string, Layout>; wallpaper: string };

export async function readDesktop(sql: Sql, userId: string): Promise<DesktopState> {
  const rows = await sql<{ place: string; layout: string }>`
    select place, layout from desktop_layout where user_id = ${userId}
    order by updated_at desc limit ${MAX_LAYOUTS}
  `;
  const layouts: Record<string, Layout> = {};
  for (const row of rows) {
    try {
      const layout = parseLayout(JSON.parse(row.layout));
      if (layout) layouts[row.place] = layout;
    } catch {
      // A broken row is the same as no layout: that desktop arranges itself.
    }
  }
  const profile = await sql<{ desktop_wallpaper: string | null }>`
    select desktop_wallpaper from app_profile where user_id = ${userId} limit 1
  `;
  return { layouts, wallpaper: profile[0]?.desktop_wallpaper ?? "" };
}

/** Save one desktop's layout, or forget it (null) so it arranges itself again. */
export async function writeLayout(
  sql: Sql,
  userId: string,
  place: string,
  layout: Layout | null,
): Promise<void> {
  if (!layout) {
    await sql`delete from desktop_layout where user_id = ${userId} and place = ${place}`;
    return;
  }
  const now = Date.now();
  await sql`
    insert into desktop_layout (user_id, place, layout, updated_at)
    values (${userId}, ${place}, ${JSON.stringify(layout)}, ${now})
    on conflict (user_id, place) do update set layout = excluded.layout, updated_at = excluded.updated_at
  `;
  // The oldest layouts go first when a person has arranged more desktops than kept.
  await sql`
    delete from desktop_layout where user_id = ${userId} and place in (
      select place from desktop_layout where user_id = ${userId}
      order by updated_at desc offset ${MAX_LAYOUTS}
    )
  `;
}

export async function writeWallpaper(sql: Sql, userId: string, wallpaper: string): Promise<void> {
  await sql`
    insert into app_profile (user_id, desktop_wallpaper) values (${userId}, ${wallpaper})
    on conflict (user_id) do update set desktop_wallpaper = excluded.desktop_wallpaper
  `;
}
