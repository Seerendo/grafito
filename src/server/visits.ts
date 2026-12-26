import type { PeopleEffects } from "@/server/federation/peers";
import type { SearchParts } from "@/server/federation/search-door";
import { RESULTS, VAULTS_WAIT_MS } from "@/domain/federation/search";
import { revokeUser } from "@/server/lease";

/** What the federation asks of the rest of Grafito about people (federation/peers.ts). */
export const peopleEffects: PeopleEffects = {
  cut: revokeUser,
  async opened(sql, items) {
    if (!items.length) return [];
    const { openOutside } = await import("@/server/classification");
    return openOutside(sql, items);
  },
  async reads(sql, userId, { share, doc }) {
    const { readableShared } = await import("@/server/share");
    const [item] = await sql<{ owner_id: string }>`
      select owner_id from share_item where id = ${share}
    `;
    return item ? ((await readableShared(sql, userId)).get(item.owner_id)?.(doc) ?? null) : null;
  },
  async tell(sql, { userId, ...rest }) {
    const { notice } = await import("@/server/notices");
    await notice(sql, { ...rest, actorId: "", people: [userId] });
  },
};

/** What somebody of another instance finds here: what they would find if they came in. */
export const searchForGuest: SearchParts["search"] = async (sql, userId, q) => {
  const [{ searchShared }, { readUserProfile, allows }, { grafenoSearchUp }] = await Promise.all([
    import("@/server/index/shared-search"),
    import("@/server/profile"),
    import("@/server/index/grafeno-text"),
  ]);
  if (!allows(await readUserProfile(sql, userId), "notes.read")) return "refused";
  if (!(await grafenoSearchUp())) return "unavailable";
  const found = await searchShared(sql, userId, q, { limit: RESULTS, waitMs: VAULTS_WAIT_MS });
  return found.down ? "unavailable" : found;
};
