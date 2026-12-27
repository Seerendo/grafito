import type { Sql } from "@/lib/db";
import {
  rankTopics,
  termsOf,
  type Terms,
  type TopicRequest,
  type TopicResult,
} from "@/domain/vault/topics";
import { encoder, endpoint, withEmbeddings } from "./embeddings";
import { bucketKeys, eligible, profiles, recentIds, targetedIds, unchanged } from "./profiles";
import { documentsEnabled } from "./run";

export const noTopics = (state: TopicResult["state"]): TopicResult => ({
  state,
  limited: false,
  matches: [],
});

/** Recent documents provide context while the persistent index catches up. Retrieve older
 * candidates by their word and vector buckets, then score using the actual features. */
export async function topicMatches(
  sql: Sql,
  owner: string,
  request: TopicRequest,
): Promise<TopicResult> {
  if (!(await documentsEnabled(sql))) return noTopics("off");
  const source = "source" in request ? request.source : "";
  const model = encoder();
  const recent = await recentIds(sql, owner);
  const ids = source ? [source, ...recent.ids.filter((id) => id !== source)] : recent.ids;
  const rows = await eligible(sql, owner, ids);
  if (source && rows[0]?.id !== source) return noTopics("absent");
  const ready = await profiles(sql, owner, rows, model);
  if (source && !ready.has(source)) return noTopics("absent");
  const query = "query" in request ? termsOf(request.query) : ready.get(source)!.terms;
  const reference =
    "query" in request
      ? endpoint() && (rows.length || recent.limited)
        ? (await model.vectors(["query: " + request.query]))[0]
        : undefined
      : ready.get(source)?.vector;
  if (recent.limited) {
    const targets = await targetedIds(sql, owner, bucketKeys(query, reference));
    const seen = new Set(ids);
    const extra = await eligible(
      sql,
      owner,
      targets.filter((id) => !seen.has(id)),
    );
    for (const [id, p] of await profiles(sql, owner, extra, model)) ready.set(id, p);
    rows.push(...extra);
  }
  const corpus = new Map<string, Terms>();
  const vectors = new Map<string, Float32Array>();
  for (const row of rows) {
    const p = ready.get(row.id);
    if (!p) continue;
    corpus.set(row.id, p.terms);
    if (p.vector) vectors.set(row.id, p.vector);
  }
  const { matches, embedded } = withEmbeddings(
    rankTopics(corpus, request),
    request,
    vectors,
    model.failed() ? undefined : reference,
  );
  if (!(await documentsEnabled(sql)) || !(await unchanged(sql, owner, rows)))
    return noTopics("failed");
  return {
    state: "ok",
    matches: matches.slice(0, source ? 12 : 500),
    limited: recent.limited,
    ...(embedded === undefined ? {} : { embedded }),
  };
}
