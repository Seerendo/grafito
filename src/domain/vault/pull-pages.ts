import type { VaultChangeSet } from "./sync-batches.ts";

/** A keyset cursor per table: null starts it, false means it is exhausted. */
export type PullCursor = { docs: string | null | false; portfolios: string | null | false };
export const firstPull: PullCursor = { docs: null, portfolios: null };
export type PullPage = VaultChangeSet & { revision: number; next?: PullCursor | null };

/** Read a complete logical pull before letting the existing merge/push code see it. The first
 * revision is the conservative watermark: changes written during the traversal are read again
 * by the next pull. A failed page never advances the revision or applies a partial vault. */
export async function collectPull(
  fetchPage: (cursor: PullCursor) => Promise<PullPage>,
  active: () => boolean,
): Promise<(VaultChangeSet & { revision: number }) | null> {
  const result = {
    revision: 0,
    docs: [],
    deletedDocs: [],
    portfolios: [],
    deletedPortfolios: [],
  } as VaultChangeSet & { revision: number };
  let cursor: PullCursor | null = firstPull;
  const seen = new Set<string>();
  let first = true;
  while (cursor !== null) {
    if (!active()) return null;
    const key = JSON.stringify([cursor.docs, cursor.portfolios]);
    if (seen.has(key)) throw new Error("vault pull cursor did not advance");
    seen.add(key);
    const page = await fetchPage(cursor);
    if (!active()) return null;
    if (!first && page.next === undefined)
      throw new Error("vault paging protocol changed during pull");
    if (first) result.revision = page.revision;
    first = false;
    if (page.revision < result.revision)
      throw new Error("vault revision went backwards during pull");
    for (const doc of page.docs) result.docs.push(doc);
    for (const id of page.deletedDocs) result.deletedDocs.push(id);
    for (const portfolio of page.portfolios) result.portfolios.push(portfolio);
    for (const id of page.deletedPortfolios) result.deletedPortfolios.push(id);
    // Older servers return all changes at once without next.
    cursor = page.next ?? null;
  }
  return result;
}
