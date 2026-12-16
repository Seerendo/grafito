import type { Sql } from "@/lib/db";
import { DEFAULT_DESIGN, isDesign, type Design } from "@/domain/design";

/**
 * The design of those who have not chosen theirs (and of the sign-in page): ui_design in
 * app_setting, briefly cached for SSR pages. Each person's own is in app_profile.
 */

const KEY = "ui_design";
const TTL_MS = 15_000;
let cached: { value: Design; at: number } | null = null;

export async function readDesign(sql: Sql): Promise<Design> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  let value: Design = DEFAULT_DESIGN;
  try {
    const rows = await sql<{
      value: string;
    }>`select value from app_setting where key = ${KEY} limit 1`;
    if (isDesign(rows[0]?.value)) value = rows[0].value;
  } catch {
    /* Database unavailable during first startup; use the default design. */
  }
  cached = { value, at: Date.now() };
  return value;
}
