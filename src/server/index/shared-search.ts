import type { Sql } from "@/lib/db";
import { type ContentHit, queryContent, SEARCH_LIMIT } from "@/server/index/query";
import { readableShared } from "@/server/share";

export type SharedHit = ContentHit & { shareId: string };

/** Vaults asked for at once: each one is a search of its own in Grafeno. */
const AT_ONCE = 8;

/**
 * What others share with a person and the workspaces they are in: the vault of each owner is
 * searched among what that person may read there now (readableShared). The best of each vault go
 * first: the scores of two vaults say nothing of each other.
 *
 * `partial`: some vault did not answer, or not within `waitMs`. `down`: none did.
 */
export async function searchShared(
  sql: Sql,
  userId: string,
  q: string,
  { limit = SEARCH_LIMIT, waitMs }: { limit?: number; waitMs?: number } = {},
): Promise<{ hits: SharedHit[]; partial: boolean; down: boolean }> {
  const until = waitMs === undefined ? Infinity : Date.now() + waitMs;
  const vaults = [...(await readableShared(sql, userId))];
  const found: (SharedHit[] | undefined)[] = vaults.map(() => undefined);
  let next = 0;
  const work = async () => {
    while (next < vaults.length && Date.now() < until) {
      const at = next++;
      const [ownerId, shareOf] = vaults[at]!;
      const hits = await queryContent(sql, ownerId, q, limit, (id) => shareOf(id) !== null).catch(
        () => null,
      );
      if (hits) found[at] = hits.map((hit) => ({ ...hit, shareId: shareOf(hit.id)! }));
    }
  };
  const all = Promise.all(Array.from({ length: Math.min(AT_ONCE, vaults.length) }, work));
  if (waitMs === undefined) await all;
  else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      all,
      new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, until - Date.now())))),
    ]);
    clearTimeout(timer);
  }
  const answered = found.filter((hits) => hits !== undefined);
  const hits: SharedHit[] = [];
  for (let rank = 0; answered.some((list) => rank < list.length); rank += 1)
    for (const list of answered) if (list[rank]) hits.push(list[rank]!);
  return {
    hits,
    partial: answered.length < vaults.length,
    down: vaults.length > 0 && answered.length === 0,
  };
}
