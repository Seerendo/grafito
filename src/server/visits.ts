import type { PeopleEffects } from "@/server/federation/peers";
import { revokeUser } from "@/server/lease";

/** What the federation asks of the rest of Grafito about people (federation/peers.ts). */
export const peopleEffects: PeopleEffects = {
  cut: revokeUser,
  async opened(sql, items) {
    if (!items.length) return [];
    const { openOutside } = await import("@/server/classification");
    return openOutside(sql, items);
  },
  async tell(sql, { userId, ...rest }) {
    const { notice } = await import("@/server/notices");
    await notice(sql, { ...rest, actorId: "", people: [userId] });
  },
};
